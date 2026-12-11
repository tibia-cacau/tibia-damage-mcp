/**
 * Reads the results table that the Classificador (by Porfz) renders, as copied by a player.
 *
 * Only the output FORMAT was learned from the Classificador UI (column headers, `N (x.x%)`
 * turns, `└` sub-lines, tier labels). No code or data of the Classificador is used here.
 *
 * Privacy (PLANO §12.7): anything that is not a row of the rotation table (summary header
 * with the character name, notes, other tables) is counted and dropped, never returned.
 */

import { normalizeName } from '../domain/name-resolver.js';

/** What a rotation row measures. */
export enum MeasuredRowKind {
  AutoAttack = 'auto-attack',
  Spell = 'spell',
  Rune = 'rune',
  Grenade = 'grenade',
}

/** Which part of a multi-part spell a sub-line (`└ …`) measures. */
export enum MeasuredTierKind {
  /** Executioner's Throw / bursts: targets without the bonus. */
  Base = 'base',
  /** Executioner's Throw (red HP) / bursts (green HP): targets with the bonus. */
  Bonus = 'bonus',
  /** Beams: central line. */
  Central = 'central',
  /** Beams: side lines (Beam Mastery). */
  Side = 'side',
  /** Death Echo / Spiritual Outburst: first blast. */
  Primary = 'primary',
  /** Death Echo / Spiritual Outburst: delayed second blast. */
  Echo = 'echo',
}

export enum TableLanguage {
  Portuguese = 'pt',
  English = 'en',
  Unknown = 'unknown',
}

/** Wheel stage of a bundle part (1–3). */
export type BundleStage = 1 | 2 | 3;

/** One sub-line of a row: average creatures hit by one part, per cast of the parent spell. */
export interface MeasuredTier {
  readonly kind: MeasuredTierKind;
  /** Canonical English label of the part (never the pasted text). */
  readonly label: string;
  readonly hitsMean: number;
  /** `×A` of the bonus part or `×F` side fraction of a beam, when shown. */
  readonly multiplier?: number;
  /** `Stage N` of a delayed blast, when shown. */
  readonly stage?: BundleStage;
  /** Damage columns, only when parsed with `isDamageRead` and the table has them. */
  readonly damage?: MeasuredDamage;
}

/** One measured row: a spell, rune, grenade or the auto-attack. */
export interface MeasuredRow {
  readonly label: string;
  readonly incantation?: string;
  readonly kind: MeasuredRowKind;
  /** Turns (casts) in which the component hit at least one creature. */
  readonly turns: number;
  /** Uptime percentage shown next to the turns, when present. */
  readonly turnsPct?: number;
  /** Average creatures hit per cast that hit something ("hits méd" / "avg hits"). */
  readonly hitsMean: number;
  readonly tiers: readonly MeasuredTier[];
  /** Damage columns, only when parsed with `isDamageRead` and the table has them. */
  readonly damage?: MeasuredDamage;
  /** "Hits médios ajustados (grav san)" cell, only with `isDamageRead`. Never a creatures-hit value. */
  readonly gravSanAdjustedHits?: number;
}

/** Damage columns of a row or sub-line ("—" cells are left out). */
export interface MeasuredDamage {
  /** "Dano médio sem crítico / hit" (sub-lines show "—"). */
  readonly perHitNoCrit?: number;
  /** "Dano médio com crítico / hit". */
  readonly perHitWithCrit?: number;
  /** "Dano médio efetivo / turno": the component's damage spread over every session turn. */
  readonly effectivePerTurn?: number;
  /** "dano total". */
  readonly total?: number;
  /** "%" next to the total: share of the session's damage. */
  readonly totalShare?: number;
}

/** The "Total da sessão" row, only with `isDamageRead`. */
export interface SessionDamage {
  readonly effectivePerTurn: number;
  readonly total: number;
}

export interface ClassificadorParseOptions {
  /** Also read the damage columns (`damage`, `gravSanAdjustedHits`, `sessionDamage`). */
  readonly isDamageRead?: boolean;
}

