/**
 * Creatures-hit estimator: the average number of creatures each cast of a rotation part hits,
 * where that number came from and how much it can vary (PLANO §3.3–§3.4).
 *
 * Precedence: user > measured > default > fallback-1. Defaults are picked from the most specific
 * level with data: spawn → vocation × solo/party → vocation. The range is never invented: it is the
 * min..max of the per-spawn means of the same regime, and only exists with 2+ spawns of 30+ casts.
 */

import { z } from 'zod';
import defaultsData from '../data/creatures-hit.defaults.json' with { type: 'json' };
import { BUNDLE_SPLIT_RULES, type BundleSplitRule } from '../constants/bundle-split.constants.js';
import {
  Confidence,
  CreaturesHitSource,
  HuntType,
  PartyMode,
  type CreaturesHitDefaultRow,
  type CreaturesHitEstimate,
  type CreaturesHitRange,
  type EstimateCreaturesHitFn,
  type EstimateCreaturesHitParams,
} from '../models/creatures-hit.models.js';
import type { MetaCatalog, MetaSpell, VocationId } from '../models/meta.models.js';
import { normalizeName } from './name-resolver.js';

/** A default row as stored in `creatures-hit.defaults.json`. */
export interface CreaturesHitDefaultTableRow extends CreaturesHitDefaultRow {
  /**
   * True when the value is the total across every part of a bundled spell (e.g. "Executioner's
   * Throw hits 3.2"), recorded on the base spell id. Such a row is split with `BUNDLE_SPLIT_RULES`
   * and never used as the value of a single part.
   */
  readonly isBundleTotal?: boolean;
}

/** Codes of the follow-up questions the assistant should ask the player. */
export enum CreaturesHitQuestionCode {
  SpellNotFound = 'SPELL_NOT_FOUND',
  SpellNotForVocation = 'SPELL_NOT_FOR_VOCATION',
  BundleStageUnknown = 'BUNDLE_STAGE_UNKNOWN',
  BundleSplit = 'BUNDLE_SPLIT',
  BundleTotalNotSplittable = 'BUNDLE_TOTAL_NOT_SPLITTABLE',
  PartyModeUnknown = 'PARTY_MODE_UNKNOWN',
  BossAdds = 'BOSS_ADDS',
  MeasureSuggested = 'MEASURE_SUGGESTED',
  ExplicitValueUnused = 'EXPLICIT_VALUE_UNUSED',
}

/** A question for the player, in pt-BR. */
export interface CreaturesHitQuestion {
  readonly code: CreaturesHitQuestionCode;
  readonly text: string;
  readonly spellId?: number;
}

/** A value the player gave or measured, which always wins over defaults. */
export interface ExplicitCreaturesHit {
  readonly spellId: number;
  readonly creaturesHit: number;
  readonly source: CreaturesHitSource.User | CreaturesHitSource.Measured;
  /** Measured casts behind the value (measured values only). */
  readonly casts?: number;
  /** True when the value is a bundle total ("pego uns 4 com o Exec"), not the value of one part. */
  readonly isBundleTotal?: boolean;
}

/** Input of the detailed estimator: the contract params plus explicit values. */
export interface CreaturesHitReportParams extends EstimateCreaturesHitParams {
  readonly catalog: MetaCatalog;
  readonly explicitValues?: readonly ExplicitCreaturesHit[];
}

/** What kinds of values a report used, so tools can raise the matching warnings. */
export interface CreaturesHitUsage {
  readonly usedDefaultRows: boolean;
  readonly assumedBundleSplit: boolean;
  readonly usedMeasured: boolean;
}

/** Estimates plus the questions the assistant should ask to improve them. */
export interface CreaturesHitReport {
  readonly estimates: readonly CreaturesHitEstimate[];
  readonly questions: readonly CreaturesHitQuestion[];
  readonly usage: CreaturesHitUsage;
}

/** Detailed estimator; never throws. */
export type CreaturesHitReporterFn = (params: CreaturesHitReportParams) => CreaturesHitReport;

/** Spawn means from fewer casts than this are too noisy to be a default or part of a range. */
export const MIN_SPAWN_CASTS = 30;
/** Below this many casts a default has low confidence. */
export const MEDIUM_CONFIDENCE_MIN_CASTS = 60;
/** From this many casts on a default has high confidence. */
export const HIGH_CONFIDENCE_MIN_CASTS = 150;

const ROUNDING_FACTOR = 100;
const PERCENT = 100;
const SIDES_TARGETS_LABEL = 'Sides';
const PALADIN: VocationId = 'paladin';
const AUTO_ATTACK_SPELL_TYPE = 'auto';
const VOCATION_IDS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const satisfies readonly VocationId[];
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const CONFIDENCE_RANK: Readonly<Record<Confidence, number>> = {
  [Confidence.Low]: 0,
  [Confidence.Medium]: 1,
  [Confidence.High]: 2,
};

const CONFIDENCE_LABELS: Readonly<Record<Confidence, string>> = {
  [Confidence.Low]: 'baixa',
  [Confidence.Medium]: 'média',
  [Confidence.High]: 'alta',
};

/** pt-BR wording of the bonus target groups of `BUNDLE_SPLIT_RULES`. */
const BONUS_LABEL_TEXT: Readonly<Record<string, string>> = {
  'Red HP': 'com HP vermelho',
  'Green HP': 'com HP verde',
};

const USER_SOURCE_DETAIL = 'Informado pelo jogador';
const MEASURED_SOURCE_DETAIL = 'Medição informada (ex.: Classificador by Porfz)';
const FALLBACK_SOURCE_DETAIL = 'Padrão da API do TibiaTools (1 alvo)';
const AUTO_ATTACK_FACT_DETAIL = 'Regra do jogo: auto-attack corpo a corpo, de wand ou de rod atinge 1 criatura';
const BOSS_SOURCE_DETAIL = 'Boss sem adds: só o boss é atingido (PLANO §3.4)';
const NO_RANGE_NOTE = 'Sem dados de variação entre hunts.';
const FALLBACK_NOTE =
  'Sem dado para esta spell: usado 1 alvo (padrão da API). Meça com o Classificador (prompt medir_alvos) ou informe a média que você vê no jogo.';
