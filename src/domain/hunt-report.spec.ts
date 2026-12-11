import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MeasuredRowKind, MeasuredTierKind } from '../parsers/classificador-table.parser.js';
import { buildHuntReport, formatPartLabel } from './hunt-report.js';

const FIXTURES_DIRECTORY = new URL('../../test/fixtures/classificador/', import.meta.url);

function readFixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES_DIRECTORY), 'utf8');
}

describe('hunt-report', () => {
  describe('buildHuntReport', () => {
    it('reads the session summary, totals and damage columns of a PT table', () => {
      const report = buildHuntReport(readFixture('knight-pt.tsv.txt'));

      expect(report).toMatchObject({
        vocation: 'Knight',
        window: { start: '14:02', end: '14:31' },
        totalTurns: 208,
        excludedTurns: { excluded: 12, total: 208 },
        totalDamage: 922910,
        effectivePerTurn: 4437.1,
        hasDamage: true,
        hasGravSanAdjustedColumn: false,
      });
      expect(report.components[0]).toMatchObject({
        label: 'Auto ataque',
        kind: MeasuredRowKind.AutoAttack,
        turns: 150,
        uptime: 72.1,
        perHitNoCrit: 820,
        perHitWithCrit: 905,
        critGain: 10.4,
        effectivePerTurn: 652.6,
        totalDamage: 135750,
        share: 31,
      });
    });

    it('never keeps the character name', () => {
      const report = buildHuntReport(readFixture('knight-pt.tsv.txt'));

      expect(JSON.stringify(report)).not.toContain('Zyxwar');
    });

    it('turns sub-lines into pt-BR parts with their damage', () => {
      const report = buildHuntReport(readFixture('knight-pt.tsv.txt'));
      const throwComponent = report.components.find((component) => component.label === "Executioner's Throw");

      expect(throwComponent?.parts).toEqual([
        { label: 'sem bônus', hitsMean: 0.63, perHitWithCrit: 1250, effectivePerTurn: 60.1, totalDamage: 12500, share: 2.9 },
        { label: 'com bônus (×2.25)', hitsMean: 2.5, perHitWithCrit: 2700, effectivePerTurn: 255.1, totalDamage: 53060, share: 12.1 },
      ]);
    });

    it('reports the session damage outside the listed components (armor reflect)', () => {
      const report = buildHuntReport(readFixture('knight-pt.tsv.txt'));

      expect(report.otherDamage).toBe(922910 - (135750 + 420480 + 221180 + 65560 + 63240));
    });

    it('keeps the grav san adjusted hits apart from the hits', () => {
      const report = buildHuntReport(readFixture('paladin-pt-gravsan.tsv.txt'));

      expect(report.hasGravSanAdjustedColumn).toBe(true);
      expect(report.components[0]).toMatchObject({ hitsMean: 5.2, gravSanAdjustedHits: 5.8, perHitNoCrit: 400 });
    });

    it('computes shares and leaves totals empty for a headerless table without a total row', () => {
      const report = buildHuntReport(readFixture('monk-headerless-en.txt'));

      expect(report).toMatchObject({ vocation: null, window: null, totalTurns: null, effectivePerTurn: null, otherDamage: null });
      expect(report.totalDamage).toBe(470400 + 188160 + 52500);
      expect(report.components.map((component) => component.share)).toEqual([40, 16, 4.5]);
    });

    it('works with a table that has only the hits columns', () => {
      const report = buildHuntReport('Fierce Berserk 67 (32.2%) 5.60\nGroundshaker 58 (27.9%) 4.10');

      expect(report.hasDamage).toBe(false);
      expect(report.totalDamage).toBeNull();
      expect(report.components[0]).toMatchObject({ hitsMean: 5.6, uptime: 32.2, perHitNoCrit: null, critGain: null, share: null });
    });
  });

  describe('formatPartLabel', () => {
    it('adds the multiplier and the stage when shown', () => {
      expect(formatPartLabel({ kind: MeasuredTierKind.Echo, stage: 2 })).toBe('segunda explosão (Stage 2)');
      expect(formatPartLabel({ kind: MeasuredTierKind.Side, multiplier: 0.7 })).toBe('lateral (×0.7)');
      expect(formatPartLabel({ kind: MeasuredTierKind.Central })).toBe('central');
    });
  });
});
