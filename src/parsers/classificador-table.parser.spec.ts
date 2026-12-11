import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertNotRawLog,
  ClassificadorParseError,
  ClassificadorParseErrorKind,
  classifyTierLabel,
  inferRowKind,
  MAX_TABLE_LINE_LENGTH,
  MeasuredRowKind,
  MeasuredTierKind,
  parseClassificadorTable,
  RAW_LOG_MESSAGE,
  TableLanguage,
} from './classificador-table.parser.js';

const FIXTURES_DIRECTORY = new URL('../../test/fixtures/classificador/', import.meta.url);
const PT_HEADER = 'componente\tturnos (uptime)\thits méd\tDano médio sem crítico / hit\tDano médio com crítico / hit\tDano médio efetivo / turno\tdano total';
/** Generous bound for one crafted line; the old sub-line regex took seconds at 400 spaces. */
const MAX_CRAFTED_LINE_MS = 50;
const RAW_LOG_LINE = '12:00:01 A dragon loses 120 hitpoints due to your attack.';

function readFixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES_DIRECTORY), 'utf8');
}

function captureError(action: () => unknown): ClassificadorParseError | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof ClassificadorParseError ? error : undefined;
  }

  return undefined;
}

describe('classificador-table.parser', () => {
  describe('assertNotRawLog', () => {
    it('accepts up to 20 damage lines', () => {
      const text = Array.from({ length: 20 }, () => RAW_LOG_LINE).join('\n');

      const action = (): void => assertNotRawLog(text);

      expect(action).not.toThrow();
    });

    it('rejects more than 20 damage lines with the pt-BR raw log message', () => {
      const text = Array.from({ length: 21 }, () => RAW_LOG_LINE).join('\n');

      const error = captureError(() => assertNotRawLog(text));

      expect(error?.kind).toBe(ClassificadorParseErrorKind.RawLog);
      expect(error?.message).toBe(RAW_LOG_MESSAGE);
      expect(error?.name).toBe('ClassificadorParseError');
    });
  });

  describe('classifyTierLabel', () => {
    it.each([
      ['sem bônus', MeasuredTierKind.Base],
      ['no bonus', MeasuredTierKind.Base],
      ['com bônus', MeasuredTierKind.Bonus],
      ['Red HP', MeasuredTierKind.Bonus],
      ['Green HP', MeasuredTierKind.Bonus],
      ['central', MeasuredTierKind.Central],
      ['lateral', MeasuredTierKind.Side],
      ['Sides', MeasuredTierKind.Side],
      ['primeira explosão', MeasuredTierKind.Primary],
      ['initial blast', MeasuredTierKind.Primary],
      ['segunda explosão', MeasuredTierKind.Echo],
      ['delayed echo', MeasuredTierKind.Echo],
      ['Repeat', MeasuredTierKind.Echo],
    ])('reads "%s" as %s', (label, kind) => {
      const result = classifyTierLabel(label);

      expect(result?.kind).toBe(kind);
    });

    it('returns a canonical label instead of the pasted text', () => {
      const result = classifyTierLabel('COM BÔNUS');

      expect(result?.label).toBe('with bonus');
    });

    it.each([
      ['com bônus (×2.25)', 2.25],
      ['with bonus (x2.5)', 2.5],
      ['lateral (×0,70)', 0.7],
    ])('reads the multiplier of "%s"', (label, multiplier) => {
      const result = classifyTierLabel(label);

      expect(result?.multiplier).toBe(multiplier);
    });

    it.each([
      ['segunda explosão (Stage 2)', 2],
      ['delayed echo stage 3', 3],
      ['segunda explosão (estágio 1)', 1],
    ])('reads the stage of "%s"', (label, stage) => {
      const result = classifyTierLabel(label);

      expect(result?.stage).toBe(stage);
    });

    it('omits multiplier and stage when the label has neither', () => {
      const result = classifyTierLabel('central');

      expect(result).toEqual({ kind: MeasuredTierKind.Central, label: 'central' });
    });

    it('returns null for an unknown label', () => {
      const result = classifyTierLabel('Fulano de Tal');

      expect(result).toBeNull();
    });
  });

  describe('inferRowKind', () => {
    it.each([
      ['Auto ataque', MeasuredRowKind.AutoAttack],
      ['Auto attack', MeasuredRowKind.AutoAttack],
      ['Divine Grenade', MeasuredRowKind.Grenade],
      ['Great Fireball', MeasuredRowKind.Rune],
      ['Sudden Death Rune', MeasuredRowKind.Rune],
      ["Executioner's Throw", MeasuredRowKind.Spell],
    ])('classifies "%s" as %s', (label, kind) => {
      const result = inferRowKind(label);

      expect(result).toBe(kind);
    });
  });

  describe('parseClassificadorTable', () => {
    describe('with the PT tab-separated knight fixture', () => {
      const text = readFixture('knight-pt.tsv.txt');

      it('reads every rotation row with turns, uptime and hits', () => {
        const result = parseClassificadorTable(text);

        expect(result.rows.map((row) => [row.label, row.kind, row.turns, row.turnsPct, row.hitsMean])).toEqual([
          ['Auto ataque', MeasuredRowKind.AutoAttack, 150, 72.1, 1],
          ['Fierce Berserk', MeasuredRowKind.Spell, 67, 32.2, 5.6],
          ['Groundshaker', MeasuredRowKind.Spell, 58, 27.9, 4.1],
          ["Executioner's Throw", MeasuredRowKind.Spell, 16, 7.7, 3.13],
          ['Great Fireball', MeasuredRowKind.Rune, 30, 14.4, 6.2],
        ]);
      });

      it('attaches the sub-lines to their parent row', () => {
        const result = parseClassificadorTable(text);

        expect(result.rows[3]?.tiers).toEqual([
          { kind: MeasuredTierKind.Base, label: 'no bonus', hitsMean: 0.63 },
          { kind: MeasuredTierKind.Bonus, label: 'with bonus', multiplier: 2.25, hitsMean: 2.5 },
        ]);
      });

      it('reads the session totals and the excluded-turns note', () => {
        const result = parseClassificadorTable(text);

        expect(result).toMatchObject({
          hasHeader: true,
          language: TableLanguage.Portuguese,
          hasGravSanAdjustedColumn: false,
          totalTurns: 208,
          excludedTurns: { excluded: 12, total: 208 },
        });
      });

      it('counts the lines outside the table and never returns them', () => {
        const result = parseClassificadorTable(text);

        expect(result.ignoredLineCount).toBe(8);
        expect(JSON.stringify(result)).not.toContain('Zyxwar');
        expect(JSON.stringify(result)).not.toContain('Reflect');
      });
    });

    describe('with the EN space-separated sorcerer fixture', () => {
      it('reads rows and tiers in English', () => {
        const result = parseClassificadorTable(readFixture('sorcerer-en.txt'));

        expect(result.language).toBe(TableLanguage.English);
        expect(result.rows.map((row) => row.label)).toEqual([
          'Auto attack',
          'Death Echo',
          'Great Death Beam',
          'Energy Beam',
          "Hell's Core",
          'Sudden Death',
          'Curse',
        ]);
        expect(result.rows[2]?.tiers).toEqual([
          { kind: MeasuredTierKind.Central, label: 'central', hitsMean: 2.41 },
          { kind: MeasuredTierKind.Side, label: 'side', multiplier: 0.7, hitsMean: 5.48 },
        ]);
        expect(result.totalTurns).toBe(412);
        expect(result.ignoredLineCount).toBe(3);
      });
    });

    describe('with the grav san adjusted column', () => {
      it('flags the column and stops before the grav san table', () => {
        const result = parseClassificadorTable(readFixture('paladin-pt-gravsan.tsv.txt'));

        expect(result.hasGravSanAdjustedColumn).toBe(true);
        expect(result.rows.map((row) => [row.label, row.turns, row.hitsMean])).toEqual([
          ['Auto ataque', 500, 5.2],
          ['Divine Caldera', 200, 7.9],
          ['Divine Grenade', 40, 8.4],
          ['Holy Flash', 25, 3],
        ]);
        expect(result.ignoredLineCount).toBe(6);
      });
    });

    describe('with the EN tab-separated druid fixture', () => {
      it('reads burst tiers with their multiplier', () => {
        const result = parseClassificadorTable(readFixture('druid-en.tsv.txt'));

        expect(result.rows[1]?.tiers.map((tier) => [tier.kind, tier.hitsMean, tier.multiplier])).toEqual([
          [MeasuredTierKind.Base, 3.1, undefined],
          [MeasuredTierKind.Bonus, 5.84, 1.4],
        ]);
        expect(result.ignoredLineCount).toBe(0);
      });
    });

    describe('without a header', () => {
      it('accepts rows whose turns look like "N (x.x%)"', () => {
        const result = parseClassificadorTable(readFixture('monk-headerless-en.txt'));

        expect(result.hasHeader).toBe(false);
        expect(result.language).toBe(TableLanguage.Unknown);
        expect(result.rows.map((row) => row.label)).toEqual(['Spiritual Outburst', 'Sweeping Takedown', 'Chained Penance']);
        expect(result.rows[0]?.tiers[1]).toEqual({ kind: MeasuredTierKind.Echo, label: 'delayed echo', stage: 2, hitsMean: 4.8 });
      });

      it('ignores lines without the uptime percentage before the first row', () => {
        const text = ['Fulano Testchar 3 4.00', 'Berserk 64 (30.0%) 5.99'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows.map((row) => row.label)).toEqual(['Berserk']);
        expect(result.ignoredLineCount).toBe(1);
      });

      it('accepts rows without the percentage once the table started', () => {
        const text = ['Berserk 64 (30.0%) 5.99', 'Front Sweep 40 3.52'].join('\r\n');

        const result = parseClassificadorTable(text);

        expect(result.rows.map((row) => [row.label, row.turnsPct])).toEqual([
          ['Berserk', 30],
          ['Front Sweep', undefined],
        ]);
      });
    });

    describe('table boundaries', () => {
      it('skips a grav san table pasted before the rotation table', () => {
        const text = [
          'componente\tturnos\thits méd',
          'Divine Caldera\t50\t7.70',
          PT_HEADER,
          'Divine Caldera\t200 (33.3%)\t7.90',
        ].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows.map((row) => row.turns)).toEqual([200]);
        expect(result.ignoredLineCount).toBe(2);
      });

      it('ends the table at a second header and ignores what follows', () => {
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', 'componente\tturnos\thits méd', 'Berserk\t20\t5.00', PT_HEADER].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows).toHaveLength(1);
        expect(result.ignoredLineCount).toBe(3);
      });

      it('ends the table at a section heading when there is no total row', () => {
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', 'rotação — grav san ativo (utevo grav san confirmado)', 'Berserk 20 (9.0%) 5.00'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows).toHaveLength(1);
        expect(result.ignoredLineCount).toBe(2);
      });

      it('keeps a total row without a turn count', () => {
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', 'Total da sessão'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.totalTurns).toBeUndefined();
      });

      it('skips the armor reflect row without counting it', () => {
        const text = [PT_HEADER, 'Armor reflect outside the rotation\t35procs\t—', 'Berserk\t64 (30.0%)\t5.99'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows).toHaveLength(1);
        expect(result.ignoredLineCount).toBe(0);
      });
    });

    describe('unusual lines inside the table', () => {
      it.each([
        ['a sub-line before any row', '└ sem bônus\t\t0.63'],
        ['a sub-line with an unknown label', '└ Fulano\t\t0.63'],
        ['a sub-line without numbers', '└ sem bônus'],
        ['a sub-line whose number touches the label', '└ sem bônus2.5'],
        ['a sub-line with a stray closing paren', '└ sem bônus) 2.5'],
        ['a row whose label has no letter', '123 45 (1.0%) 2.00'],
        ['free text', 'Ordenado por dano efetivo total.'],
      ])('ignores %s', (_description, line) => {
        const text = [PT_HEADER, line, 'Berserk\t64 (30.0%)\t5.99'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows.map((row) => [row.label, row.tiers.length])).toEqual([['Berserk', 0]]);
        expect(result.ignoredLineCount).toBe(1);
      });

      it.each([
        ['tab-separated', '└ com bônus (×2.25)\t\t2.50', 2.5],
        ['space-separated', '  └ sem bônus   0.63  1.200', 0.63],
        ['space before the paren', '└ side    (×0.70) 5.00', 5],
        ['no label', '└ (×0.70) 5.00', null],
      ])('reads a %s sub-line', (_description, line, hitsMean) => {
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', line].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows[0]?.tiers[0]?.hitsMean ?? null).toBe(hitsMean);
      });

      it.each([
        ['spaces after the marker', `└${' '.repeat(5_000)}x`],
        ['spaces inside the label', `└ a${' '.repeat(5_000)}b (x) y`],
        ['an over-long row', `Berserk${' '.repeat(MAX_TABLE_LINE_LENGTH)}64 (30.0%) 5.99`],
      ])('ignores a crafted line with %s quickly', (_description, line) => {
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', line].join('\n');
        const startedAt = performance.now();

        const result = parseClassificadorTable(text);

        expect(performance.now() - startedAt).toBeLessThan(MAX_CRAFTED_LINE_MS);
        expect(result.ignoredLineCount).toBe(1);
      });

      it('reads a sub-line of exactly the maximum length', () => {
        const line = `└ sem bônus${' '.repeat(MAX_TABLE_LINE_LENGTH - 15)}0.63`;
        const text = [PT_HEADER, 'Berserk\t64 (30.0%)\t5.99', line].join('\n');

        const result = parseClassificadorTable(text);

        expect(line).toHaveLength(MAX_TABLE_LINE_LENGTH);
        expect(result.rows[0]?.tiers).toEqual([expect.objectContaining({ hitsMean: 0.63 })]);
      });

      it('falls back to text parsing when the tab cells do not line up', () => {
        const text = [PT_HEADER, 'Fierce Berserk 67 (32.2%) 5.60\t950'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows[0]).toMatchObject({ label: 'Fierce Berserk', turns: 67, hitsMean: 5.6 });
      });

      it('uses the header order of tab-separated columns', () => {
        const text = ['hits méd\tcomponente\tturnos (uptime)', "3.13\tExecutioner's Throw\t16 (7.7%)"].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows[0]).toMatchObject({ label: "Executioner's Throw", turns: 16, turnsPct: 7.7, hitsMean: 3.13 });
      });

      it.each([
        ['the label cell', 'turnos (uptime)\thits méd\tcomponente', '64 (30.0%)\t5.99'],
        ['the turns cell', 'hits méd\tcomponente\tturnos (uptime)', '3.13\tBerserk'],
        ['the hits cell', PT_HEADER, 'Berserk\t64 (30.0%)'],
      ])('ignores a tab-separated row missing %s', (_description, header, line) => {
        const text = [header, line].join('\n');

        const error = captureError(() => parseClassificadorTable(text));

        expect(error?.kind).toBe(ClassificadorParseErrorKind.NoRows);
      });

      it('falls back to the canonical order when a tab header misses a column name', () => {
        const text = ['componente turnos (uptime)\thits méd', 'Berserk\t64 (30.0%)\t5.99'].join('\n');

        const result = parseClassificadorTable(text);

        expect(result.rows[0]).toMatchObject({ label: 'Berserk', turns: 64, hitsMean: 5.99 });
      });
    });

    describe('errors', () => {
      it('rejects a raw server log', () => {
        const text = Array.from({ length: 25 }, () => RAW_LOG_LINE).join('\n');

        const error = captureError(() => parseClassificadorTable(text));

        expect(error?.kind).toBe(ClassificadorParseErrorKind.RawLog);
      });

      it.each([
        ['empty text', ''],
        ['text without a table', 'Zyxwar Testchar\nKnight · 208 turnos'],
        ['only the grav san table', 'componente\tturnos\thits méd\nAuto ataque\t120\t5.10'],
      ])('rejects %s with a pt-BR message', (_description, text) => {
        const error = captureError(() => parseClassificadorTable(text));

        expect(error?.kind).toBe(ClassificadorParseErrorKind.NoRows);
        expect(error?.message).toContain('Não encontrei a tabela');
      });
    });
  });

  describe('damage columns (isDamageRead)', () => {
    it('leaves the damage out unless asked', () => {
      const result = parseClassificadorTable(readFixture('knight-pt.tsv.txt'));

      expect(result.rows[0]).not.toHaveProperty('damage');
      expect(result).not.toHaveProperty('sessionDamage');
    });

    it('reads the four damage columns, the share and the session total of a TSV table', () => {
      const result = parseClassificadorTable(readFixture('knight-pt.tsv.txt'), { isDamageRead: true });

      expect(result.rows[0]?.damage).toEqual({ perHitNoCrit: 820, perHitWithCrit: 905, effectivePerTurn: 652.6, total: 135750, totalShare: 31 });
      expect(result.rows[3]?.tiers[1]?.damage).toEqual({ perHitWithCrit: 2700, effectivePerTurn: 255.1, total: 53060, totalShare: 12.1 });
      expect(result.sessionDamage).toEqual({ effectivePerTurn: 4437.1, total: 922910 });
    });

    it('reads space-separated rows from the right, skipping the dash cells', () => {
      const result = parseClassificadorTable(readFixture('sorcerer-en.txt'), { isDamageRead: true });

      expect(result.rows[1]?.damage).toEqual({ perHitNoCrit: 900, perHitWithCrit: 1050, effectivePerTurn: 6372.1, total: 2625300, totalShare: 30 });
      expect(result.rows[1]?.tiers[0]?.damage).toEqual({ perHitWithCrit: 1100, effectivePerTurn: 3330, total: 1371960, totalShare: 15.6 });
      expect(result.sessionDamage).toEqual({ effectivePerTurn: 17880.4, total: 7366780 });
    });

    it('keeps the grav san adjusted hits apart from the damage columns', () => {
      const result = parseClassificadorTable(readFixture('paladin-pt-gravsan.tsv.txt'), { isDamageRead: true });

      expect(result.rows[0]).toMatchObject({ hitsMean: 5.2, gravSanAdjustedHits: 5.8, damage: { perHitNoCrit: 400, total: 1196000 } });
    });

    it('has no damage when the table only has the hits columns', () => {
      const result = parseClassificadorTable('Fierce Berserk 67 (32.2%) 5.60', { isDamageRead: true });

      expect(result.rows[0]).not.toHaveProperty('damage');
      expect(result.rows[0]).not.toHaveProperty('gravSanAdjustedHits');
    });
  });
});
