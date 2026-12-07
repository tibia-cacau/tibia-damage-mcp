import aliasesData from '../data/aliases.pt-br.json' with { type: 'json' };
import incantationsData from '../data/incantations.json' with { type: 'json' };
import { MetaResourceName } from '../models/meta.models.js';
import type { IdOrName } from '../models/build-input.models.js';
import type {
  NamedItem,
  ResolveParams,
  ResolveResult,
  ScoredItem,
  SearchParams,
} from '../models/name-resolver.models.js';

/** Name → id map used by the resolver (incantations, nicknames, pt-BR names). */
export type AliasMap = Readonly<Record<string, number | string>>;

/**
 * Normalized queries longer than this skip fuzzy scoring: its cost grows with the query length
 * (Levenshtein against every item), and no real name is this long.
 */
export const MAX_FUZZY_QUERY_LENGTH = 100;

const DEFAULT_CANDIDATE_LIMIT = 5;
/** A fuzzy match is accepted only when it is this close to exact... */
const RESOLVE_MIN_SCORE = 0.9;
/** ...and clearly ahead of the runner-up, so "strike" never silently picks one of 10 strikes. */
const RESOLVE_MIN_LEAD = 0.1;
/** Below this a candidate is noise and is not shown to the assistant. */
const MIN_MATCH_SCORE = 0.5;
/** Fuzzy scores stay below an exact match so 1 always means "exact". */
const MAX_FUZZY_SCORE = 0.99;
/** Absorbs float error in sums like 0.8 + 0.1 before comparing with the thresholds. */
const SCORE_EPSILON = 1e-9;
const SCORE_DECIMALS_FACTOR = 10_000;

const PREFIX_TOKEN_SCORE = 0.9;
const MIN_PREFIX_LENGTH = 3;
const MIN_TOKEN_SIMILARITY = 0.75;
/** Score of a query whose tokens all appear in the name; the rest depends on how much of the name they cover. */
const CONTAINMENT_BASE_SCORE = 0.8;
const CONTAINMENT_COVERAGE_WEIGHT = 0.2;

const NUMERIC_REFERENCE_PATTERN = /^\d+$/;
const APOSTROPHE_PATTERN = /['’‘`´]/g;
const COMBINING_MARK_PATTERN = /\p{M}/gu;
const NON_ALPHANUMERIC_PATTERN = /[^\p{L}\p{N}]+/gu;

const INCANTATIONS: Readonly<Record<string, number>> = incantationsData;
const ALIASES: Readonly<Record<MetaResourceName, AliasMap>> = aliasesData;

/**
 * Normalizes a name for matching: lowercase, no accents, no apostrophes,
 * other punctuation turned into spaces, single spaces, trimmed.
 * "Hell's Core" → "hells core"; "Auto-attack" → "auto attack"; "Dragão" → "dragao".
 */
export function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(COMBINING_MARK_PATTERN, '')
    .toLowerCase()
    .replace(APOSTROPHE_PATTERN, '')
    .replace(NON_ALPHANUMERIC_PATTERN, ' ')
    .trim();
}

/** Spell incantation (lowercase) → base selectable spell id of `/meta/spells`. */
export function loadIncantations(): Readonly<Record<string, number>> {
  return INCANTATIONS;
}

/** Curated pt-BR names and common nicknames of one resource kind (normalized keys). */
export function loadAliases(resource: MetaResourceName): AliasMap {
  return ALIASES[resource];
}

/** Every alias the resolver should consult for a resource: for spells, incantations plus nicknames. */
export function loadResolverAliases(resource: MetaResourceName): AliasMap {
  if (resource !== MetaResourceName.Spells) {
    return loadAliases(resource);
  }

  return { ...loadIncantations(), ...loadAliases(resource) };
}

/**
 * Resolves an id or name to a catalog item.
 *
 * Order: numeric id → exact normalized name (or string id) → alias → fuzzy match.
 * A fuzzy match resolves only when it scores >= 0.9 and leads the runner-up by >= 0.1;
 * otherwise the best candidates are returned so the assistant can ask the player.
 */
export function resolveByIdOrName<T extends NamedItem>(params: ResolveParams<T>): ResolveResult<T> {
  const { items, reference } = params;
  const numericId = toNumericId(reference);
  if (numericId !== null) {
    return resolveById({ items, reference, id: numericId });
  }

  const query = normalizeName(String(reference));
  const exactItem = items.find((item) => isExactMatch(item, query));
  if (exactItem) {
    return { isResolved: true, item: exactItem };
  }

  const aliasItem = findAliasItem({ items, query, aliases: params.aliases ?? {} });
  if (aliasItem) {
    return { isResolved: true, item: aliasItem };
  }

  if (query.length > MAX_FUZZY_QUERY_LENGTH) {
    return { isResolved: false, reference, candidates: [] };
  }

  const ranked = rankItems({ items, query, aliases: params.aliases ?? {} });
  const [best, runnerUp] = ranked;
  if (best && isConfidentMatch({ best, runnerUp })) {
    return { isResolved: true, item: best.item };
  }

  const candidateLimit = params.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT;
  return { isResolved: false, reference, candidates: ranked.slice(0, candidateLimit) };
}

/**
 * Ranks items by similarity to a free-text query (names and alias keys),
 * best first, dropping weak matches. An empty query returns nothing.
 */
export function searchByName<T extends NamedItem>(params: SearchParams<T>): ScoredItem<T>[] {
  const query = normalizeName(params.query);
  if (query === '' || query.length > MAX_FUZZY_QUERY_LENGTH) {
    return [];
  }

  return rankItems({ items: params.items, query, aliases: params.aliases ?? {} }).slice(0, params.limit);
}

