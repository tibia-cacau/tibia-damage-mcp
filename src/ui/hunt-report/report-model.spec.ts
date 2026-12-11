import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildHuntReport } from '../../domain/hunt-report.js';
import { buildComposition, buildHitsBars, componentColor, formatCompact, niceStep, OTHER_COLOR } from './report-model.js';

const FIXTURES_DIRECTORY = new URL('../../../test/fixtures/classificador/', import.meta.url);

function readReport(name: string): ReturnType<typeof buildHuntReport> {
  return buildHuntReport(readFileSync(new URL(name, FIXTURES_DIRECTORY), 'utf8'));
}

describe('report-model', () => {
  it('cycles the seven palette colors', () => {
    expect([0, 6, 7].map(componentColor)).toEqual(['var(--s1)', 'var(--s7)', 'var(--s1)']);
  });

  it('adds a slice for the damage outside the rotation', () => {
    const slices = buildComposition(readReport('knight-pt.tsv.txt'));

    expect(slices.map((slice) => slice.label)).toEqual([
      'Auto ataque',
      'Fierce Berserk',
      'Groundshaker',
      "Executioner's Throw",
      'Great Fireball',
      'Fora da rotação (reflect etc.)',
    ]);
    expect(slices.at(-1)).toMatchObject({ color: OTHER_COLOR, total: 16700 });
  });

  it('splits the hits bar by part, fading each next part', () => {
    const report = readReport('sorcerer-en.txt');

    const bars = buildHitsBars(report.components, String);

    const beam = bars.find((bar) => bar.label === 'Great Death Beam');
    expect(beam?.segments).toEqual([
      { label: 'central', value: 2.41, opacity: 1 },
      { label: 'lateral (×0.7)', value: 5.48, opacity: 0.65 },
    ]);
    expect(bars[0]?.segments).toEqual([{ label: 'hits méd', value: 1, opacity: 1 }]);
  });

  it.each([
    [0.3, 0.5],
    [3, 5],
    [1.9, 2],
    [2.2, 2.5],
    [700, 1000],
    [0, 1],
  ])('niceStep(%s) = %s', (raw, expected) => {
    expect(niceStep(raw)).toBe(expected);
  });

  it('formats large values compactly in pt-BR', () => {
    expect(formatCompact(922910)).toBe('923 mil');
    expect(formatCompact(7366780)).toBe('7,37 mi');
    expect(formatCompact(4437)).toBe('4.437');
  });
});