const PALADIN_AUTO_ATTACK_NOTE =
  'Paladin: com munição de área (ex.: diamond arrow) o auto-attack atinge várias criaturas; informe a média. Com munição comum, 1 está certo.';
const BOSS_NOTE = 'Em boss sem adds, cada cast atinge só o boss. Se o boss tiver adds, meça com o Classificador ou informe a média.';

/** Level of the default table a row was picked from, most specific first. */
enum DefaultTier {
  Spawn = 'spawn',
  VocationParty = 'vocation-party',
  Vocation = 'vocation',
  VocationAnyParty = 'vocation-any-party',
}

const TIER_ORDER: readonly DefaultTier[] = [
  DefaultTier.Spawn,
  DefaultTier.VocationParty,
  DefaultTier.Vocation,
  DefaultTier.VocationAnyParty,
];

const PARTY_MODE_TEXT: Readonly<Record<PartyMode, string>> = {
  [PartyMode.Solo]: 'solo',
  [PartyMode.Party]: 'party',
};

const defaultRowSchema = z.object({
  spellId: z.number().int().positive(),
  creaturesHit: z.number().min(0),
  vocation: z.enum(VOCATION_IDS),
  huntType: z.enum(HuntType),
  partyMode: z.enum(PartyMode).optional(),
  spawn: z.string().min(1).optional(),
  casts: z.number().int().min(0).optional(),
  source: z.string().min(1),
  sourceUrl: z.url().optional(),
  permission: z.enum(['public-tibiatools', 'granted', 'pending']),
  recordedAt: z.string().regex(ISO_DATE_PATTERN),
  isBundleTotal: z.boolean().optional(),
});

const defaultsFileSchema = z.object({
  description: z.string(),
  rows: z.array(defaultRowSchema),
});

/** Validates the content of `creatures-hit.defaults.json`; throws on malformed data. */
export function parseCreaturesHitDefaultRows(data: unknown): readonly CreaturesHitDefaultTableRow[] {
  return defaultsFileSchema.parse(data).rows;
}

/** Every row shipped in `src/data/creatures-hit.defaults.json` (pending rows included, never served). */
export const CREATURES_HIT_DEFAULT_ROWS: readonly CreaturesHitDefaultTableRow[] = parseCreaturesHitDefaultRows(defaultsData);

/** Rows that may be shown or used: everything except rows still waiting for permission. */
export function selectServableRows<TRow extends CreaturesHitDefaultRow>(rows: readonly TRow[]): readonly TRow[] {
  return rows.filter((row) => row.permission !== 'pending');
}

/** Confidence of a default from its sample size; unknown sample → low. */
export function confidenceFromCasts(casts: number | undefined): Confidence {
  if (casts === undefined || casts < MEDIUM_CONFIDENCE_MIN_CASTS) {
    return Confidence.Low;
  }

  return casts < HIGH_CONFIDENCE_MIN_CASTS ? Confidence.Medium : Confidence.High;
}

/** Builds the detailed estimator (estimates + questions) over a default table. */
export function createCreaturesHitReporter(rows: readonly CreaturesHitDefaultTableRow[]): CreaturesHitReporterFn {
  const servableRows = selectServableRows(rows);
  return (params) => buildReport({ rows: servableRows, params });
}

/** Builds an `EstimateCreaturesHitFn` over a default table (rows with permission `pending` are dropped). */
export function createCreaturesHitEstimator(rows: readonly CreaturesHitDefaultTableRow[]): EstimateCreaturesHitFn {
  const reporter = createCreaturesHitReporter(rows);
  return (params) => reporter(params).estimates;
}

/** Detailed estimator over the shipped default table. */
export const estimateCreaturesHitReport: CreaturesHitReporterFn = createCreaturesHitReporter(CREATURES_HIT_DEFAULT_ROWS);

/** Estimator over the shipped default table (see `EstimateCreaturesHitFn`). */
export const estimateCreaturesHit: EstimateCreaturesHitFn = createCreaturesHitEstimator(CREATURES_HIT_DEFAULT_ROWS);

interface EstimationContext {
  readonly params: CreaturesHitReportParams;
  readonly spellsById: ReadonlyMap<number, MetaSpell>;
  /** Servable rows of the requested vocation, outside boss sessions. */
  readonly rows: readonly CreaturesHitDefaultTableRow[];
  readonly spawnKey: string | null;
}

/** One requested spell and the parts sent with it (bundle expanded). */
interface SpellGroup {
  readonly requested: MetaSpell;
  readonly parts: readonly MetaSpell[];
  readonly splitRule: BundleSplitRule | undefined;
  /** An extra (staged) part of this spell, when the spell was requested without any stage. */
  readonly stagedExample: MetaSpell | undefined;
}

interface GroupResult {
  readonly estimates: readonly CreaturesHitEstimate[];
  readonly questions: readonly CreaturesHitQuestion[];
  readonly usedDefaultRows: boolean;
  readonly assumedBundleSplit: boolean;
}

interface TierPick {
  readonly row: CreaturesHitDefaultTableRow;
  readonly tier: DefaultTier;
}

const EMPTY_GROUP_RESULT: GroupResult = { estimates: [], questions: [], usedDefaultRows: false, assumedBundleSplit: false };

