/**
 * Report of one hunt measured by the Classificador (by Porfz), built from the results table the
 * player copied: rotation, creatures hit and damage per component.
 *
 * Only the table is read (never the raw logs), so there is no per-turn data: no histograms and no
 * turn-by-turn charts. The character name in the summary header is never kept.
 */

import {
  type ClassificadorTableParseResult,
  type MeasuredDamage,
  type MeasuredRow,
  MeasuredRowKind,
  type MeasuredTier,
  MeasuredTierKind,
  parseClassificadorTable,
} from '../parsers/classificador-table.parser.js';

/** One part of a multi-part spell (Executioner's Throw bonus, beam sides, second blast). */
export interface HuntReportPart {
  /** pt-BR label ("com bônus (×2.25)", "segunda explosão (Stage 2)"). */
  readonly label: string;
  readonly hitsMean: number;
  readonly perHitWithCrit: number | null;
  readonly effectivePerTurn: number | null;
  readonly totalDamage: number | null;
  /** % of the session damage. */
  readonly share: number | null;
}

/** One rotation component: a spell, rune, grenade or the auto-attack. */
export interface HuntReportComponent {
  readonly label: string;
  readonly kind: MeasuredRowKind;
  readonly turns: number;
  /** % of the session turns in which it hit something. */
  readonly uptime: number | null;
  readonly hitsMean: number;
  readonly gravSanAdjustedHits: number | null;
  readonly perHitNoCrit: number | null;
  readonly perHitWithCrit: number | null;
  /** How much crits add per hit on average, in % (with crit ÷ without − 1). */
  readonly critGain: number | null;
  readonly effectivePerTurn: number | null;
  readonly totalDamage: number | null;
  readonly share: number | null;
  readonly parts: readonly HuntReportPart[];
}

export interface HuntReport {
  /** Vocation from the summary header ("Knight · 14:02–14:31 · 208 turnos"), when pasted. */
  readonly vocation: string | null;
  /** Session start and end ("14:02", "14:31"), when pasted. */
  readonly window: { readonly start: string; readonly end: string } | null;
  readonly totalTurns: number | null;
  readonly excludedTurns: { readonly excluded: number; readonly total: number } | null;
  readonly totalDamage: number | null;
  readonly effectivePerTurn: number | null;
  /** Session damage outside the listed components (armor reflect and the like). */
  readonly otherDamage: number | null;
  readonly components: readonly HuntReportComponent[];
  /** False when the pasted table had only the hits columns. */
  readonly hasDamage: boolean;
  readonly hasGravSanAdjustedColumn: boolean;
}

const PERCENT = 100;
/** Rounding of computed percentages (shares, crit gain). */
const PERCENT_DECIMALS = 10;
/** Rounding errors of the table: below this, the "other damage" slice is not shown. */
const MIN_OTHER_DAMAGE_SHARE = 0.001;

/** "Knight · 14:02–14:31 · 208 turnos" (the line after the character name). */
const SUMMARY_LINE_PATTERN =
  /^\s*(?<vocation>Knight|Paladin|Sorcerer|Druid|Monk)\s*·\s*(?<start>\d{1,2}:\d{2})\s*[–—-]\s*(?<end>\d{1,2}:\d{2})/imu;

const PART_LABELS: Readonly<Record<MeasuredTierKind, string>> = {
  [MeasuredTierKind.Base]: 'sem bônus',
  [MeasuredTierKind.Bonus]: 'com bônus',
  [MeasuredTierKind.Central]: 'central',
  [MeasuredTierKind.Side]: 'lateral',
  [MeasuredTierKind.Primary]: 'primeira explosão',
  [MeasuredTierKind.Echo]: 'segunda explosão',
};

/**
 * Builds the report from the Classificador results table.
 *
 * @throws ClassificadorParseError when the text is a raw log or holds no table row.
 */
export function buildHuntReport(text: string): HuntReport {
  const table = parseClassificadorTable(text, { isDamageRead: true });
  const summary = SUMMARY_LINE_PATTERN.exec(text)?.groups;

  return buildReportFromTable({
    table,
    vocation: summary?.['vocation'] ?? null,
    window: summary ? { start: String(summary['start']), end: String(summary['end']) } : null,
  });
}