export interface ExcludedTurns {
  readonly excluded: number;
  readonly total: number;
}

export interface ClassificadorTableParseResult {
  readonly rows: readonly MeasuredRow[];
  /** Non-empty lines that were not part of the table (their content is never returned). */
  readonly ignoredLineCount: number;
  readonly hasHeader: boolean;
  /** True when the "adjusted avg hits (grav san)" column was present (never used as creatures hit). */
  readonly hasGravSanAdjustedColumn: boolean;
  readonly language: TableLanguage;
  /** Turns of the whole session, from the "Total" row. */
  readonly totalTurns?: number;
  /** "{u}/{n} turnos excluídos…" note below the table. */
  readonly excludedTurns?: ExcludedTurns;
  /** Damage of the "Total" row, only with `isDamageRead`. */
  readonly sessionDamage?: SessionDamage;
}

export enum ClassificadorParseErrorKind {
  RawLog = 'raw-log',
  NoRows = 'no-rows',
}

/** Error with a pt-BR message the assistant can relay to the player as is. */
export class ClassificadorParseError extends Error {
  public readonly kind: ClassificadorParseErrorKind;

  public constructor(params: { readonly kind: ClassificadorParseErrorKind; readonly message: string }) {
    super(params.message);
    this.name = 'ClassificadorParseError';
    this.kind = params.kind;
  }
}

/** pt-BR message returned when a raw Server Log is pasted instead of the table. */
export const RAW_LOG_MESSAGE = 'Não cole o log bruto; use o Classificador e cole a tabela de resultados.';

const NO_ROWS_MESSAGE =
  'Não encontrei a tabela de resultados do Classificador no texto. Copie a tabela da rotação (cabeçalho "componente / turnos (uptime) / hits méd" ou "component / turns (uptime) / avg hits") e cole de novo, ou envie as linhas com source "rows".';

/** More damage lines than this means the player pasted the raw log (PLANO §12.6). */
const MAX_RAW_LOG_MATCHES = 20;
const RAW_LOG_PATTERN = /loses \d+ hitpoints/g;

const LINE_BREAK_PATTERN = /\r?\n/;
const TAB = '\t';
const SUB_LINE_MARKER = '└';
const LETTER_PATTERN = /\p{L}/u;
const WHITESPACE_RUN_PATTERN = /\s+/g;

/** `Label  16 (7.7%)  3.13 …` (tabs or spaces); the percentage is optional unless headerless. */
const ROW_PATTERN =
  /^(?<label>[^\t]*?\S)\s+(?<turns>\d+)\s*(?:\(\s*(?<pct>\d+(?:\.\d+)?)\s*%\s*\))?\s+(?<hits>\d+(?:\.\d+)?)(?=\s|$)/u;
/**
 * Pieces of a sub-line `└ com bônus (×2.25)  2.50 …`, matched one after the other with sticky
 * patterns: a single combined regex had overlapping quantifiers and backtracked in cubic time.
 */