function buildReport(params: {
  readonly rows: readonly CreaturesHitDefaultTableRow[];
  readonly params: CreaturesHitReportParams;
}): CreaturesHitReport {
  const request = params.params;
  const spellsById = new Map(request.catalog.spells.map((spell) => [spell.id, spell]));
  const context: EstimationContext = {
    params: request,
    spellsById,
    rows: params.rows.filter((row) => row.vocation === request.vocation && row.huntType !== HuntType.Boss),
    spawnKey: normalizeSpawn(request.spawn),
  };

  const missingQuestions = request.spellIds
    .filter((spellId) => !spellsById.has(spellId))
    .map((spellId) => ({
      code: CreaturesHitQuestionCode.SpellNotFound,
      text: `A spell de id ${spellId} não existe nos dados do TibiaTools; confira o id com tibia_search_game_data.`,
      spellId,
    }));
  const groups = buildGroups(context);
  const groupResults = groups.map((group) => estimateGroup({ group, context }));
  const estimates = uniqueBySpellId(groupResults.flatMap((result) => result.estimates));

  return {
    estimates,
    questions: dedupeQuestions([
      ...missingQuestions,
      ...groupResults.flatMap((result) => result.questions),
      ...buildUnusedExplicitQuestions({ groups, context }),
      ...buildMeasureQuestion(estimates),
    ]),
    usage: {
      usedDefaultRows: groupResults.some((result) => result.usedDefaultRows),
      assumedBundleSplit: groupResults.some((result) => result.assumedBundleSplit),
      usedMeasured: estimates.some((estimate) => estimate.source === CreaturesHitSource.Measured),
    },
  };
}

function buildGroups(context: EstimationContext): readonly SpellGroup[] {
  const requested = uniqueNumbers(context.params.spellIds)
    .map((spellId) => context.spellsById.get(spellId))
    .filter((spell): spell is MetaSpell => spell !== undefined);
  const groups = requested.map((spell) => createGroup({ spell, context }));

  return groups.filter((group, index) => !isCoveredByOtherGroup({ group, index, groups }));
}

function createGroup(params: { readonly spell: MetaSpell; readonly context: EstimationContext }): SpellGroup {
  const { spell, context } = params;
  const parts = uniqueNumbers([...spell.bundledSpellIds, spell.id])
    .map((partId) => context.spellsById.get(partId))
    .filter((part): part is MetaSpell => part !== undefined);
  const stagedExtra = context.params.catalog.spells.find(
    (candidate) => candidate.isExtra && candidate.id !== spell.id && candidate.bundledSpellIds.includes(spell.id),
  );

  return {
    requested: spell,
    parts,
    splitRule: BUNDLE_SPLIT_RULES.find((rule) => rule.scope === spell.scope),
    stagedExample: parts.length === 1 ? stagedExtra : undefined,
  };
}

/** A request whose parts are all sent by a bigger request is dropped (e.g. Exec base next to Exec stage 2). */
function isCoveredByOtherGroup(params: {
  readonly group: SpellGroup;
  readonly index: number;
  readonly groups: readonly SpellGroup[];
}): boolean {
  const partIds = params.group.parts.map((part) => part.id);

  return params.groups.some((other, otherIndex) => {
    if (otherIndex === params.index) {
      return false;
    }

    const otherIds = new Set(other.parts.map((part) => part.id));
    const isSubset = partIds.every((partId) => otherIds.has(partId));
    return isSubset && otherIds.size > partIds.length;
  });
}

function estimateGroup(params: { readonly group: SpellGroup; readonly context: EstimationContext }): GroupResult {
  const { group, context } = params;
  const contextQuestions = buildGroupQuestions({ group, context });
  const explicit = estimateExplicit({ group, context });
  const remaining = group.parts.filter((part) => !explicit.estimates.some((estimate) => estimate.spellId === part.id));
  const automatic = estimateAutomatic({ group, parts: remaining, context });
  const byPartOrder = [...explicit.estimates, ...automatic.estimates].sort(
    (left, right) => partIndex(group, left.spellId) - partIndex(group, right.spellId),
  );

  return {
    estimates: byPartOrder,
    questions: [...contextQuestions, ...explicit.questions, ...automatic.questions],
    usedDefaultRows: automatic.usedDefaultRows,
    assumedBundleSplit: explicit.assumedBundleSplit || automatic.assumedBundleSplit,
  };
}

function partIndex(group: SpellGroup, spellId: number): number {
  return group.parts.findIndex((part) => part.id === spellId);
}

function buildGroupQuestions(params: { readonly group: SpellGroup; readonly context: EstimationContext }): readonly CreaturesHitQuestion[] {
  const { group, context } = params;
  const questions: CreaturesHitQuestion[] = [];
  if (!group.requested.vocations.includes(context.params.vocation)) {
    questions.push({
      code: CreaturesHitQuestionCode.SpellNotForVocation,
      text: `${group.requested.name} não é uma spell de ${context.params.vocation}; confira a spell ou a vocação.`,
      spellId: group.requested.id,
    });
  }

  const example = group.stagedExample;
  if (example) {
    questions.push({
      code: CreaturesHitQuestionCode.BundleStageUnknown,
      text: `${group.requested.name}: você tem o bônus desta spell na Wheel (stage 1–3)? Se tiver, use a variante com o stage (ex.: "${example.name}") para estimar a parte "${targetGroupName(example)}" separada.`,
      spellId: group.requested.id,
    });
  }

  return questions;
}

// ---------------------------------------------------------------------------------------------
// Explicit values (user > measured)
// ---------------------------------------------------------------------------------------------

function estimateExplicit(params: { readonly group: SpellGroup; readonly context: EstimationContext }): GroupResult {
  const { group, context } = params;
  const partEstimates = group.parts.flatMap((part) => {
    const explicit = pickExplicit({ context, predicate: (candidate) => isExplicitForPart({ explicit: candidate, part, context }) });
    return explicit ? [explicitEstimate({ part, group, explicit })] : [];
  });
  const total = pickExplicit({ context, predicate: (candidate) => isExplicitTotalOf({ explicit: candidate, group, context }) });
  if (!total) {
    return { ...EMPTY_GROUP_RESULT, estimates: partEstimates };
  }

  const missingParts = group.parts.filter((part) => !partEstimates.some((estimate) => estimate.spellId === part.id));
  return applyExplicitTotal({ group, total, missingParts, partEstimates });
}