function buildReportFromTable(params: {
  readonly table: ClassificadorTableParseResult;
  readonly vocation: string | null;
  readonly window: HuntReport['window'];
}): HuntReport {
  const { table } = params;
  const sessionTotal = table.sessionDamage?.total ?? sumTotals(table.rows);
  const components = table.rows.map((row) => toComponent({ row, sessionTotal, totalTurns: table.totalTurns ?? null }));
  const listedTotal = sumTotals(table.rows);

  return {
    vocation: params.vocation,
    window: params.window,
    totalTurns: table.totalTurns ?? null,
    excludedTurns: table.excludedTurns ?? null,
    totalDamage: sessionTotal,
    effectivePerTurn: table.sessionDamage?.effectivePerTurn ?? null,
    otherDamage: computeOtherDamage({ sessionTotal, listedTotal }),
    components,
    hasDamage: table.rows.some((row) => row.damage !== undefined),
    hasGravSanAdjustedColumn: table.hasGravSanAdjustedColumn,
  };
}

function toComponent(params: { readonly row: MeasuredRow; readonly sessionTotal: number | null; readonly totalTurns: number | null }): HuntReportComponent {
  const { row, sessionTotal } = params;
  const damage: MeasuredDamage = row.damage ?? {};

  return {
    label: row.label,
    kind: row.kind,
    turns: row.turns,
    uptime: row.turnsPct ?? computeUptime({ turns: row.turns, totalTurns: params.totalTurns }),
    hitsMean: row.hitsMean,
    gravSanAdjustedHits: row.gravSanAdjustedHits ?? null,
    perHitNoCrit: damage.perHitNoCrit ?? null,
    perHitWithCrit: damage.perHitWithCrit ?? null,
    critGain: computeCritGain(damage),
    effectivePerTurn: damage.effectivePerTurn ?? null,
    totalDamage: damage.total ?? null,
    share: damage.totalShare ?? computeShare({ total: damage.total, sessionTotal }),
    parts: row.tiers.map((tier) => toPart({ tier, sessionTotal })),
  };
}

function toPart(params: { readonly tier: MeasuredTier; readonly sessionTotal: number | null }): HuntReportPart {
  const { tier } = params;
  const damage: MeasuredDamage = tier.damage ?? {};

  return {
    label: formatPartLabel(tier),
    hitsMean: tier.hitsMean,
    perHitWithCrit: damage.perHitWithCrit ?? null,
    effectivePerTurn: damage.effectivePerTurn ?? null,
    totalDamage: damage.total ?? null,
    share: damage.totalShare ?? computeShare({ total: damage.total, sessionTotal: params.sessionTotal }),
  };
}

/** "com bônus (×2.25)", "segunda explosão (Stage 2)". */
export function formatPartLabel(tier: Pick<MeasuredTier, 'kind' | 'multiplier' | 'stage'>): string {
  const details = [tier.multiplier === undefined ? null : `×${tier.multiplier}`, tier.stage === undefined ? null : `Stage ${tier.stage}`].filter(
    (detail) => detail !== null,
  );

  return details.length === 0 ? PART_LABELS[tier.kind] : `${PART_LABELS[tier.kind]} (${details.join(', ')})`;
}

function computeCritGain(damage: MeasuredDamage): number | null {
  const { perHitNoCrit, perHitWithCrit } = damage;
  if (perHitNoCrit === undefined || perHitWithCrit === undefined || perHitNoCrit <= 0) {
    return null;
  }

  return roundPercent((perHitWithCrit / perHitNoCrit - 1) * PERCENT);
}

function computeShare(params: { readonly total: number | undefined; readonly sessionTotal: number | null }): number | null {
  const { total, sessionTotal } = params;
  if (total === undefined || sessionTotal === null || sessionTotal <= 0) {
    return null;
  }

  return roundPercent((total / sessionTotal) * PERCENT);
}

function computeUptime(params: { readonly turns: number; readonly totalTurns: number | null }): number | null {
  const { turns, totalTurns } = params;

  return totalTurns === null || totalTurns <= 0 ? null : roundPercent((turns / totalTurns) * PERCENT);
}

function computeOtherDamage(params: { readonly sessionTotal: number | null; readonly listedTotal: number | null }): number | null {
  const { sessionTotal, listedTotal } = params;
  if (sessionTotal === null || listedTotal === null) {
    return null;
  }

  const other = sessionTotal - listedTotal;

  return other > sessionTotal * MIN_OTHER_DAMAGE_SHARE ? other : null;
}

/** Sum of the rows' totals, or null when no row has one. */
function sumTotals(rows: readonly MeasuredRow[]): number | null {
  const totals = rows.map((row) => row.damage?.total).filter((total) => total !== undefined);

  return totals.length === 0 ? null : totals.reduce((sum, total) => sum + total, 0);
}

function roundPercent(value: number): number {
  return Math.round(value * PERCENT_DECIMALS) / PERCENT_DECIMALS;
}