const SUB_ROW_TIER_PATTERN = /[^\t\d()]*/y;
const SUB_ROW_PAREN_PATTERN = /\s*\((?<paren>[^)]*)\)/y;
const SUB_ROW_HITS_PATTERN = /\s+(?<hits>\d+(?:\.\d+)?)(?=\s|$)/y;
/** Real table lines stay under 200 characters; longer ones are ignored before any regex runs. */
export const MAX_TABLE_LINE_LENGTH = 1_000;
const TURNS_CELL_PATTERN = /^(?<turns>\d+)\s*(?:\(\s*(?<pct>\d+(?:\.\d+)?)\s*%\s*\))?$/u;
const NUMBER_CELL_PATTERN = /^\d+(?:\.\d+)?$/;
/** `(12.1%)` after the total damage cell. */
const DAMAGE_SHARE_PATTERN = /\(\s*(?<share>\d+(?:\.\d+)?)\s*%\s*\)\s*$/u;
/** noCrit, withCrit, effective/turn and total. */
const DAMAGE_COLUMN_COUNT = 4;
const EMPTY_CELLS: ReadonlySet<string> = new Set(['—', '–', '-']);
const MULTIPLIER_PATTERN = /[×xX*]\s*(?<value>\d+(?:[.,]\d+)?)/u;
const STAGE_PATTERN = /(?:stage|est[aá]gio)\s*(?<stage>[123])/iu;
const PARENTHETICAL_PATTERN = /\([^)]*\)/g;
const STAGE_WORDS_PATTERN = /(?:stage|est[aá]gio)\s*[123]/giu;
/** "12/208 turnos excluídos…" after normalization ("12 208 turnos excluidos …"). */
const EXCLUDED_TURNS_PATTERN = /^(?<excluded>\d+) (?<total>\d+) (?:turnos excluidos|turns excluded)/;
const TOTAL_TURNS_PATTERN = /\((?<turns>\d+)\s+(?:turnos|turns)/iu;

const TOTAL_ROW_PREFIXES = ['total da sessao', 'session total'];
const REFLECT_ROW_PREFIXES = ['reflect da armadura', 'armor reflect'];
const SECTION_HEADING_PREFIXES = ['rotacao ', 'rotation '];

const AUTO_ATTACK_LABELS: ReadonlySet<string> = new Set(['auto ataque', 'auto attack', 'auto-attack', 'aa']);
const GRENADE_LABELS: ReadonlySet<string> = new Set(['divine grenade']);
/** Rune names as the Classificador labels them (without the "Rune" suffix). */
const RUNE_LABELS: ReadonlySet<string> = new Set([
  'great fireball',
  'fireball',
  'avalanche',
  'thunderstorm',
  'stone shower',
  'sudden death',
  'icicle',
  'holy missile',
  'explosion',
]);

/** Accepted spellings of each part: Classificador PT/EN labels and TibiaTools `targetsLabel`s. */
const TIER_SYNONYMS: Readonly<Record<MeasuredTierKind, readonly string[]>> = {
  [MeasuredTierKind.Base]: ['sem bonus', 'no bonus', 'base'],
  [MeasuredTierKind.Bonus]: ['com bonus', 'with bonus', 'bonus', 'red hp', 'green hp', 'hp vermelho', 'hp verde'],
  [MeasuredTierKind.Central]: ['central', 'centro', 'center'],
  [MeasuredTierKind.Side]: ['lateral', 'laterais', 'side', 'sides'],
  [MeasuredTierKind.Primary]: ['primeira explosao', 'initial blast', 'primary', 'primaria'],
  [MeasuredTierKind.Echo]: ['segunda explosao', 'delayed echo', 'echo', 'eco', 'repeat'],
};

const TIER_CANONICAL_LABELS: Readonly<Record<MeasuredTierKind, string>> = {
  [MeasuredTierKind.Base]: 'no bonus',
  [MeasuredTierKind.Bonus]: 'with bonus',
  [MeasuredTierKind.Central]: 'central',
  [MeasuredTierKind.Side]: 'side',
  [MeasuredTierKind.Primary]: 'initial blast',
  [MeasuredTierKind.Echo]: 'delayed echo',
};

interface ColumnMap {
  readonly label: number;
  readonly turns: number;
  readonly hits: number;
}

interface HeaderInfo {
  readonly columns: ColumnMap;
  readonly language: TableLanguage;
  readonly hasGravSanAdjustedColumn: boolean;
  /** The rotation table (not the grav san table, which repeats the same first columns). */
  readonly isRotation: boolean;
}

/** Result of reading a tier label: its part and the numbers inside it. */
export interface ClassifiedTierLabel {
  readonly kind: MeasuredTierKind;
  readonly label: string;
  readonly multiplier?: number;
  readonly stage?: BundleStage;
}

const STAGES_BY_TEXT: Readonly<Record<string, BundleStage>> = { '1': 1, '2': 2, '3': 3 };

const CANONICAL_COLUMNS: ColumnMap = { label: 0, turns: 1, hits: 2 };

enum ParseState {
  BeforeTable = 'before-table',
  InTable = 'in-table',
  SkippingOtherTable = 'skipping-other-table',
  Done = 'done',
}

/** Throws a `ClassificadorParseError` when the text looks like a raw Server Log. */
export function assertNotRawLog(text: string): void {
  const matches = text.match(RAW_LOG_PATTERN)?.length ?? 0;
  if (matches > MAX_RAW_LOG_MATCHES) {
    throw new ClassificadorParseError({ kind: ClassificadorParseErrorKind.RawLog, message: RAW_LOG_MESSAGE });
  }
}

/**
 * Reads a tier label in PT, EN or TibiaTools wording ("com bônus (×2.25)", "side (×0.70)",
 * "segunda explosão (Stage 2)", "Red HP"). Returns null for anything else.
 */
export function classifyTierLabel(label: string): ClassifiedTierLabel | null {
  const words = normalizeName(label.replace(PARENTHETICAL_PATTERN, ' ').replace(STAGE_WORDS_PATTERN, ' '));
  const kind = Object.values(MeasuredTierKind).find((candidate) => TIER_SYNONYMS[candidate].includes(words));
  if (!kind) {
    return null;
  }

  const multiplierText = MULTIPLIER_PATTERN.exec(label)?.groups?.['value'];
  const stage = toStage(STAGE_PATTERN.exec(label)?.groups?.['stage']);

  return {
    kind,
    label: TIER_CANONICAL_LABELS[kind],
    ...(multiplierText === undefined ? {} : { multiplier: Number(multiplierText.replace(',', '.')) }),
    ...(stage === undefined ? {} : { stage }),
  };
}

/** Guesses the kind of a row from its label (auto-attack, grenade, rune or spell). */
export function inferRowKind(label: string): MeasuredRowKind {
  const name = normalizeName(label).replace(/ rune$/, '');
  if (AUTO_ATTACK_LABELS.has(name)) {
    return MeasuredRowKind.AutoAttack;
  }

  if (GRENADE_LABELS.has(name)) {
    return MeasuredRowKind.Grenade;
  }

  return RUNE_LABELS.has(name) ? MeasuredRowKind.Rune : MeasuredRowKind.Spell;
}

interface MutableRow {
  readonly row: Omit<MeasuredRow, 'tiers'>;
  readonly tiers: MeasuredTier[];
}

interface ParseContext {
  state: ParseState;
  header: HeaderInfo | null;
  ignoredLineCount: number;
  totalTurns?: number;
  excludedTurns?: ExcludedTurns;
  sessionDamage?: SessionDamage;
  readonly isDamageRead: boolean;
  readonly rows: MutableRow[];
}

/**
 * Parses the Classificador results table pasted by a player (PT or EN; tab- or
 * space-separated). Columns are located by header name; without a header, only rows whose
 * turns look like `N (x.x%)` are accepted.
 *
 * @throws ClassificadorParseError when the text is a raw log or holds no table row.
 */
export function parseClassificadorTable(text: string, options: ClassificadorParseOptions = {}): ClassificadorTableParseResult {
  assertNotRawLog(text);

  const lines = text.split(LINE_BREAK_PATTERN);
  const isHeaderPresent = lines.some((line) => line.length <= MAX_TABLE_LINE_LENGTH && detectHeader(line)?.isRotation === true);
  const context: ParseContext = {
    state: ParseState.BeforeTable,
    header: null,
    ignoredLineCount: 0,
    isDamageRead: options.isDamageRead === true,
    rows: [],
  };

  for (const line of lines) {
    readLine({ line, context, isHeaderPresent });
  }

  if (context.rows.length === 0) {
    throw new ClassificadorParseError({ kind: ClassificadorParseErrorKind.NoRows, message: NO_ROWS_MESSAGE });
  }

  return {
    rows: context.rows.map((entry) => ({ ...entry.row, tiers: entry.tiers })),
    ignoredLineCount: context.ignoredLineCount,
    hasHeader: context.header !== null,
    hasGravSanAdjustedColumn: context.header?.hasGravSanAdjustedColumn ?? false,
    language: context.header?.language ?? TableLanguage.Unknown,
    ...(context.totalTurns === undefined ? {} : { totalTurns: context.totalTurns }),
    ...(context.excludedTurns === undefined ? {} : { excludedTurns: context.excludedTurns }),
    ...(context.sessionDamage === undefined ? {} : { sessionDamage: context.sessionDamage }),
  };
}

function readLine(params: { readonly line: string; readonly context: ParseContext; readonly isHeaderPresent: boolean }): void {
  const { line, context } = params;
  if (line.length > MAX_TABLE_LINE_LENGTH) {
    context.ignoredLineCount += 1;
    return;
  }

  const normalized = normalizeName(line);
  if (normalized === '') {
    return;
  }

  const excluded = EXCLUDED_TURNS_PATTERN.exec(normalized)?.groups;
  if (excluded) {
    context.excludedTurns = { excluded: Number(excluded['excluded']), total: Number(excluded['total']) };
    return;
  }

  const header = detectHeader(line);
  if (header) {
    readHeader({ header, context });
    return;
  }

  if (context.state === ParseState.InTable) {
    readTableLine({ line, normalized, context });
    return;
  }

  const canStartWithoutHeader = context.state === ParseState.BeforeTable && !params.isHeaderPresent;
  const row = canStartWithoutHeader
    ? parseMainRow({ line, columns: CANONICAL_COLUMNS, isPercentRequired: true, isDamageRead: context.isDamageRead })
    : null;
  if (!row) {
    context.ignoredLineCount += 1;
    return;
  }

  context.state = ParseState.InTable;
  context.rows.push({ row, tiers: [] });
}

function readHeader(params: { readonly header: HeaderInfo; readonly context: ParseContext }): void {
  const { header, context } = params;
  if (context.state === ParseState.InTable || context.state === ParseState.Done) {
    context.state = ParseState.Done;
    context.ignoredLineCount += 1;
    return;
  }

  if (!header.isRotation) {
    context.state = ParseState.SkippingOtherTable;
    context.ignoredLineCount += 1;
    return;
  }

  context.state = ParseState.InTable;
  context.header = header;
}

function readTableLine(params: { readonly line: string; readonly normalized: string; readonly context: ParseContext }): void {
  const { line, normalized, context } = params;
  if (startsWithAny(normalized, TOTAL_ROW_PREFIXES)) {
    const turns = TOTAL_TURNS_PATTERN.exec(line)?.groups?.['turns'];
    context.totalTurns = turns === undefined ? undefined : Number(turns);
    context.sessionDamage = context.isDamageRead ? parseSessionDamage(line) : undefined;
    context.state = ParseState.Done;
    return;
  }

  if (startsWithAny(normalized, REFLECT_ROW_PREFIXES)) {
    return;
  }

  if (line.trimStart().startsWith(SUB_LINE_MARKER)) {
    readSubRow({ line, context });
    return;
  }

  const row = parseMainRow({
    line,
    columns: context.header?.columns ?? CANONICAL_COLUMNS,
    isPercentRequired: false,
    isDamageRead: context.isDamageRead,
  });
  if (row) {
    context.rows.push({ row, tiers: [] });
    return;
  }

  if (startsWithAny(normalized, SECTION_HEADING_PREFIXES)) {
    context.state = ParseState.Done;
  }

  context.ignoredLineCount += 1;
}

function readSubRow(params: { readonly line: string; readonly context: ParseContext }): void {
  const parent = params.context.rows.at(-1);
  const tier = parseSubRow({ line: params.line, isDamageRead: params.context.isDamageRead });
  if (!parent || !tier) {
    params.context.ignoredLineCount += 1;
    return;
  }

  parent.tiers.push(tier);
}

function detectHeader(line: string): HeaderInfo | null {
  const normalized = normalizeName(line);
  const hasComponent = /\bcomponente?\b/.test(normalized);
  const hasTurns = /\b(?:turnos|turns)\b/.test(normalized);
  const hasHits = normalized.includes('hits med') || normalized.includes('avg hits');
  if (!hasComponent || !hasTurns || !hasHits) {
    return null;
  }

  const isPortuguese = /\bcomponente\b/.test(normalized);

  return {
    columns: detectColumns(line),
    language: isPortuguese ? TableLanguage.Portuguese : TableLanguage.English,
    hasGravSanAdjustedColumn: normalized.includes('grav san'),
    isRotation: normalized.includes('uptime') || normalized.includes('dano total') || normalized.includes('total dmg'),
  };
}

function detectColumns(line: string): ColumnMap {
  if (!line.includes(TAB)) {
    return CANONICAL_COLUMNS;
  }

  const cells = line.split(TAB).map((cell) => normalizeName(cell));
  const label = cells.findIndex((cell) => cell === 'componente' || cell === 'component');
  const turns = cells.findIndex((cell) => cell.startsWith('turnos') || cell.startsWith('turns'));
  const hits = cells.findIndex((cell) => cell === 'hits med' || cell === 'avg hits');
  const isComplete = label >= 0 && turns >= 0 && hits >= 0;

  return isComplete ? { label, turns, hits } : CANONICAL_COLUMNS;
}

function parseMainRow(params: {
  readonly line: string;
  readonly columns: ColumnMap;
  readonly isPercentRequired: boolean;
  readonly isDamageRead: boolean;
}): Omit<MeasuredRow, 'tiers'> | null {
  const fromCells = params.line.includes(TAB) ? parseMainRowCells(params) : null;
  const parsed = fromCells ?? parseMainRowText(params.line);
  if (!parsed || !LETTER_PATTERN.test(parsed.label) || parsed.label.startsWith(SUB_LINE_MARKER)) {
    return null;
  }

  if (params.isPercentRequired && parsed.turnsPct === undefined) {
    return null;
  }

  const { tail, ...cells } = parsed;
  const damageCells = params.isDamageRead ? parseDamageCells(tail) : null;
  const gravSanAdjustedHits = damageCells?.leading[0];

  return {
    ...cells,
    kind: inferRowKind(parsed.label),
    ...(damageCells === null ? {} : { damage: damageCells.damage }),
    ...(gravSanAdjustedHits === undefined ? {} : { gravSanAdjustedHits }),
  };
}

interface ParsedMainRow {
  readonly label: string;
  readonly turns: number;
  readonly turnsPct?: number;
  readonly hitsMean: number;
  /** Text after the hits cell (the damage columns, when the table has them). */
  readonly tail: string;
}

function parseMainRowCells(params: { readonly line: string; readonly columns: ColumnMap }): ParsedMainRow | null {
  const cells = params.line.split(TAB).map((cell) => cell.trim());
  const label = cells[params.columns.label] ?? '';
  const turns = TURNS_CELL_PATTERN.exec(cells[params.columns.turns] ?? '')?.groups;
  const hits = cells[params.columns.hits] ?? '';
  if (!turns || !NUMBER_CELL_PATTERN.test(hits)) {
    return null;
  }

  const tail = cells.slice(params.columns.hits + 1).join(' ');

  return buildParsedRow({ label, turns: turns['turns'], pct: turns['pct'], hits, tail });
}

function parseMainRowText(line: string): ParsedMainRow | null {
  const trimmed = line.trim();
  const match = ROW_PATTERN.exec(trimmed);
  const groups = match?.groups;
  if (!match || !groups) {
    return null;
  }

  // `label`, `turns` and `hits` are mandatory groups of ROW_PATTERN, so they are always strings here.
  return buildParsedRow({
    label: String(groups['label']),
    turns: groups['turns'],
    pct: groups['pct'],
    hits: groups['hits'],
    tail: trimmed.slice(match.index + match[0].length),
  });
}

function buildParsedRow(params: {
  readonly label: string;
  readonly turns: string | undefined;
  readonly pct: string | undefined;
  readonly hits: string | undefined;
  readonly tail: string;
}): ParsedMainRow {
  return {
    label: params.label.replace(WHITESPACE_RUN_PATTERN, ' ').trim(),
    turns: Number(params.turns),
    ...(params.pct === undefined ? {} : { turnsPct: Number(params.pct) }),
    hitsMean: Number(params.hits),
    tail: params.tail,
  };
}

function parseSubRow(params: { readonly line: string; readonly isDamageRead: boolean }): MeasuredTier | null {
  const content = params.line.trim();
  const tierStart = SUB_LINE_MARKER.length;
  SUB_ROW_TIER_PATTERN.lastIndex = tierStart;
  const tierRegion = SUB_ROW_TIER_PATTERN.exec(content)?.[0] ?? '';
  // Whitespace after the tier belongs to the separator before the paren or the number.
  const afterTier = tierStart + tierRegion.trimEnd().length;

  SUB_ROW_PAREN_PATTERN.lastIndex = afterTier;
  const paren = SUB_ROW_PAREN_PATTERN.exec(content);
  SUB_ROW_HITS_PATTERN.lastIndex = paren ? SUB_ROW_PAREN_PATTERN.lastIndex : afterTier;
  const hits = SUB_ROW_HITS_PATTERN.exec(content)?.groups?.['hits'];
  if (hits === undefined) {
    return null;
  }

  // An empty "()" is ignored by classifyTierLabel.
  const classified = classifyTierLabel(`${tierRegion.trim()} (${paren?.groups?.['paren'] ?? ''})`);
  if (!classified) {
    return null;
  }

  const damageCells = params.isDamageRead ? parseDamageCells(content.slice(SUB_ROW_HITS_PATTERN.lastIndex)) : null;

  return { ...classified, hitsMean: Number(hits), ...(damageCells === null ? {} : { damage: damageCells.damage }) };
}

interface DamageCells {
  readonly damage: MeasuredDamage;
  /** Numbers before the four damage columns (the grav san adjusted hits, when present). */
  readonly leading: readonly number[];
}

/**
 * Reads the cells after "hits méd": `[adjusted hits] noCrit withCrit effective/turn total (x%)`,
 * from the right, so the optional grav san column does not shift them. "—" cells are skipped.
 * Returns null when the four damage columns are not all there.
 */
function parseDamageCells(tail: string): DamageCells | null {
  const share = DAMAGE_SHARE_PATTERN.exec(tail);
  const body = share ? tail.slice(0, share.index) : tail;
  const cells = body.split(WHITESPACE_RUN_PATTERN).filter((cell) => cell !== '');
  if (cells.length < DAMAGE_COLUMN_COUNT || cells.some((cell) => !EMPTY_CELLS.has(cell) && !NUMBER_CELL_PATTERN.test(cell))) {
    return null;
  }

  const values = cells.map((cell) => (EMPTY_CELLS.has(cell) ? undefined : Number(cell)));
  const [perHitNoCrit, perHitWithCrit, effectivePerTurn, total] = values.slice(-DAMAGE_COLUMN_COUNT);
  const totalShare = share?.groups?.['share'];
  const damage: MeasuredDamage = {
    ...(perHitNoCrit === undefined ? {} : { perHitNoCrit }),
    ...(perHitWithCrit === undefined ? {} : { perHitWithCrit }),
    ...(effectivePerTurn === undefined ? {} : { effectivePerTurn }),
    ...(total === undefined ? {} : { total }),
    ...(totalShare === undefined ? {} : { totalShare: Number(totalShare) }),
  };

  return { damage, leading: values.slice(0, -DAMAGE_COLUMN_COUNT).filter((value) => value !== undefined) };
}

/** "Total da sessão (208 turnos)  4437.1  922910": the last two numbers. */
function parseSessionDamage(line: string): SessionDamage | undefined {
  const numbers = line
    .replace(PARENTHETICAL_PATTERN, ' ')
    .split(WHITESPACE_RUN_PATTERN)
    .filter((cell) => NUMBER_CELL_PATTERN.test(cell))
    .map(Number);
  const [effectivePerTurn, total] = numbers.slice(-2);

  return numbers.length < 2 || effectivePerTurn === undefined || total === undefined ? undefined : { effectivePerTurn, total };
}

function toStage(value: string | undefined): BundleStage | undefined {
  return value === undefined ? undefined : STAGES_BY_TEXT[value];
}

function startsWithAny(text: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => text.startsWith(prefix));
}