/** The player's own number wins over a measured one for the same part. */
function pickExplicit(params: {
  readonly context: EstimationContext;
  readonly predicate: (explicit: ExplicitCreaturesHit) => boolean;
}): ExplicitCreaturesHit | undefined {
  const matches = (params.context.params.explicitValues ?? []).filter(params.predicate);
  return matches.find((explicit) => explicit.source === CreaturesHitSource.User) ?? matches[0];
}

function isExplicitForPart(params: {
  readonly explicit: ExplicitCreaturesHit;
  readonly part: MetaSpell;
  readonly context: EstimationContext;
}): boolean {
  return !params.explicit.isBundleTotal && isSamePart(params.context.spellsById.get(params.explicit.spellId), params.part);
}

function isExplicitTotalOf(params: {
  readonly explicit: ExplicitCreaturesHit;
  readonly group: SpellGroup;
  readonly context: EstimationContext;
}): boolean {
  const spell = params.context.spellsById.get(params.explicit.spellId);
  return params.explicit.isBundleTotal === true && spell !== undefined && spell.scope === params.group.requested.scope;
}

function applyExplicitTotal(params: {
  readonly group: SpellGroup;
  readonly total: ExplicitCreaturesHit;
  readonly missingParts: readonly MetaSpell[];
  readonly partEstimates: readonly CreaturesHitEstimate[];
}): GroupResult {
  const { group, total, missingParts, partEstimates } = params;
  const [onlyMissing] = missingParts;
  if (!onlyMissing) {
    return { ...EMPTY_GROUP_RESULT, estimates: partEstimates };
  }

  if (group.parts.length === 1) {
    return { ...EMPTY_GROUP_RESULT, estimates: [explicitEstimate({ part: onlyMissing, group, explicit: total })] };
  }

  const rule = group.splitRule;
  if (!rule) {
    return {
      ...EMPTY_GROUP_RESULT,
      estimates: partEstimates,
      questions: [
        {
          code: CreaturesHitQuestionCode.BundleTotalNotSplittable,
          text: `${group.requested.name}: as partes (${group.parts.map(targetGroupName).join(', ')}) atingem grupos diferentes e não há fração medida para dividir o total ${formatNumber(total.creaturesHit)}. Quantos alvos cada parte atinge?`,
          spellId: group.requested.id,
        },
      ],
    };
  }

  if (missingParts.length === 1) {
    const givenSum = partEstimates.reduce((sum, estimate) => sum + estimate.creaturesHit, 0);
    const derived = explicitEstimate({
      part: onlyMissing,
      group,
      explicit: { ...total, creaturesHit: Math.max(0, total.creaturesHit - givenSum) },
      note: `Derivado do total informado (${formatNumber(total.creaturesHit)}) menos as outras partes.`,
    });
    return { ...EMPTY_GROUP_RESULT, estimates: [...partEstimates, derived] };
  }

  const split = splitTotal({
    group,
    rule,
    total: total.creaturesHit,
    build: (part, value, note) =>
      explicitEstimate({ part, group, explicit: { ...total, creaturesHit: value }, note, confidenceCap: rule.confidence }),
  });
  return { ...EMPTY_GROUP_RESULT, ...split, assumedBundleSplit: true };
}

function explicitEstimate(params: {
  readonly part: MetaSpell;
  readonly group: SpellGroup;
  readonly explicit: ExplicitCreaturesHit;
  readonly note?: string;
  readonly confidenceCap?: Confidence;
}): CreaturesHitEstimate {
  const { explicit } = params;
  const isUser = explicit.source === CreaturesHitSource.User;
  const baseConfidence = explicitConfidence(explicit);
  const confidence = minConfidence(baseConfidence, params.confidenceCap ?? Confidence.High);

  return omitUndefined<CreaturesHitEstimate>({
    ...describePart(params.part, params.group),
    creaturesHit: roundValue(explicit.creaturesHit),
    source: explicit.source,
    confidence,
    casts: isUser ? undefined : explicit.casts,
    sourceDetail: isUser ? USER_SOURCE_DETAIL : MEASURED_SOURCE_DETAIL,
    note: params.note,
  });
}

/** The player's own number is trusted; a measurement is graded by its casts (medium when unknown). */
function explicitConfidence(explicit: ExplicitCreaturesHit): Confidence {
  if (explicit.source === CreaturesHitSource.User) {
    return Confidence.High;
  }

  return explicit.casts === undefined ? Confidence.Medium : confidenceFromCasts(explicit.casts);
}

// ---------------------------------------------------------------------------------------------
// Automatic values (boss rule, auto-attack fact, defaults, fallback-1)
// ---------------------------------------------------------------------------------------------

function estimateAutomatic(params: {
  readonly group: SpellGroup;
  readonly parts: readonly MetaSpell[];
  readonly context: EstimationContext;
}): GroupResult {
  const { group, parts, context } = params;
  if (parts.length === 0) {
    return EMPTY_GROUP_RESULT;
  }

  if (context.params.huntType === HuntType.Boss) {
    return estimateBoss({ group, parts });
  }

  const bundled = estimateSplitBundle({ group, parts, context });
  if (bundled) {
    return bundled;
  }

  const results = parts.map((part) => estimateSinglePart({ part, group, context }));
  return mergeResults(results);
}

function estimateBoss(params: { readonly group: SpellGroup; readonly parts: readonly MetaSpell[] }): GroupResult {
  const { group } = params;
  const estimates = params.parts.map((part) => {
    const isZero = isBossZeroPart(part, group);
    const note = isZero ? describeBossZeroPart(part) : BOSS_NOTE;
    return {
      ...describePart(part, group),
      creaturesHit: isZero ? 0 : 1,
      source: CreaturesHitSource.Default,
      confidence: Confidence.Medium,
      sourceDetail: BOSS_SOURCE_DETAIL,
      note,
    };
  });

  return {
    ...EMPTY_GROUP_RESULT,
    estimates,
    questions: [{ code: CreaturesHitQuestionCode.BossAdds, text: 'O boss tem adds (criaturas extras) durante a luta? Se tiver, 1 alvo subestima as spells de área: meça com o Classificador.' }],
  };
}

