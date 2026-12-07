import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import {
  Confidence,
  CreaturesHitSource,
  HuntType,
  PartyMode,
  type CreaturesHitEstimate,
} from '../models/creatures-hit.models.js';
import type { MetaCatalog, MetaSpell } from '../models/meta.models.js';
import {
  CREATURES_HIT_DEFAULT_ROWS,
  CreaturesHitQuestionCode,
  confidenceFromCasts,
  createCreaturesHitEstimator,
  createCreaturesHitReporter,
  estimateCreaturesHit,
  estimateCreaturesHitReport,
  parseCreaturesHitDefaultRows,
  selectServableRows,
  type CreaturesHitDefaultTableRow,
  type CreaturesHitReport,
  type ExplicitCreaturesHit,
} from './creatures-hit.js';

const catalog = loadFixtureCatalog();

const AUTO_ATTACK = 1;
const FIERCE_BERSERK = 2;
const FRONT_SWEEP = 5;
const BRUTAL_STRIKE = 11;
const EXEC_BASE = 6;
const EXEC_STAGE_1 = 7;
const EXEC_STAGE_2 = 8;
const GREAT_FIRE_WAVE = 22;
const HELLS_CORE = 23;
const GREAT_DEATH_BEAM = 26;
const ICE_BURST_BASE = 38;
const DIVINE_CALDERA = 13;
const SPIRITUAL_OUTBURST_REPEAT_2 = 61;
const GREAT_DEATH_BEAM_SIDES_2 = 92;

function row(overrides: Partial<CreaturesHitDefaultTableRow> & Pick<CreaturesHitDefaultTableRow, 'spellId' | 'creaturesHit'>): CreaturesHitDefaultTableRow {
  return {
    vocation: 'sorcerer',
    huntType: HuntType.Area,
    source: 'Estudo sintético',
    permission: 'granted',
    recordedAt: '2026-12-05',
    ...overrides,
  };
}

function findEstimate(estimates: readonly CreaturesHitEstimate[], spellId: number): CreaturesHitEstimate | undefined {
  return estimates.find((estimate) => estimate.spellId === spellId);
}

function questionCodes(report: CreaturesHitReport): readonly string[] {
  return report.questions.map((question) => question.code);
}

function userValue(spellId: number, creaturesHit: number, isBundleTotal = false): ExplicitCreaturesHit {
  return { spellId, creaturesHit, source: CreaturesHitSource.User, isBundleTotal };
}

const STUDY_ROWS: readonly CreaturesHitDefaultTableRow[] = [
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6.3, casts: 500 }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6, casts: 300, partyMode: PartyMode.Solo }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 7, casts: 100, partyMode: PartyMode.Party }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 7.94, casts: 120, partyMode: PartyMode.Solo, spawn: 'Falcon Bastion' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6.64, casts: 80, partyMode: PartyMode.Solo, spawn: 'Soul War' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6.1, casts: 35, partyMode: PartyMode.Solo, spawn: 'soul war' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 5.69, casts: 40, partyMode: PartyMode.Solo, spawn: 'Roshamuul' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 9, casts: 12, partyMode: PartyMode.Solo, spawn: 'Tiny Cave' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 8.2, partyMode: PartyMode.Solo, spawn: 'Unknown Sample' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6.9, casts: 90, partyMode: PartyMode.Party, spawn: 'Falcon Bastion' }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 2, casts: 900, huntType: HuntType.Boss }),
  row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 99, casts: 900, permission: 'pending', spawn: 'Falcon Bastion', partyMode: PartyMode.Solo }),
  row({ spellId: 9999, creaturesHit: 5, casts: 500 }),
];

