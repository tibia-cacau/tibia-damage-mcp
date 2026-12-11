import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { Confidence, CreaturesHitDefaultsMode, CreaturesHitSource, HuntType } from '../models/creatures-hit.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { MeasuredRowKind, MeasuredTierKind, type MeasuredRow, type MeasuredTier } from '../parsers/classificador-table.parser.js';
import { normalizeBuild } from './build-normalizer.js';
import { mapMeasuredRows, MeasuredDerivation, MeasuredQuestionCode, type MapMeasuredRowsParams } from './measured-mapping.js';

const catalog = loadFixtureCatalog();

function row(params: Partial<MeasuredRow> & { readonly label: string }): MeasuredRow {
  return { kind: MeasuredRowKind.Spell, turns: 50, hitsMean: 3, tiers: [], ...params };
}

function tier(kind: MeasuredTierKind, hitsMean: number, extra: Partial<MeasuredTier> = {}): MeasuredTier {
  return { kind, label: kind, hitsMean, ...extra };
}

function map(params: Partial<MapMeasuredRowsParams> & { readonly rows: readonly MeasuredRow[] }): ReturnType<typeof mapMeasuredRows> {
  return mapMeasuredRows({ catalog, huntType: HuntType.Area, ...params });
}

function questionCodes(result: ReturnType<typeof mapMeasuredRows>): MeasuredQuestionCode[] {
  return result.questions.map((question) => question.code);
}

function warningCodes(warnings: readonly { readonly code: WarningCode }[]): WarningCode[] {
  return warnings.map((warning) => warning.code);
}