function describeBossZeroPart(part: MetaSpell): string {
  if (part.targetsLabel === SIDES_TARGETS_LABEL) {
    return 'Em boss sem adds, as laterais do beam não têm outra criatura para atingir; usado 0.';
  }

  return `Em boss sem adds, usado 0 na parte "${targetGroupName(part)}". Se o boss passa parte da luta nessa condição (ex.: HP vermelho), informe a fração dos casts.`;
}

/** Disjoint target groups: on a lone boss the bonus group (or the beam sides) hits nothing extra. */
function isBossZeroPart(part: MetaSpell, group: SpellGroup): boolean {
  if (group.parts.length < 2 || !part.isExtra) {
    return false;
  }

  if (part.targetsLabel === SIDES_TARGETS_LABEL) {
    return true;
  }

  return group.splitRule !== undefined && part.targetsLabel === group.splitRule.bonusTargetsLabel;
}

function estimateSinglePart(params: {
  readonly part: MetaSpell;
  readonly group: SpellGroup;
  readonly context: EstimationContext;
}): GroupResult {
  const { part, group, context } = params;
  const isAutoAttack = part.spellType === AUTO_ATTACK_SPELL_TYPE;
  if (isAutoAttack && context.params.vocation !== PALADIN) {
    return {
      ...EMPTY_GROUP_RESULT,
      estimates: [
        { ...describePart(part, group), creaturesHit: 1, source: CreaturesHitSource.Default, confidence: Confidence.High, sourceDetail: AUTO_ATTACK_FACT_DETAIL },
      ],
    };
  }

  const pick = findInTiers(context, (tierRows, tier): TierPick | undefined => {
    const row = pickBestRow(tierRows.filter((candidate) => rowMatchesPart({ row: candidate, part, context })), part.id);
    return row ? { row, tier } : undefined;
  });
  if (!pick) {
    return { ...EMPTY_GROUP_RESULT, estimates: [fallbackEstimate({ part, group, note: isAutoAttack ? PALADIN_AUTO_ATTACK_NOTE : FALLBACK_NOTE })] };
  }

  return {
    ...EMPTY_GROUP_RESULT,
    estimates: [defaultEstimate({ part, group, pick, context })],
    questions: partyModeQuestions(pick),
    usedDefaultRows: true,
  };
}

/**
 * Bundles with a measured split rule (Executioner's Throw, bursts): the two target groups are
 * disjoint, so a total default can be split, and with no stage selected the base part gets the total.
 */
function estimateSplitBundle(params: {
  readonly group: SpellGroup;
  readonly parts: readonly MetaSpell[];
  readonly context: EstimationContext;
}): GroupResult | null {
  const { group, parts, context } = params;
  const rule = group.splitRule;
  if (!rule) {
    return null;
  }

  // Parts come from the whole group: when the player gave one part, the other still gets its
  // share of a total default instead of falling back to 1.
  const basePart = group.parts.find((part) => part.targetsLabel === rule.baseTargetsLabel);
  const bonusPart = group.parts.find((part) => part.targetsLabel === rule.bonusTargetsLabel);
  if (basePart && bonusPart) {
    const both = estimateBothSplitParts({ group, rule, basePart, bonusPart, context });
    return both ? keepRemainingParts(both, parts) : null;
  }

  if (basePart && group.stagedExample && parts.includes(basePart)) {
    return estimateBaseWithoutStage({ group, rule, basePart, bonusSibling: group.stagedExample, context });
  }

  return null;
}

/** Drops the estimates of parts that already have an explicit value. */
function keepRemainingParts(result: GroupResult, parts: readonly MetaSpell[]): GroupResult {
  const remainingIds = new Set(parts.map((part) => part.id));
  return { ...result, estimates: result.estimates.filter((estimate) => remainingIds.has(estimate.spellId)) };
}

function estimateBothSplitParts(params: {
  readonly group: SpellGroup;
  readonly rule: BundleSplitRule;
  readonly basePart: MetaSpell;
  readonly bonusPart: MetaSpell;
  readonly context: EstimationContext;
}): GroupResult | null {
  const { group, rule, basePart, bonusPart, context } = params;
  const found = findInTiers(context, (tierRows, tier) => {
    const baseRow = pickBestRow(tierRows.filter((row) => rowMatchesPart({ row, part: basePart, context })), basePart.id);
    const bonusRow = pickBestRow(tierRows.filter((row) => rowMatchesPart({ row, part: bonusPart, context })), bonusPart.id);
    if (baseRow && bonusRow) {
      return { kind: 'parts' as const, base: { row: baseRow, tier }, bonus: { row: bonusRow, tier } };
    }

    const totalRow = pickBestRow(tierRows.filter((row) => isTotalRowOf({ row, group, context })), group.requested.id);
    return totalRow ? { kind: 'total' as const, total: { row: totalRow, tier } } : undefined;
  });
  if (!found) {
    return null;
  }

  if (found.kind === 'parts') {
    const estimates = [
      defaultEstimate({ part: basePart, group, pick: found.base, context }),
      defaultEstimate({ part: bonusPart, group, pick: found.bonus, context }),
    ];
    return { ...EMPTY_GROUP_RESULT, estimates, questions: partyModeQuestions(found.base), usedDefaultRows: true };
  }

  const totalPick = found.total;
  const split = splitTotal({
    group,
    rule,
    total: totalPick.row.creaturesHit,
    build: (part, value, note) => ({
      ...defaultEstimate({ part, group, pick: totalPick, context, isRangeAllowed: false }),
      creaturesHit: roundValue(value),
      confidence: minConfidence(confidenceFromCasts(totalPick.row.casts), rule.confidence),
      note,
    }),
  });
  return { ...split, questions: [...split.questions, ...partyModeQuestions(totalPick)], usedDefaultRows: true, assumedBundleSplit: true };
}

