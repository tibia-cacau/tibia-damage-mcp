/** Pure helpers of the hunt report View (no DOM), kept apart so they can be unit tested. */

import type { HuntReport, HuntReportComponent } from '../../domain/hunt-report.js';

/** Number of categorical colors in the palette (`--s1` … `--s7`). */
export const PALETTE_SIZE = 7;
/** Color of the damage outside the listed components. */
export const OTHER_COLOR = 'var(--other)';
/** Below this share (%) a composition slice gets no label inside the bar. */
export const MIN_LABELED_SHARE = 7;

/** One stacked segment of a horizontal bar. */
export interface BarSegment {
  readonly label: string;
  readonly value: number;
  /** 1 = full color; parts of a spell use lighter steps. */
  readonly opacity: number;
}

/** One row of a horizontal bar chart. */
export interface BarRow {
  readonly label: string;
  readonly color: string;
  readonly segments: readonly BarSegment[];
  /** Value printed after the bar. */
  readonly valueLabel: string;
}

/** One slice of the composition bar. */
export interface CompositionSlice {
  readonly label: string;
  readonly share: number;
  readonly total: number | null;
  readonly color: string;
}

const PART_OPACITY_STEP = 0.35;
const MIN_PART_OPACITY = 0.3;
const NICE_FACTORS = [1, 2, 2.5, 5, 10] as const;

/** Color of each component, by its position in the table (the table is sorted by damage). */
export function componentColor(index: number): string {
  return `var(--s${(index % PALETTE_SIZE) + 1})`;
}

/** Slices of the composition bar: each component with a share, plus the damage outside them. */
export function buildComposition(report: HuntReport): CompositionSlice[] {
  const slices: CompositionSlice[] = report.components.flatMap((component, index) =>
    component.share === null || component.share <= 0
      ? []
      : [{ label: component.label, share: component.share, total: component.totalDamage, color: componentColor(index) }],
  );
  const { otherDamage, totalDamage } = report;
  if (otherDamage !== null && totalDamage !== null && totalDamage > 0) {
    slices.push({ label: 'Fora da rotação (reflect etc.)', share: (otherDamage / totalDamage) * 100, total: otherDamage, color: OTHER_COLOR });
  }

  return slices;
}

/**
 * Bars of creatures hit per cast: one segment per part when the spell has parts that add up to
 * its "hits méd" (Executioner's Throw, beams, Death Echo), else one segment.
 */
export function buildHitsBars(components: readonly HuntReportComponent[], format: (value: number) => string): BarRow[] {
  return components.map((component, index) => ({
    label: component.label,
    color: componentColor(index),
    segments:
      component.parts.length === 0
        ? [{ label: 'hits méd', value: component.hitsMean, opacity: 1 }]
        : component.parts.map((part, partIndex) => ({
            label: part.label,
            value: part.hitsMean,
            opacity: Math.max(MIN_PART_OPACITY, 1 - partIndex * PART_OPACITY_STEP),
          })),
    valueLabel: format(component.hitsMean),
  }));
}

/** Rounds `raw` up to 1, 2, 2.5, 5 or 10 × a power of ten (axis steps). */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) {
    return 1;
  }

  const power = 10 ** Math.floor(Math.log10(raw));
  const factor = NICE_FACTORS.find((candidate) => raw / power <= candidate) ?? 10;

  return factor * power;
}

/** "1,23 mi", "45 mil" or the plain number. */
export function formatCompact(value: number): string {
  const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  const twoDecimals = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (value >= 1e6) {
    return `${twoDecimals.format(value / 1e6)} mi`;
  }

  return value >= 1e4 ? `${integer.format(Math.round(value / 1000))} mil` : integer.format(Math.round(value));
}