describe('measured-mapping', () => {
  describe('mapMeasuredRows', () => {
    describe('spell resolution', () => {
      it.each([
        ['Fierce Berserk', 2],
        ["Hell's Core", 23],
        ['Great Fireball', 73],
        ['Sudden Death Rune', 76],
        ['exori gran', 2],
        ['gfb', 73],
      ])('resolves "%s" exactly to id %i', (label, spellId) => {
        const result = map({ rows: [row({ label })] });

        expect(result.rotation[0]?.spellId).toBe(spellId);
      });

      it('prefers the incantation over the label', () => {
        const result = map({ rows: [row({ label: 'Berserk forte', incantation: 'exori gran' })] });

        expect(result.rotation[0]?.spellId).toBe(2);
      });

      it('falls back to the label when the incantation is unknown', () => {
        const result = map({ rows: [row({ label: 'Groundshaker', incantation: 'exori nada' })] });

        expect(result.rotation[0]?.spellId).toBe(4);
      });

      it('resolves the Classificador "Name (incantation)" label by its incantation', () => {
        const result = map({ rows: [row({ label: 'Berserk forte (exori gran)' })] });

        expect(result.rotation[0]?.spellId).toBe(2);
      });

      it('resolves a "Name (unknown words)" label by the name alone', () => {
        const result = map({ rows: [row({ label: 'Groundshaker (exori nada)' })] });

        expect(result.rotation[0]?.spellId).toBe(4);
      });

      it('skips aliases whose spell is missing from the catalog', () => {
        const partialCatalog = { ...catalog, spells: catalog.spells.filter((spell) => spell.id !== 2) };

        const result = mapMeasuredRows({ catalog: partialCatalog, huntType: HuntType.Area, rows: [row({ label: 'exori gran' })] });

        expect(result.unmodeled.map((entry) => entry.label)).toEqual(['exori gran']);
      });

      it.each(['Holy Flash', 'Lesser Front Sweep', 'Curse'])('sends "%s" to unmodeled instead of guessing', (label) => {
        const result = map({ rows: [row({ label, turns: 25, hitsMean: 3 })] });

        expect(result.rotation).toEqual([]);
        expect(result.unmodeled).toEqual([expect.objectContaining({ label, turns: 25, hitsMean: 3 })]);
        expect(warningCodes(result.warnings)).toEqual([WarningCode.UnmodeledSpell]);
      });
    });

    describe('single-part spells', () => {
      it('uses the row average, the turns as ratio and the uptime', () => {
        const result = map({ rows: [row({ label: 'Great Fire Wave', turns: 80, turnsPct: 40, hitsMean: 6.47 })] });

        expect(result.rotation).toEqual([
          {
            spellId: 22,
            baseSpellId: 22,
            name: 'Great Fire Wave',
            ratio: 80,
            turns: 80,
            uptimePct: 40,
            confidence: Confidence.Medium,
            creaturesHit: 6.47,
            derivation: MeasuredDerivation.Row,
            warnings: [],
          },
        ]);
        expect(result.suggestedRotation).toEqual([{ spell: 22, creaturesHit: 6.47, ratio: 80, creaturesHitFrom: CreaturesHitSource.Measured }]);
      });

      it('notes that the Classificador labels the Fireball rune as Great Fireball', () => {
        const result = map({ rows: [row({ label: 'Great Fireball' })] });

        expect(result.rotation[0]?.note).toContain('id 79');
      });

      it('notes that Chained Penance counts each bounce as a target', () => {
        const result = map({ rows: [row({ label: 'Chained Penance' })] });

        expect(result.rotation[0]?.note).toContain('salto');
      });

      it('ignores sub-lines on a spell that has no parts', () => {
        const result = map({ rows: [row({ label: 'Berserk', hitsMean: 5.99, tiers: [tier(MeasuredTierKind.Base, 1)] })] });

        expect(result.rotation[0]?.creaturesHit).toBe(5.99);
      });
    });

    describe('auto-attack', () => {
      it('reports the auto-attack apart from the rotation', () => {
        const result = map({ rows: [row({ label: 'Auto ataque', kind: MeasuredRowKind.AutoAttack, turns: 150, turnsPct: 72.1, hitsMean: 1 })] });

        expect(result.rotation).toEqual([]);
        expect(result.autoAttack).toEqual({ spellId: 1, creaturesHit: 1, turns: 150, uptimePct: 72.1, confidence: Confidence.Medium });
      });

      it('recognizes the auto-attack by alias when the kind is not set', () => {
        const result = map({ rows: [row({ label: 'aa', turns: 10 })] });

        expect(result.autoAttack).toMatchObject({ spellId: 1, turns: 10 });
      });

      it('needs a paladin-sized sample for a paladin auto-attack', () => {
        const result = map({ rows: [row({ label: 'Auto attack', kind: MeasuredRowKind.AutoAttack, turns: 100, hitsMean: 1 })], vocation: 'paladin' });

        expect(result.autoAttack?.confidence).toBe(Confidence.Low);
      });

      it('treats an auto-attack above one target as area ammo', () => {
        const result = map({ rows: [row({ label: 'Auto attack', kind: MeasuredRowKind.AutoAttack, turns: 100, hitsMean: 5.2 })] });

        expect(result.autoAttack?.confidence).toBe(Confidence.Low);
      });
    });

    describe('confidence (PLANO §12.4)', () => {
      it.each([
        [26, 1, Confidence.Low],
        [27, undefined, Confidence.Medium],
        [70, 0.94, Confidence.Medium],
        [70, 0.95, Confidence.High],
      ])('rates %i casts with coverage %s as %s', (turns, coverage, confidence) => {
        const result = map({ rows: [row({ label: 'Berserk', turns })], ...(coverage === undefined ? {} : { coverage }) });

        expect(result.rotation[0]?.confidence).toBe(confidence);
      });

      it('uses the large-area thresholds for spells without a listed group', () => {
        const result = map({ rows: [row({ label: "Hell's Core", turns: 29 })] });

        expect(result.rotation[0]?.confidence).toBe(Confidence.Low);
      });
    });

    describe('Death Echo (D1, D1b)', () => {
      it('collapses both blasts with (P + 0.5·E) / 1.5 and never uses the parent row', () => {
        const rows = [
          row({ label: 'Death Echo', turns: 140, hitsMean: 17.857, tiers: [tier(MeasuredTierKind.Primary, 9.143), tier(MeasuredTierKind.Echo, 8.714)] }),
        ];

        const result = map({ rows });

        expect(result.rotation).toEqual([
          expect.objectContaining({ spellId: 85, creaturesHit: 9, derivation: MeasuredDerivation.DeathEcho, confidence: Confidence.Medium }),
        ]);
        expect(warningCodes(result.rotation[0]?.warnings ?? [])).toEqual([WarningCode.MultistageUnprovenHits]);
        expect(result.suggestedRotation).toEqual([{ spell: 85, creaturesHit: 9, ratio: 140, creaturesHitFrom: CreaturesHitSource.Measured }]);
      });

      it('asks for the sub-lines instead of using the parent row', () => {
        const result = map({ rows: [row({ label: 'Death Echo', hitsMean: 17.857 })] });

        expect(result.rotation).toEqual([]);
        expect(result.suggestedRotation).toEqual([]);
        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BundleNoSublines]);
        expect(warningCodes(result.warnings)).toEqual([WarningCode.BundleNoSublines]);
      });
    });

    describe("Executioner's Throw (D2, D6, D7)", () => {
      const execTiers = (multiplier?: number): MeasuredTier[] => [
        tier(MeasuredTierKind.Base, 0.63),
        tier(MeasuredTierKind.Bonus, 2.5, multiplier === undefined ? {} : { multiplier }),
      ];

      it.each([
        [2, 7],
        [2.25, 8],
        [2.5, 9],
      ])('maps the table multiplier ×%s to the red HP part %i', (multiplier, partId) => {
        const result = map({ rows: [row({ label: "Executioner's Throw", turns: 16, tiers: execTiers(multiplier) })] });

        expect(result.rotation.map((entry) => [entry.spellId, entry.part, entry.creaturesHit, entry.ratio])).toEqual([
          [6, 'No bonus', 0.63, 16],
          [partId, 'Red HP', 2.5, 16],
        ]);
        expect(result.suggestedRotation).toEqual([
          { spell: 6, stage: partId - 6, creaturesHitByPart: { 'No bonus': 0.63, 'Red HP': 2.5 }, ratio: 16, creaturesHitFrom: CreaturesHitSource.Measured },
        ]);
      });

      it('warns that overkill counts as red HP only on the bonus part', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", tiers: execTiers(2.25) })] });

        expect(result.rotation.map((entry) => warningCodes(entry.warnings))).toEqual([[], [WarningCode.ExecOverkillRule]]);
      });

      it('lets the player-confirmed multiplier win and notes the conflict', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", tiers: execTiers(2.25) })], assume: { execThrowMultiplier: 2.5 } });

        expect(result.rotation[1]).toMatchObject({ spellId: 9, stage: 3, note: expect.stringContaining('×2.5') });
      });

      it('uses the confirmed multiplier when the table shows none', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", tiers: execTiers() })], assume: { execThrowMultiplier: 2 } });

        expect(result.rotation[1]).toMatchObject({ spellId: 7, stage: 1 });
        expect(result.rotation[1]?.note).toBeUndefined();
      });

      it.each([undefined, 2.1])('asks for the multiplier when it is %s', (multiplier) => {
        const result = map({ rows: [row({ label: "Executioner's Throw", tiers: execTiers(multiplier) })] });

        expect(result.rotation[1]).toMatchObject({ spellId: null, name: "Executioner's Throw (Red HP)", part: 'Red HP' });
        expect(result.rotation[1]?.stage).toBeUndefined();
        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.ExecMultUnknown]);
        expect(result.questions[0]?.text).toContain('×2,25');
      });

      it('keeps the total and asks how many targets had red HP when sub-lines are missing', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", turns: 16, hitsMean: 3.13 })], assume: { execThrowMultiplier: 2.25 } });

        expect(result.rotation).toEqual([
          expect.objectContaining({ spellId: 6, name: "Executioner's Throw", stage: 2, creaturesHit: 3.13, derivation: MeasuredDerivation.Row }),
        ]);
        expect(result.rotation[0]?.part).toBeUndefined();
        expect(warningCodes(result.rotation[0]?.warnings ?? [])).toEqual([WarningCode.BundleNoSublines]);
        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BundleNoSublines]);
        expect(result.questions[0]?.text).toContain('HP vermelho');
        expect(result.suggestedRotation).toEqual([{ spell: 6, stage: 2, creaturesHit: 3.13, ratio: 16, creaturesHitFrom: CreaturesHitSource.Measured }]);
      });

      it('suggests a rotation whose base part gets both groups when the multiplier is unknown', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", turns: 16, tiers: execTiers() })] });

        const normalized = normalizeBuild({
          build: { stats: { vocation: 'knight' }, rotation: result.suggestedRotation },
          catalog,
          creaturesHitDefaults: CreaturesHitDefaultsMode.None,
          estimate: () => [],
        });

        expect(normalized.isValid && normalized.request.rotation).toEqual([{ id: 6, targets: 3.13, ratio: 16 }]);
        expect(normalized.isValid && normalized.rows[0]?.source).toBe(CreaturesHitSource.Measured);
      });

      it('treats a row with only one of the two sub-lines as having none', () => {
        const result = map({ rows: [row({ label: "Executioner's Throw", tiers: [tier(MeasuredTierKind.Base, 0.63)] })] });

        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BundleNoSublines, MeasuredQuestionCode.ExecMultUnknown]);
        expect(result.suggestedRotation[0]?.stage).toBeUndefined();
      });
    });

    describe('bursts', () => {
      it.each([
        [1.2, 43],
        [1.4, 44],
        [1.6, 45],
      ])('maps the green HP multiplier ×%s to part %i', (multiplier, partId) => {
        const rows = [row({ label: 'Terra Burst', tiers: [tier(MeasuredTierKind.Base, 3.1), tier(MeasuredTierKind.Bonus, 5.84, { multiplier })] })];

        const result = map({ rows });

        expect(result.rotation.map((entry) => [entry.spellId, entry.part])).toEqual([
          [42, 'No bonus'],
          [partId, 'Green HP'],
        ]);
      });

      it('asks for the stage when the table shows no multiplier', () => {
        const rows = [row({ label: 'Ice Burst', tiers: [tier(MeasuredTierKind.Base, 3.85), tier(MeasuredTierKind.Bonus, 5.63)] })];

        const result = map({ rows });

        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BundleStageUnknown]);
        expect(result.questions[0]?.text).toContain('HP verde');
      });
    });

    describe('beams (D8)', () => {
      const beamTiers = (fraction?: number): MeasuredTier[] => [
        tier(MeasuredTierKind.Central, 2.41),
        tier(MeasuredTierKind.Side, 5.48, fraction === undefined ? {} : { multiplier: fraction }),
      ];

      it.each([
        [0.25, 91],
        [0.4, 92],
        [0.7, 93],
      ])('maps the side fraction ×%s to the Great Death Beam side part %i', (fraction, partId) => {
        const result = map({ rows: [row({ label: 'Great Death Beam', tiers: beamTiers(fraction) })] });

        expect(result.rotation.map((entry) => [entry.spellId, entry.part, entry.creaturesHit])).toEqual([
          [26, 'Central', 2.41],
          [partId, 'Sides', 5.48],
        ]);
        expect(result.rotation.map((entry) => warningCodes(entry.warnings))).toEqual([
          [WarningCode.BeamMasteryCountingOpen],
          [WarningCode.BeamMasteryCountingOpen],
        ]);
      });

      it('prefers the confirmed Beam Mastery stage', () => {
        const result = map({ rows: [row({ label: 'Great Energy Beam', tiers: beamTiers(0.25) })], assume: { beamMasteryStage: 2 } });

        expect(result.rotation[1]).toMatchObject({ spellId: 95, stage: 2 });
      });

      it.each([{ beamMasteryStage: 2 as const }, undefined])('leaves a beam row without sub-lines out of the suggestion (assume %o)', (assume) => {
        const result = map({ rows: [row({ label: 'Great Death Beam', turns: 30, hitsMean: 7.9 })], ...(assume ? { assume } : {}) });

        expect(result.rotation).toEqual([expect.objectContaining({ spellId: 26, creaturesHit: 7.9, derivation: MeasuredDerivation.Row })]);
        expect(result.suggestedRotation).toEqual([]);
        expect(result.questions[0]).toEqual(
          expect.objectContaining({ code: MeasuredQuestionCode.BundleNoSublines, text: expect.stringContaining('ficou fora da suggestedRotation') }),
        );
        expect(result.questions[0]?.text).not.toContain('fração medida.');
      });

      it('asks for the Beam Mastery stage when unknown', () => {
        const result = map({ rows: [row({ label: 'Energy Beam', tiers: beamTiers() })] });

        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BeamStageUnknown]);
        expect(result.questions[0]?.text).toContain('Energy Beam');
      });
    });

    describe('Spiritual Outburst', () => {
      it('maps the delayed blast to the repeat part of its stage', () => {
        const rows = [row({ label: 'Spiritual Outburst', tiers: [tier(MeasuredTierKind.Primary, 6.4), tier(MeasuredTierKind.Echo, 4.8, { stage: 3 })] })];

        const result = map({ rows });

        expect(result.rotation.map((entry) => [entry.spellId, entry.part, entry.stage])).toEqual([
          [59, 'Primary', undefined],
          [62, 'Repeat', 3],
        ]);
        expect(warningCodes(result.warnings)).toContain(WarningCode.MultistageUnprovenHits);
      });

      it('asks for the stage when the delayed blast has none', () => {
        const rows = [row({ label: 'Spiritual Outburst', tiers: [tier(MeasuredTierKind.Primary, 6.4), tier(MeasuredTierKind.Echo, 4.8)] })];

        const result = map({ rows });

        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.BundleStageUnknown]);
      });
    });

    describe('Divine Grenade', () => {
      it('uses the confirmed stage', () => {
        const result = map({ rows: [row({ label: 'Divine Grenade', kind: MeasuredRowKind.Grenade, turns: 40, hitsMean: 8.4 })], assume: { grenadeStage: 2 } });

        expect(result.rotation[0]).toMatchObject({ spellId: 15, baseSpellId: 14, name: 'Divine Grenade (Stage 2)', stage: 2, creaturesHit: 8.4 });
        expect(result.suggestedRotation).toEqual([{ spell: 14, stage: 2, creaturesHit: 8.4, ratio: 40, creaturesHitFrom: CreaturesHitSource.Measured }]);
        expect(result.questions).toEqual([]);
      });

      it('asks for the stage and leaves the part id open', () => {
        const result = map({ rows: [row({ label: 'Divine Grenade', kind: MeasuredRowKind.Grenade })] });

        expect(result.rotation[0]).toMatchObject({ spellId: null, baseSpellId: 14, name: 'Divine Grenade' });
        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.GrenadeStageUnknown]);
      });
    });

    describe('context', () => {
      it('asks for the hunt type when it is missing', () => {
        const result = mapMeasuredRows({ catalog, rows: [row({ label: 'Berserk' })] });

        expect(questionCodes(result)).toEqual([MeasuredQuestionCode.HuntTypeUnknown]);
        expect(result.huntType).toBeUndefined();
      });

      it('echoes the hunt type and the coverage', () => {
        const result = map({ rows: [row({ label: 'Berserk' })], huntType: HuntType.Boss, coverage: 0.9 });

        expect(result).toMatchObject({ huntType: HuntType.Boss, coverage: 0.9, gravSanAdjusted: false });
      });

      it('flags the grav san adjusted column without using it (D9)', () => {
        const result = map({ rows: [row({ label: 'Divine Caldera', hitsMean: 7.9 })], hasGravSanAdjustedColumn: true });

        expect(result.gravSanAdjusted).toBe(true);
        expect(result.rotation[0]?.creaturesHit).toBe(7.9);
        expect(warningCodes(result.warnings)).toContain(WarningCode.UnmodeledMechanics);
      });

      it('warns once that zero-hit casts are excluded (D3) and dedupes repeated codes', () => {
        const rows = [
          row({ label: 'Great Death Beam', tiers: [tier(MeasuredTierKind.Central, 2), tier(MeasuredTierKind.Side, 5, { multiplier: 0.7 })] }),
          row({ label: 'Energy Beam', tiers: [tier(MeasuredTierKind.Central, 2), tier(MeasuredTierKind.Side, 4, { multiplier: 0.7 })] }),
        ];

        const result = map({ rows });

        expect(warningCodes(result.warnings)).toEqual([WarningCode.ZeroHitCastsExcluded, WarningCode.BeamMasteryCountingOpen]);
      });

      it('returns no warning for an empty measurement', () => {
        const result = map({ rows: [] });

        expect(result).toMatchObject({ rotation: [], suggestedRotation: [], unmodeled: [], questions: [], warnings: [] });
        expect(result.autoAttack).toBeUndefined();
      });
    });
  });
});