function estimateBaseWithoutStage(params: {
  readonly group: SpellGroup;
  readonly rule: BundleSplitRule;
  readonly basePart: MetaSpell;
  /** A staged extra of the same spell; for split-rule spells it carries the bonus target group. */
  readonly bonusSibling: MetaSpell;
  readonly context: EstimationContext;
}): GroupResult {
  const { group, rule, basePart, bonusSibling, context } = params;
  const found = findInTiers(context, (tierRows, tier) => {
    const totalRow = pickBestRow(tierRows.filter((row) => isTotalRowOf({ row, group, context })), basePart.id);
    if (totalRow) {
      return { pick: { row: totalRow, tier }, value: totalRow.creaturesHit, note: 'Sem bônus da Wheel, todas as criaturas recebem o dano base: usado o total da spell.' };
    }

    const baseRow = pickBestRow(tierRows.filter((row) => rowMatchesPart({ row, part: basePart, context })), basePart.id);
    const bonusRow = pickBestRow(tierRows.filter((row) => rowMatchesPart({ row, part: bonusSibling, context })), bonusSibling.id);
    if (!baseRow || !bonusRow) {
      return undefined;
    }

    return {
      pick: { row: baseRow, tier },
      value: baseRow.creaturesHit + bonusRow.creaturesHit,
      note: `Sem bônus da Wheel, todas as criaturas recebem o dano base: somadas as partes "${rule.baseTargetsLabel}" (${formatNumber(baseRow.creaturesHit)}) e "${rule.bonusTargetsLabel}" (${formatNumber(bonusRow.creaturesHit)}).`,
    };
  });
  if (!found) {
    return { ...EMPTY_GROUP_RESULT, estimates: [fallbackEstimate({ part: basePart, group, note: FALLBACK_NOTE })] };
  }

  const estimate = defaultEstimate({ part: basePart, group, pick: found.pick, context, isRangeAllowed: false });
  return {
    ...EMPTY_GROUP_RESULT,
    estimates: [{ ...estimate, creaturesHit: roundValue(found.value), note: joinNotes([found.note, estimate.note]) }],
    questions: partyModeQuestions(found.pick),
    usedDefaultRows: true,
  };
}