function toNumericId(reference: IdOrName): number | null {
  if (typeof reference === 'number') {
    return reference;
  }

  const trimmed = reference.trim();
  return NUMERIC_REFERENCE_PATTERN.test(trimmed) ? Number(trimmed) : null;
}

function resolveById<T extends NamedItem>(params: {
  readonly items: readonly T[];
  readonly reference: IdOrName;
  readonly id: number;
}): ResolveResult<T> {
  const item = params.items.find((candidate) => candidate.id === params.id);
  if (!item) {
    return { isResolved: false, reference: params.reference, candidates: [] };
  }

  return { isResolved: true, item };
}

function isExactMatch(item: NamedItem, query: string): boolean {
  if (normalizeName(item.name) === query) {
    return true;
  }

  return typeof item.id === 'string' && normalizeName(item.id) === query;
}

function findAliasItem<T extends NamedItem>(params: {
  readonly items: readonly T[];
  readonly query: string;
  readonly aliases: AliasMap;
}): T | undefined {
  const aliasEntry = Object.entries(params.aliases).find(([key]) => normalizeName(key) === params.query);
  if (!aliasEntry) {
    return undefined;
  }

  const [, targetId] = aliasEntry;
  return params.items.find((item) => item.id === targetId);
}

function isConfidentMatch<T extends NamedItem>(params: {
  readonly best: ScoredItem<T>;
  readonly runnerUp: ScoredItem<T> | undefined;
}): boolean {
  if (params.best.score + SCORE_EPSILON < RESOLVE_MIN_SCORE) {
    return false;
  }

  const runnerUpScore = params.runnerUp?.score ?? 0;
  return params.best.score - runnerUpScore + SCORE_EPSILON >= RESOLVE_MIN_LEAD;
}

function rankItems<T extends NamedItem>(params: {
  readonly items: readonly T[];
  readonly query: string;
  readonly aliases: AliasMap;
}): ScoredItem<T>[] {
  const aliasKeysById = groupAliasKeysById(params.aliases);

  return params.items
    .map((item) => {
      const names = [normalizeName(item.name), ...(aliasKeysById.get(String(item.id)) ?? [])];
      const score = Math.max(...names.map((name) => scoreName({ query: params.query, name })));
      return { item, score: roundScore(score) };
    })
    .filter((scored) => scored.score >= MIN_MATCH_SCORE)
    .sort((left, right) => right.score - left.score);
}

function groupAliasKeysById(aliases: AliasMap): ReadonlyMap<string, readonly string[]> {
  const keysById = new Map<string, string[]>();
  for (const [key, id] of Object.entries(aliases)) {
    const keys = keysById.get(String(id)) ?? [];
    keys.push(normalizeName(key));
    keysById.set(String(id), keys);
  }

  return keysById;
}

function scoreName(params: { readonly query: string; readonly name: string }): number {
  if (params.query === params.name) {
    return 1;
  }

  const fuzzyScore = Math.max(stringSimilarity(params.query, params.name), tokenScore(params));
  return Math.min(fuzzyScore, MAX_FUZZY_SCORE);
}

/**
 * Scores how well the query tokens appear in the name, in any order.
 * Each query token counts fully when exact, 0.9 when it is a prefix ("hell" → "hells"),
 * or its own similarity when it is a close typo. Covering more of the name scores higher.
 */
function tokenScore(params: { readonly query: string; readonly name: string }): number {
  const queryTokens = params.query.split(' ');
  const nameTokens = params.name.split(' ');
  const tokenScores = queryTokens.map((queryToken) => bestTokenScore(queryToken, nameTokens));
  const matchedCount = tokenScores.filter((score) => score > 0).length;
  const queryCoverage = sum(tokenScores) / queryTokens.length;
  const nameCoverage = Math.min(1, matchedCount / nameTokens.length);

  return queryCoverage * (CONTAINMENT_BASE_SCORE + CONTAINMENT_COVERAGE_WEIGHT * nameCoverage);
}

function bestTokenScore(queryToken: string, nameTokens: readonly string[]): number {
  return Math.max(...nameTokens.map((nameToken) => scoreToken(queryToken, nameToken)));
}

function scoreToken(queryToken: string, nameToken: string): number {
  if (queryToken === nameToken) {
    return 1;
  }

  if (queryToken.length >= MIN_PREFIX_LENGTH && nameToken.startsWith(queryToken)) {
    return PREFIX_TOKEN_SCORE;
  }

  const similarity = stringSimilarity(queryToken, nameToken);
  return similarity >= MIN_TOKEN_SIMILARITY ? similarity : 0;
}

/** 1 − Levenshtein distance / longest length. Callers handle equal strings first, so the length is never 0. */
function stringSimilarity(left: string, right: string): number {
  return 1 - levenshteinDistance(left, right) / Math.max(left.length, right.length);
}

/** Classic two-row Levenshtein; walks the previous row by value so no index can be out of range. */
function levenshteinDistance(left: string, right: string): number {
  let previousRow = Array.from({ length: right.length + 1 }, (_, index) => index);
  let distance = right.length;

  for (let leftIndex = 0; leftIndex < left.length; leftIndex++) {
    const leftChar = left.charAt(leftIndex);
    let diagonal = leftIndex;
    distance = leftIndex + 1;
    const currentRow = [distance];
    for (const [rightIndex, above] of previousRow.slice(1).entries()) {
      const substitutionCost = leftChar === right.charAt(rightIndex) ? 0 : 1;
      distance = Math.min(above + 1, distance + 1, diagonal + substitutionCost);
      diagonal = above;
      currentRow.push(distance);
    }
    previousRow = currentRow;
  }

  return distance;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function roundScore(score: number): number {
  return Math.round(score * SCORE_DECIMALS_FACTOR) / SCORE_DECIMALS_FACTOR;
}