describe('creatures-hit', () => {
  describe('parseCreaturesHitDefaultRows', () => {
    it('ships only TibiaPal rows used with permission, crediting Kusnier and Porfz', () => {
      const rows = CREATURES_HIT_DEFAULT_ROWS;

      expect(rows.length).toBeGreaterThan(0);
      for (const shippedRow of rows) {
        expect(shippedRow.permission).toBe('granted');
        expect(shippedRow.sourceUrl).toContain('tibiapal.com');
        expect(shippedRow.source).toMatch(/TibiaPal \(Kusnier\).*Porfz/);
      }
    });

    it('records every row on a spell of its own vocation', () => {
      for (const shippedRow of CREATURES_HIT_DEFAULT_ROWS) {
        const spell = catalog.spells.find((candidate) => candidate.id === shippedRow.spellId);

        expect(spell?.vocations, `spell ${shippedRow.spellId}`).toContain(shippedRow.vocation);
      }
    });

    it('rejects malformed data', () => {
      const malformed = { description: 'x', rows: [{ spellId: 2, creaturesHit: -1 }] };

      expect(() => parseCreaturesHitDefaultRows(malformed)).toThrow();
    });
  });

  describe('selectServableRows', () => {
    it('drops rows still waiting for permission', () => {
      const rows = [row({ spellId: 22, creaturesHit: 6 }), row({ spellId: 22, creaturesHit: 7, permission: 'pending' })];

      const servable = selectServableRows(rows);

      expect(servable).toHaveLength(1);
      expect(servable[0]?.creaturesHit).toBe(6);
    });
  });

  describe('confidenceFromCasts', () => {
    it.each([
      [undefined, Confidence.Low],
      [59, Confidence.Low],
      [60, Confidence.Medium],
      [149, Confidence.Medium],
      [150, Confidence.High],
    ])('grades %s casts as %s', (casts, expected) => {
      const confidence = confidenceFromCasts(casts);

      expect(confidence).toBe(expected);
    });
  });

  describe('estimateCreaturesHit (shipped table)', () => {
    it('treats melee, wand and rod auto-attack as 1 target (game rule)', () => {
      const knight = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [AUTO_ATTACK] });
      const sorcerer = estimateCreaturesHit({ catalog, vocation: 'sorcerer', spellIds: [AUTO_ATTACK] });

      expect(knight[0]).toMatchObject({ creaturesHit: 1, source: CreaturesHitSource.Default, confidence: Confidence.High });
      expect(sorcerer[0]?.sourceDetail).toContain('Regra do jogo');
    });

    it('asks a paladin for the auto-attack average when there is no data (area ammo)', () => {
      const [estimate] = estimateCreaturesHit({ catalog, vocation: 'paladin', spellIds: [AUTO_ATTACK] });

      expect(estimate).toMatchObject({ creaturesHit: 1, source: CreaturesHitSource.FallbackOne, confidence: Confidence.Low });
      expect(estimate?.note).toContain('munição de área');
    });

    it('serves the TibiaPal average without inventing a range', () => {
      const [estimate] = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [FIERCE_BERSERK] });

      expect(estimate).toMatchObject({ spellId: FIERCE_BERSERK, creaturesHit: 6, source: CreaturesHitSource.Default, confidence: Confidence.Low });
      expect(estimate?.range).toBeUndefined();
      expect(estimate?.note).toContain('Sem dados de variação entre hunts');
      expect(estimate?.sourceDetail).toContain('TibiaPal');
    });

    it('splits the TibiaPal total of a staged bundle into its parts', () => {
      const estimates = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });

      expect(estimates).toHaveLength(2);
      expect(findEstimate(estimates, EXEC_STAGE_2)).toMatchObject({ part: 'Red HP', creaturesHit: 2.5 });
      expect(findEstimate(estimates, EXEC_BASE)).toMatchObject({ part: 'No bonus', creaturesHit: 0.7 });
      expect(findEstimate(estimates, EXEC_STAGE_2)?.sourceDetail).toContain('total da spell, dividido entre as partes');
    });

    it('reuses the value of the same target group recorded on another stage', () => {
      const rows = [row({ spellId: EXEC_STAGE_2, creaturesHit: 3, vocation: 'knight' })];

      const estimates = createCreaturesHitEstimator(rows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_1] });

      expect(findEstimate(estimates, EXEC_STAGE_1)?.creaturesHit).toBe(3);
      expect(findEstimate(estimates, EXEC_STAGE_1)?.sourceDetail).toContain('outro stage');
    });

    it('gives the whole total to the base part when no stage was selected, and asks for the stage', () => {
      const report = estimateCreaturesHitReport({ catalog, vocation: 'knight', spellIds: [EXEC_BASE] });

      expect(report.estimates).toHaveLength(1);
      expect(report.estimates[0]).toMatchObject({ spellId: EXEC_BASE, creaturesHit: 3.2, source: CreaturesHitSource.Default });
      expect(report.estimates[0]?.part).toBeUndefined();
      expect(report.estimates[0]?.note).toContain('usado o total da spell');
      expect(questionCodes(report)).toContain(CreaturesHitQuestionCode.BundleStageUnknown);
      expect(report.questions[0]?.text).toContain('Executioner\'s Throw (Stage 1)');
    });

    it('falls back to 1 with a low confidence and suggests measuring', () => {
      const report = estimateCreaturesHitReport({ catalog, vocation: 'knight', spellIds: [BRUTAL_STRIKE] });

      expect(report.estimates[0]).toMatchObject({ creaturesHit: 1, source: CreaturesHitSource.FallbackOne, confidence: Confidence.Low });
      expect(report.estimates[0]?.note).toContain('Classificador');
      expect(questionCodes(report)).toEqual([CreaturesHitQuestionCode.MeasureSuggested]);
      expect(report.usage.usedDefaultRows).toBe(false);
    });

    it('uses only the rows of the requested vocation', () => {
      const [estimate] = estimateCreaturesHit({ catalog, vocation: 'sorcerer', spellIds: [FIERCE_BERSERK] });

      expect(estimate?.source).toBe(CreaturesHitSource.FallbackOne);
    });

    it('asks when a spell does not belong to the vocation', () => {
      const report = estimateCreaturesHitReport({ catalog, vocation: 'knight', spellIds: [HELLS_CORE] });

      expect(questionCodes(report)).toContain(CreaturesHitQuestionCode.SpellNotForVocation);
    });

    it('reports unknown spell ids as questions instead of estimates', () => {
      const report = estimateCreaturesHitReport({ catalog, vocation: 'knight', spellIds: [12345] });

      expect(report.estimates).toEqual([]);
      expect(report.questions[0]).toMatchObject({ code: CreaturesHitQuestionCode.SpellNotFound, spellId: 12345 });
    });

    it('reports each part once when requests overlap', () => {
      const estimates = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [EXEC_BASE, EXEC_STAGE_2, EXEC_STAGE_2, EXEC_STAGE_1] });

      expect(estimates.map((estimate) => estimate.spellId)).toEqual([EXEC_STAGE_2, EXEC_BASE, EXEC_STAGE_1]);
    });

    describe('boss sessions', () => {
      it('uses 1 target for every spell and asks about adds', () => {
        const report = estimateCreaturesHitReport({ catalog, vocation: 'knight', spellIds: [FIERCE_BERSERK, AUTO_ATTACK], huntType: HuntType.Boss });

        expect(report.estimates.map((estimate) => estimate.creaturesHit)).toEqual([1, 1]);
        expect(report.estimates[0]).toMatchObject({ source: CreaturesHitSource.Default, confidence: Confidence.Medium });
        expect(report.estimates[0]?.sourceDetail).toContain('Boss sem adds');
        expect(questionCodes(report)).toEqual([CreaturesHitQuestionCode.BossAdds]);
      });

      it('gives 0 to disjoint bonus parts and beam sides', () => {
        const exec = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2], huntType: HuntType.Boss });
        const beam = estimateCreaturesHit({ catalog, vocation: 'sorcerer', spellIds: [GREAT_DEATH_BEAM_SIDES_2], huntType: HuntType.Boss });

        expect(findEstimate(exec, EXEC_STAGE_2)?.creaturesHit).toBe(0);
        expect(findEstimate(exec, EXEC_STAGE_2)?.note).toContain('HP vermelho');
        expect(findEstimate(exec, EXEC_BASE)?.creaturesHit).toBe(1);
        expect(findEstimate(beam, GREAT_DEATH_BEAM_SIDES_2)).toMatchObject({ creaturesHit: 0, part: 'Sides' });
        expect(findEstimate(beam, GREAT_DEATH_BEAM_SIDES_2)?.note).toContain('laterais');
        expect(findEstimate(beam, GREAT_DEATH_BEAM)?.creaturesHit).toBe(1);
      });

      it('keeps 1 on extra parts that hit the same target again', () => {
        const estimates = estimateCreaturesHit({ catalog, vocation: 'monk', spellIds: [SPIRITUAL_OUTBURST_REPEAT_2], huntType: HuntType.Boss });

        expect(estimates.map((estimate) => estimate.creaturesHit)).toEqual([1, 1]);
      });
    });
  });

  describe('createCreaturesHitEstimator (study-like rows)', () => {
    const estimate = createCreaturesHitEstimator(STUDY_ROWS);
    const report = createCreaturesHitReporter(STUDY_ROWS);

    it('prefers the spawn mean and shows the spread between spawns of the same regime', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Solo, spawn: '  falcon   BASTION ' });

      expect(result).toMatchObject({ creaturesHit: 7.94, casts: 120, confidence: Confidence.Medium });
      expect(result?.range).toMatchObject({ low: 5.69, high: 7.94 });
      expect(result?.range?.basis).toContain('3 spawns');
      expect(result?.sourceDetail).toContain('spawn Falcon Bastion');
      expect(result?.note).toContain('Tiny Cave (12 casts)');
      expect(result?.note).toContain('Unknown Sample (? casts)');
    });

    it('matches a spawn row in any regime when solo/party is unknown', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], spawn: 'Roshamuul' });

      expect(result?.creaturesHit).toBe(5.69);
      expect(result?.confidence).toBe(Confidence.Low);
      expect(result?.range).toMatchObject({ low: 5.69, high: 7.94 });
    });

    it('uses a spawn row with an unknown sample as the value but not in the range', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Solo, spawn: 'Unknown Sample' });

      expect(result?.creaturesHit).toBe(8.2);
      expect(result?.casts).toBeUndefined();
      expect(result?.range?.high).toBe(7.94);
    });

    it('skips spawns under 30 casts and says a less specific level was used', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Solo, spawn: 'Tiny Cave' });

      expect(result).toMatchObject({ creaturesHit: 6, casts: 300, confidence: Confidence.High });
      expect(result?.sourceDetail).toContain('solo');
      expect(result?.note).toContain('spawn informado');
    });

    it('uses the vocation × solo/party value when the spawn is unknown', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Solo, spawn: 'Nowhere' });

      expect(result?.creaturesHit).toBe(6);
      expect(result?.range).toMatchObject({ low: 5.69, high: 7.94 });
    });

    it('gives no range when fewer than 2 spawns of the regime have enough casts', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Party });

      expect(result).toMatchObject({ creaturesHit: 7, confidence: Confidence.Medium });
      expect(result?.range).toBeUndefined();
      expect(result?.note).toBe('Sem dados de variação entre hunts.');
    });

    it('uses the vocation mean, without range, when solo/party is unknown', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE] });

      expect(result).toMatchObject({ creaturesHit: 6.3, casts: 500, confidence: Confidence.High });
      expect(result?.sourceDetail).toContain('média da vocação');
      expect(result?.range).toBeUndefined();
    });

    it('falls back to the regime with more casts and asks solo or party', () => {
      const rows = STUDY_ROWS.filter((candidate) => candidate.partyMode !== undefined || candidate.spawn !== undefined);
      const result = createCreaturesHitReporter(rows)({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE] });

      expect(result.estimates[0]).toMatchObject({ creaturesHit: 6, casts: 300 });
      expect(result.estimates[0]?.range).toMatchObject({ low: 5.69, high: 7.94 });
      expect(result.estimates[0]?.note).toContain('Solo/party não informado');
      expect(questionCodes(result)).toContain(CreaturesHitQuestionCode.PartyModeUnknown);
    });

    it('never serves pending rows nor boss rows in an area hunt', () => {
      const result = report({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Solo, spawn: 'Falcon Bastion' });

      expect(result.estimates[0]?.creaturesHit).toBe(7.94);
      expect(result.usage.usedDefaultRows).toBe(true);
    });

    it('adds no note when the value comes from the spawn and the range is complete', () => {
      const rows = [
        row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 7, casts: 200, partyMode: PartyMode.Party, spawn: 'Spawn A' }),
        row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 5, casts: 200, partyMode: PartyMode.Party, spawn: 'Spawn B' }),
      ];

      const [result] = createCreaturesHitEstimator(rows)({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], partyMode: PartyMode.Party, spawn: 'spawn a' });

      expect(result).toMatchObject({ creaturesHit: 7, range: { low: 5, high: 7 } });
      expect(result?.note).toBeUndefined();
    });

    it('prefers the row with the biggest sample, counting unknown samples as 0', () => {
      const rows = [
        row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 5 }),
        row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 7, casts: 70 }),
        row({ spellId: GREAT_FIRE_WAVE, creaturesHit: 6 }),
      ];

      const [result] = createCreaturesHitEstimator(rows)({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE] });

      expect(result?.creaturesHit).toBe(7);
    });

    it('ignores rows of spells missing from the catalog', () => {
      const [result] = estimate({ catalog, vocation: 'sorcerer', spellIds: [HELLS_CORE] });

      expect(result?.source).toBe(CreaturesHitSource.FallbackOne);
    });
  });

  describe('bundle totals', () => {
    const totalRows: readonly CreaturesHitDefaultTableRow[] = [
      row({ spellId: EXEC_BASE, creaturesHit: 3.2, casts: 4560, vocation: 'knight', isBundleTotal: true }),
    ];

    it('splits a total default by the measured fraction and asks the real split', () => {
      const result = createCreaturesHitReporter(totalRows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });

      expect(findEstimate(result.estimates, EXEC_STAGE_2)).toMatchObject({ creaturesHit: 2.5, confidence: Confidence.Medium, part: 'Red HP' });
      expect(findEstimate(result.estimates, EXEC_BASE)).toMatchObject({ creaturesHit: 0.7, confidence: Confidence.Medium, part: 'No bonus' });
      expect(findEstimate(result.estimates, EXEC_BASE)?.note).toContain('78% com HP vermelho');
      expect(findEstimate(result.estimates, EXEC_BASE)?.range).toBeUndefined();
      expect(result.usage.assumedBundleSplit).toBe(true);
      expect(questionCodes(result)).toContain(CreaturesHitQuestionCode.BundleSplit);
    });

    it('prefers a more specific total over less specific part values', () => {
      const rows = [
        ...CREATURES_HIT_DEFAULT_ROWS,
        row({ spellId: EXEC_BASE, creaturesHit: 4, casts: 200, vocation: 'knight', partyMode: PartyMode.Solo, isBundleTotal: true }),
      ];

      const result = createCreaturesHitEstimator(rows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2], partyMode: PartyMode.Solo });

      expect(findEstimate(result, EXEC_STAGE_2)?.creaturesHit).toBe(3.12);
      expect(findEstimate(result, EXEC_BASE)?.creaturesHit).toBe(0.88);
    });

    it('asks solo or party when the split total came from a regime guess', () => {
      const rows = [row({ spellId: EXEC_BASE, creaturesHit: 4, casts: 200, vocation: 'knight', partyMode: PartyMode.Party, isBundleTotal: true })];

      const result = createCreaturesHitReporter(rows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });

      expect(questionCodes(result)).toEqual(
        expect.arrayContaining([CreaturesHitQuestionCode.BundleSplit, CreaturesHitQuestionCode.PartyModeUnknown]),
      );
    });

    it('uses the whole total on the base part when no stage was selected', () => {
      const [result] = createCreaturesHitEstimator(totalRows)({ catalog, vocation: 'knight', spellIds: [EXEC_BASE] });

      expect(result).toMatchObject({ creaturesHit: 3.2, confidence: Confidence.High });
      expect(result?.note).toContain('usado o total da spell');
    });

    it('prefers the row of the exact stage over a bigger sample of another stage', () => {
      const rows = [
        row({ spellId: EXEC_STAGE_1, creaturesHit: 2, casts: 500, vocation: 'knight' }),
        row({ spellId: EXEC_STAGE_2, creaturesHit: 3, casts: 10, vocation: 'knight' }),
      ];

      const result = createCreaturesHitEstimator(rows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });

      expect(findEstimate(result, EXEC_STAGE_2)?.creaturesHit).toBe(3);
    });

    it('estimates each part on its own when only one part has data', () => {
      const rows = [row({ spellId: EXEC_STAGE_2, creaturesHit: 2.4, casts: 100, vocation: 'knight' })];

      const result = createCreaturesHitEstimator(rows)({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });

      expect(findEstimate(result, EXEC_STAGE_2)?.source).toBe(CreaturesHitSource.Default);
      expect(findEstimate(result, EXEC_BASE)?.source).toBe(CreaturesHitSource.FallbackOne);
    });

    it('falls back to 1 on a staged bundle requested without stage and without data', () => {
      const [result] = createCreaturesHitEstimator([])({ catalog, vocation: 'druid', spellIds: [ICE_BURST_BASE] });

      expect(result?.source).toBe(CreaturesHitSource.FallbackOne);
    });
  });

  describe('explicit values', () => {
    it('lets the player value of a part win over defaults', () => {
      const estimates = estimateCreaturesHit({ catalog, vocation: 'knight', spellIds: [EXEC_STAGE_2] });
      const result = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_STAGE_1, 2)],
      });

      expect(findEstimate(estimates, EXEC_STAGE_2)?.creaturesHit).toBe(2.5);
      expect(findEstimate(result.estimates, EXEC_STAGE_2)).toMatchObject({ creaturesHit: 2, source: CreaturesHitSource.User, confidence: Confidence.High });
      expect(findEstimate(result.estimates, EXEC_BASE)).toMatchObject({ creaturesHit: 0.7, source: CreaturesHitSource.Default });
      expect(result.estimates.map((estimate) => estimate.spellId)).toEqual([EXEC_STAGE_2, EXEC_BASE]);
    });

    it('splits a player total of a bundle by the measured fraction (PLANO example "uns 4 com o Exec")', () => {
      const result = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_BASE, 4, true)],
      });

      expect(findEstimate(result.estimates, EXEC_STAGE_2)).toMatchObject({ creaturesHit: 3.12, source: CreaturesHitSource.User, confidence: Confidence.Medium });
      expect(findEstimate(result.estimates, EXEC_BASE)).toMatchObject({ creaturesHit: 0.88, source: CreaturesHitSource.User });
      expect(result.usage.assumedBundleSplit).toBe(true);
      expect(result.questions[0]?.text).toContain('Usei 78% (3,12)');
    });

    it('derives the other part from a total and one given part (first player value wins)', () => {
      const report = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_BASE, 4, true), userValue(EXEC_STAGE_2, 3), userValue(EXEC_STAGE_2, 9)],
      });

      expect(findEstimate(report.estimates, EXEC_STAGE_2)?.creaturesHit).toBe(3);
      expect(findEstimate(report.estimates, EXEC_BASE)).toMatchObject({ creaturesHit: 1, source: CreaturesHitSource.User });
      expect(findEstimate(report.estimates, EXEC_BASE)?.note).toContain('Derivado do total');
    });

    it('never derives a negative part', () => {
      const estimates = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_BASE, 2, true), userValue(EXEC_STAGE_2, 3)],
      }).estimates;

      expect(findEstimate(estimates, EXEC_BASE)?.creaturesHit).toBe(0);
    });

    it('ignores a total when every part was given', () => {
      const estimates = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_BASE, 9, true), userValue(EXEC_STAGE_2, 3), userValue(EXEC_BASE, 1)],
      }).estimates;

      expect(estimates.map((estimate) => estimate.creaturesHit)).toEqual([3, 1]);
    });

    it('uses a total as the value of a bundle requested without stage', () => {
      const [estimate] = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_BASE],
        explicitValues: [userValue(EXEC_BASE, 4, true)],
      }).estimates;

      expect(estimate).toMatchObject({ creaturesHit: 4, source: CreaturesHitSource.User });
    });

    it('gives the other part its share of the default total when the player gave one part', () => {
      const result = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [EXEC_STAGE_2],
        explicitValues: [userValue(EXEC_BASE, 1)],
      });

      expect(result.estimates.map((estimate) => [estimate.spellId, estimate.creaturesHit, estimate.source])).toEqual([
        [EXEC_STAGE_2, 2.5, CreaturesHitSource.Default],
        [EXEC_BASE, 1, CreaturesHitSource.User],
      ]);
    });

    it('asks for each part when a total cannot be split (beams)', () => {
      const result = createCreaturesHitReporter([])({
        catalog,
        vocation: 'sorcerer',
        spellIds: [GREAT_DEATH_BEAM_SIDES_2],
        explicitValues: [userValue(GREAT_DEATH_BEAM, 5, true)],
      });

      expect(result.estimates.every((estimate) => estimate.source === CreaturesHitSource.FallbackOne)).toBe(true);
      expect(questionCodes(result)).toContain(CreaturesHitQuestionCode.BundleTotalNotSplittable);
      expect(result.questions.find((question) => question.code === CreaturesHitQuestionCode.BundleTotalNotSplittable)?.text).toContain('Central, Sides');
    });

    it('grades measured values by casts and lets the player value win', () => {
      const measured: ExplicitCreaturesHit = { spellId: GREAT_FIRE_WAVE, creaturesHit: 6.4, source: CreaturesHitSource.Measured, casts: 200 };
      const measuredOnly = estimateCreaturesHitReport({ catalog, vocation: 'sorcerer', spellIds: [GREAT_FIRE_WAVE], explicitValues: [measured] });
      const withUser = estimateCreaturesHitReport({
        catalog,
        vocation: 'sorcerer',
        spellIds: [GREAT_FIRE_WAVE],
        explicitValues: [measured, userValue(GREAT_FIRE_WAVE, 7)],
      });

      expect(measuredOnly.estimates[0]).toMatchObject({ creaturesHit: 6.4, source: CreaturesHitSource.Measured, confidence: Confidence.High, casts: 200 });
      expect(measuredOnly.usage.usedMeasured).toBe(true);
      expect(withUser.estimates[0]).toMatchObject({ creaturesHit: 7, source: CreaturesHitSource.User });
      expect(withUser.estimates[0]?.casts).toBeUndefined();
    });

    it('gives a measured value without casts a medium confidence', () => {
      const [estimate] = estimateCreaturesHitReport({
        catalog,
        vocation: 'sorcerer',
        spellIds: [GREAT_FIRE_WAVE],
        explicitValues: [{ spellId: GREAT_FIRE_WAVE, creaturesHit: 6.4, source: CreaturesHitSource.Measured }],
      }).estimates;

      expect(estimate?.confidence).toBe(Confidence.Medium);
      expect(estimate?.sourceDetail).toContain('Medição');
    });

    it('wins over the boss rule', () => {
      const [estimate] = estimateCreaturesHitReport({
        catalog,
        vocation: 'paladin',
        spellIds: [DIVINE_CALDERA],
        huntType: HuntType.Boss,
        explicitValues: [userValue(DIVINE_CALDERA, 3)],
      }).estimates;

      expect(estimate).toMatchObject({ creaturesHit: 3, source: CreaturesHitSource.User });
    });

    it('asks about values that match no requested spell', () => {
      const result = estimateCreaturesHitReport({
        catalog,
        vocation: 'knight',
        spellIds: [FIERCE_BERSERK],
        explicitValues: [userValue(FRONT_SWEEP, 3), userValue(424242, 2)],
      });

      const unused = result.questions.filter((question) => question.code === CreaturesHitQuestionCode.ExplicitValueUnused);
      expect(unused.map((question) => question.spellId)).toEqual([FRONT_SWEEP, 424242]);
      expect(unused[1]?.text).toContain('id 424242');
    });
  });

  describe('synthetic bundles', () => {
    const baseSpell: MetaSpell = {
      id: 900,
      name: 'Test Wave',
      scope: 'test-wave',
      spellType: 'spell',
      element: 'fire',
      scalesWith: 'magic',
      turnCooldown: 1,
      bundledSpellIds: [900],
      isExtra: false,
      selectable: true,
      vocations: ['sorcerer'],
    };
    const extraSpell: MetaSpell = { ...baseSpell, id: 901, name: 'Test Wave (Echo)', bundledSpellIds: [900, 901], isExtra: true, selectable: false };
    const syntheticCatalog: MetaCatalog = { ...catalog, spells: [...catalog.spells, baseSpell, extraSpell] };

    it('names unlabeled parts by spell name in questions', () => {
      const result = estimateCreaturesHitReport({
        catalog: syntheticCatalog,
        vocation: 'sorcerer',
        spellIds: [901],
        explicitValues: [userValue(900, 5, true)],
      });
      const stageQuestion = estimateCreaturesHitReport({ catalog: syntheticCatalog, vocation: 'sorcerer', spellIds: [900] }).questions[0];

      expect(result.questions[0]?.text).toContain('Test Wave, Test Wave (Echo)');
      expect(result.estimates.every((estimate) => estimate.part === undefined)).toBe(true);
      expect(stageQuestion?.text).toContain('parte "Test Wave (Echo)"');
    });

    it('keeps 1 on unlabeled extra parts in a boss session', () => {
      const estimates = estimateCreaturesHit({ catalog: syntheticCatalog, vocation: 'sorcerer', spellIds: [901], huntType: HuntType.Boss });

      expect(estimates.map((estimate) => estimate.creaturesHit)).toEqual([1, 1]);
    });
  });
});