function splitTotal(params: {
  readonly group: SpellGroup;
  readonly rule: BundleSplitRule;
  readonly total: number;
  readonly build: (part: MetaSpell, value: number, note: string) => CreaturesHitEstimate;
}): GroupResult {
  const { group, rule, total } = params;
  const bonusValue = roundValue(total * rule.bonusShare);
  const baseValue = roundValue(Math.max(0, total - bonusValue));
  const percent = Math.round(rule.bonusShare * PERCENT);
  const bonusText = BONUS_LABEL_TEXT[rule.bonusTargetsLabel] ?? `na parte "${rule.bonusTargetsLabel}"`;
  const note = `Divisão estimada do total ${formatNumber(total)}: ${percent}% ${bonusText} (${rule.basis}; confiança ${CONFIDENCE_LABELS[rule.confidence]}). ${rule.caveat}`;
  const estimates = group.parts
    .filter((part) => part.targetsLabel === rule.bonusTargetsLabel || part.targetsLabel === rule.baseTargetsLabel)
    .map((part) => params.build(part, part.targetsLabel === rule.bonusTargetsLabel ? bonusValue : baseValue, note));

  return {
    ...EMPTY_GROUP_RESULT,
    estimates,
    questions: [
      {
        code: CreaturesHitQuestionCode.BundleSplit,
        text: `${group.requested.name}: das ${formatNumber(total)} criaturas por cast, quantas estavam ${bonusText}? Usei ${percent}% (${formatNumber(bonusValue)}) até você confirmar.`,
        spellId: group.requested.id,
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// Default table lookup
// ---------------------------------------------------------------------------------------------

function findInTiers<TResult>(
  context: EstimationContext,
  pick: (tierRows: readonly CreaturesHitDefaultTableRow[], tier: DefaultTier) => TResult | undefined,
): TResult | undefined {
  for (const tier of TIER_ORDER) {
    const tierRows = context.rows.filter((row) => isRowInTier({ row, tier, context }));
    const result = pick(tierRows, tier);
    if (result !== undefined) {
      return result;
    }
  }

  return undefined;
}

function isRowInTier(params: {
  readonly row: CreaturesHitDefaultTableRow;
  readonly tier: DefaultTier;
  readonly context: EstimationContext;
}): boolean {
  const { row, tier, context } = params;
  const partyMode = context.params.partyMode;
  switch (tier) {
    case DefaultTier.Spawn:
      return isSpawnRowUsable({ row, context });
    case DefaultTier.VocationParty:
      return partyMode !== undefined && row.spawn === undefined && row.partyMode === partyMode;
    case DefaultTier.Vocation:
      return row.spawn === undefined && row.partyMode === undefined;
    case DefaultTier.VocationAnyParty:
      return partyMode === undefined && row.spawn === undefined && row.partyMode !== undefined;
  }
}

function isSpawnRowUsable(params: { readonly row: CreaturesHitDefaultTableRow; readonly context: EstimationContext }): boolean {
  const { row, context } = params;
  if (context.spawnKey === null || row.spawn === undefined || normalizeName(row.spawn) !== context.spawnKey) {
    return false;
  }

  const isRegimeMatch = context.params.partyMode === undefined || row.partyMode === context.params.partyMode;
  return isRegimeMatch && (row.casts === undefined || row.casts >= MIN_SPAWN_CASTS);
}

/** A part row matches its own id, or the same target group of another stage (e.g. "Red HP" of stage 1 and 2). */
function isSamePart(candidate: MetaSpell | undefined, part: MetaSpell): boolean {
  if (!candidate) {
    return false;
  }

  if (candidate.id === part.id) {
    return true;
  }

  return candidate.scope === part.scope && candidate.targetsLabel !== undefined && candidate.targetsLabel === part.targetsLabel;
}

function rowMatchesPart(params: {
  readonly row: CreaturesHitDefaultTableRow;
  readonly part: MetaSpell;
  readonly context: EstimationContext;
}): boolean {
  return !params.row.isBundleTotal && isSamePart(params.context.spellsById.get(params.row.spellId), params.part);
}

function isTotalRowOf(params: {
  readonly row: CreaturesHitDefaultTableRow;
  readonly group: SpellGroup;
  readonly context: EstimationContext;
}): boolean {
  const spell = params.context.spellsById.get(params.row.spellId);
  return params.row.isBundleTotal === true && spell !== undefined && spell.scope === params.group.requested.scope;
}

/** Prefers a row recorded on the exact id, then the biggest sample. */
function pickBestRow(
  rows: readonly CreaturesHitDefaultTableRow[],
  preferredSpellId: number,
): CreaturesHitDefaultTableRow | undefined {
  const [best] = [...rows].sort(compareRows(preferredSpellId));
  return best;
}

/** Sort order of candidate rows: exact id first, then the biggest sample. */
function compareRows(
  preferredSpellId: number,
): (left: CreaturesHitDefaultTableRow, right: CreaturesHitDefaultTableRow) => number {
  return (left, right) => {
    const exactIdOrder = Number(right.spellId === preferredSpellId) - Number(left.spellId === preferredSpellId);
    return exactIdOrder !== 0 ? exactIdOrder : sampleSize(right) - sampleSize(left);
  };
}

/** Rows without a known sample rank below any measured one. */
function sampleSize(row: CreaturesHitDefaultTableRow): number {
  return row.casts ?? 0;
}

function defaultEstimate(params: {
  readonly part: MetaSpell;
  readonly group: SpellGroup;
  readonly pick: TierPick;
  readonly context: EstimationContext;
  readonly isRangeAllowed?: boolean;
}): CreaturesHitEstimate {
  const { part, group, pick, context } = params;
  const regime = context.params.partyMode ?? pick.row.partyMode;
  const spread = params.isRangeAllowed === false ? null : computeSpawnSpread({ part, regime, context });
  const notes = [
    context.spawnKey !== null && pick.tier !== DefaultTier.Spawn
      ? 'Não há média com 30+ casts para o spawn informado; usado o valor de um nível menos específico.'
      : undefined,
    pick.tier === DefaultTier.VocationAnyParty ? 'Solo/party não informado: usado o valor do modo com mais casts.' : undefined,
    spread?.range ? undefined : NO_RANGE_NOTE,
    spread?.excludedNote,
  ];

  return omitUndefined<CreaturesHitEstimate>({
    ...describePart(part, group),
    creaturesHit: roundValue(pick.row.creaturesHit),
    source: CreaturesHitSource.Default,
    confidence: confidenceFromCasts(pick.row.casts),
    range: spread?.range,
    casts: pick.row.casts,
    sourceDetail: describeDefaultSource({ part, pick, context }),
    note: joinNotes(notes),
  });
}

function describeDefaultSource(params: { readonly part: MetaSpell; readonly pick: TierPick; readonly context: EstimationContext }): string {
  const { part, pick, context } = params;
  const levelText = [
    pick.row.spawn ? `spawn ${pick.row.spawn}` : undefined,
    context.params.vocation,
    pick.row.partyMode ? PARTY_MODE_TEXT[pick.row.partyMode] : 'média da vocação',
  ]
    .filter((text): text is string => text !== undefined)
    .join(', ');
  const siblingText = describeRowRelation({ row: pick.row, part });

  return `${pick.row.source} — ${levelText}${siblingText}`;
}

/** How the picked row relates to the part: its own row, the spell total, or another stage's part. */
function describeRowRelation(params: { readonly row: CreaturesHitDefaultTableRow; readonly part: MetaSpell }): string {
  const { row, part } = params;
  if (row.isBundleTotal) {
    return ' (total da spell, dividido entre as partes)';
  }

  return row.spellId === part.id ? '' : ` (mesma parte "${targetGroupName(part)}" de outro stage)`;
}

type SpawnRow = CreaturesHitDefaultTableRow & { readonly spawn: string };

interface SpawnSpread {
  readonly range?: CreaturesHitRange;
  readonly excludedNote?: string;
}

/** min..max of the per-spawn means of one regime; spawns under 30 casts are only mentioned. */
function computeSpawnSpread(params: {
  readonly part: MetaSpell;
  readonly regime: PartyMode | undefined;
  readonly context: EstimationContext;
}): SpawnSpread {
  const { part, regime, context } = params;
  if (regime === undefined) {
    return {};
  }

  const spawnRows = context.rows
    .filter((row): row is SpawnRow => row.spawn !== undefined)
    .filter((row) => row.partyMode === regime && rowMatchesPart({ row, part, context }));
  const validRows = spawnRows.filter((row) => row.casts !== undefined && row.casts >= MIN_SPAWN_CASTS);
  const excludedRows = spawnRows.filter((row) => !validRows.includes(row));
  const meansBySpawn = groupBestBySpawn(validRows, part.id);
  const excludedNote = excludedRows.length > 0
    ? `Fora da faixa por terem menos de ${MIN_SPAWN_CASTS} casts (ou amostra desconhecida): ${excludedRows.map((row) => `${row.spawn} (${row.casts ?? '?'} casts)`).join(', ')}.`
    : undefined;
  if (meansBySpawn.length < 2) {
    return omitUndefined<SpawnSpread>({ excludedNote });
  }

  const range: CreaturesHitRange = {
    low: roundValue(Math.min(...meansBySpawn)),
    high: roundValue(Math.max(...meansBySpawn)),
    basis: `Variação entre as médias de ${meansBySpawn.length} spawns (${PARTY_MODE_TEXT[regime]}, ${MIN_SPAWN_CASTS}+ casts cada): o quanto a média da sua hunt pode variar.`,
  };
  return omitUndefined<SpawnSpread>({ range, excludedNote });
}

/** One mean per spawn (the best row when a spawn has several). */
function groupBestBySpawn(rows: readonly SpawnRow[], partId: number): readonly number[] {
  const bestBySpawn = new Map<string, SpawnRow>();
  for (const row of rows) {
    const key = normalizeName(row.spawn);
    const current = bestBySpawn.get(key);
    if (!current || compareRows(partId)(row, current) < 0) {
      bestBySpawn.set(key, row);
    }
  }

  return [...bestBySpawn.values()].map((row) => row.creaturesHit);
}

function partyModeQuestions(pick: TierPick): readonly CreaturesHitQuestion[] {
  if (pick.tier !== DefaultTier.VocationAnyParty) {
    return [];
  }

  return [{ code: CreaturesHitQuestionCode.PartyModeUnknown, text: 'Você caça solo ou em party? A média de alvos muda entre os dois.' }];
}

function fallbackEstimate(params: { readonly part: MetaSpell; readonly group: SpellGroup; readonly note: string }): CreaturesHitEstimate {
  return {
    ...describePart(params.part, params.group),
    creaturesHit: 1,
    source: CreaturesHitSource.FallbackOne,
    confidence: Confidence.Low,
    sourceDetail: FALLBACK_SOURCE_DETAIL,
    note: params.note,
  };
}

// ---------------------------------------------------------------------------------------------
// Questions and helpers
// ---------------------------------------------------------------------------------------------

function buildUnusedExplicitQuestions(params: {
  readonly groups: readonly SpellGroup[];
  readonly context: EstimationContext;
}): readonly CreaturesHitQuestion[] {
  const { groups, context } = params;
  const isUsed = (explicit: ExplicitCreaturesHit): boolean =>
    groups.some(
      (group) =>
        isExplicitTotalOf({ explicit, group, context }) ||
        group.parts.some((part) => isExplicitForPart({ explicit, part, context })),
    );

  return (context.params.explicitValues ?? [])
    .filter((explicit) => !isUsed(explicit))
    .map((explicit) => {
      const name = context.spellsById.get(explicit.spellId)?.name ?? `id ${explicit.spellId}`;
      return {
        code: CreaturesHitQuestionCode.ExplicitValueUnused,
        text: `O valor ${formatNumber(explicit.creaturesHit)} informado para ${name} não corresponde a nenhuma spell (ou stage) da lista; inclua essa spell para usá-lo.`,
        spellId: explicit.spellId,
      };
    });
}

function buildMeasureQuestion(estimates: readonly CreaturesHitEstimate[]): readonly CreaturesHitQuestion[] {
  const names = uniqueStrings(
    estimates.filter((estimate) => estimate.source === CreaturesHitSource.FallbackOne).map((estimate) => estimate.spellName),
  );
  if (names.length === 0) {
    return [];
  }

  return [
    {
      code: CreaturesHitQuestionCode.MeasureSuggested,
      text: `Não tenho média de alvos para: ${names.join(', ')}. Quantas criaturas cada cast costuma atingir na sua hunt? Se quiser medir, use o Classificador (prompt medir_alvos).`,
    },
  ];
}

function mergeResults(results: readonly GroupResult[]): GroupResult {
  return {
    estimates: results.flatMap((result) => result.estimates),
    questions: results.flatMap((result) => result.questions),
    usedDefaultRows: results.some((result) => result.usedDefaultRows),
    assumedBundleSplit: results.some((result) => result.assumedBundleSplit),
  };
}

function dedupeQuestions(questions: readonly CreaturesHitQuestion[]): readonly CreaturesHitQuestion[] {
  const seen = new Set<string>();
  return questions.filter((question) => {
    const key = `${question.code}:${question.spellId ?? ''}:${question.text}`;
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function targetGroupName(part: MetaSpell): string {
  return part.targetsLabel ?? part.name;
}

function describePart(part: MetaSpell, group: SpellGroup): Pick<CreaturesHitEstimate, 'spellId' | 'spellName' | 'part'> {
  const isBundlePart = group.parts.length > 1 && part.targetsLabel !== undefined;
  return isBundlePart ? { spellId: part.id, spellName: part.name, part: part.targetsLabel } : { spellId: part.id, spellName: part.name };
}

/** Drops keys whose value is `undefined`, so JSON outputs never carry empty optional fields. */
function omitUndefined<TValue extends object>(value: TValue): TValue {
  const copy = { ...value };
  for (const key of Object.keys(copy) as (keyof TValue)[]) {
    if (copy[key] === undefined) {
      delete copy[key];
    }
  }

  return copy;
}

function normalizeSpawn(spawn: string | undefined): string | null {
  const key = normalizeName(spawn ?? '');
  return key === '' ? null : key;
}

function minConfidence(left: Confidence, right: Confidence): Confidence {
  return CONFIDENCE_RANK[left] <= CONFIDENCE_RANK[right] ? left : right;
}

function joinNotes(notes: readonly (string | undefined)[]): string | undefined {
  const present = notes.filter((note): note is string => note !== undefined && note !== '');
  return present.length > 0 ? present.join(' ') : undefined;
}

function roundValue(value: number): number {
  return Math.round(value * ROUNDING_FACTOR) / ROUNDING_FACTOR;
}

function formatNumber(value: number): string {
  return String(roundValue(value)).replace('.', ',');
}

function uniqueNumbers(values: readonly number[]): readonly number[] {
  return [...new Set(values)];
}

/** Two stages of one bundle share the base part; it is reported once (first request wins). */
function uniqueBySpellId(estimates: readonly CreaturesHitEstimate[]): readonly CreaturesHitEstimate[] {
  return estimates.filter((estimate, index) => estimates.findIndex((other) => other.spellId === estimate.spellId) === index);
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}
