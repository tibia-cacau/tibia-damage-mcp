import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadGoldenCalls, type GoldenCall } from '../../test/helpers/fake-damage-engine.js';
import { Confidence, CreaturesHitSource } from '../models/creatures-hit.models.js';
import type { DamageRequest, DamageResponse } from '../models/damage-api.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { buildRowsFromRequest, type NormalizedRotationRow } from './build-normalizer.js';
import { computeRowWeights, interpretResult, UNMODELED_MECHANICS_MESSAGE } from './result-interpreter.js';

const catalog = loadFixtureCatalog();
const goldenCalls = loadGoldenCalls();
/** Charms whose damage is NOT inside `effective.avg` (everything except Low Blow and Savage Blow). */
const CRIT_CHARM_IDS = new Set([1, 2]);
const DPT_TOLERANCE = 0.005;

function row(overrides: Partial<NormalizedRotationRow> & Pick<NormalizedRotationRow, 'spellId'>): NormalizedRotationRow {
  return {
    name: `Spell ${overrides.spellId}`,
    creaturesHit: 1,
    source: CreaturesHitSource.User,
    confidence: Confidence.Medium,
    sourceDetail: 'informado pelo jogador',
    ratio: 1,
    isExtra: false,
    turnCooldown: 1,
    ...overrides,
  };
}

function response(params: {
  readonly spells: readonly { readonly id: number; readonly avg: number }[];
  readonly damagePerTurn: number;
  readonly damageFromCharms?: number;
}): DamageResponse {
  return {
    summary: { effectiveDamagePerTurn: params.damagePerTurn, effectiveDamagePerHit: 100, damageFromCharms: params.damageFromCharms ?? 0 },
    spells: params.spells.map((spell) => ({
      id: spell.id,
      name: `API ${spell.id}`,
      raw: { min: spell.avg - 1, avg: spell.avg, max: spell.avg + 1 },
      effective: { avg: spell.avg },
    })),
  };
}

const EMPTY_REQUEST: DamageRequest = { stats: { vocation: 'knight' } };

function interpretGolden(call: GoldenCall): ReturnType<typeof interpretResult> {
  const rows = buildRowsFromRequest({ request: call.request, catalog, sourceDetail: 'golden' });
  return interpretResult({ response: call.response, rows, request: call.request });
}

function hasOnlyNonCritCharms(call: GoldenCall): boolean {
  return (call.request.targets ?? []).every((target) => target.charmId === undefined || !CRIT_CHARM_IDS.has(target.charmId));
}

describe('result-interpreter', () => {
  describe('computeRowWeights', () => {
    it('weights spells by ratio over Σ ratio·turnCooldown and the auto-attack by Σ ratio over the same sum', () => {
      const rows = [
        row({ spellId: 1, ratio: 7 }),
        row({ spellId: 21, ratio: 8 }),
        row({ spellId: 23, ratio: 2, turnCooldown: 2 }),
        row({ spellId: 93, ratio: 8, isExtra: true }),
      ];

      const weights = computeRowWeights(rows);

      expect(weights).toEqual([10 / 12, 8 / 12, 2 / 12, 8 / 12]);
    });

    it('gives the auto-attack weight 1 and spells 0 when no spell is cast', () => {
      const weights = computeRowWeights([row({ spellId: 1 }), row({ spellId: 91, isExtra: true })]);

      expect(weights).toEqual([1, 0]);
    });
  });

  describe('interpretResult', () => {
    describe('golden calls', () => {
      it.each(goldenCalls.map((call) => ({ name: `link ${call.link} build ${call.build}`, call })))(
        'attributes no more than the DPT and leaves at most the charm damage unattributed ($name)',
        ({ call }) => {
          const result = interpretGolden(call);

          const attributed = result.rotation.reduce((sum, item) => sum + item.dptContribution, 0);
          const dpt = call.response.summary.effectiveDamagePerTurn;
          expect(attributed).toBeLessThanOrEqual(dpt * (1 + DPT_TOLERANCE));
          expect(result.unattributedDpt).toBeLessThanOrEqual(call.response.summary.damageFromCharms * (1 + DPT_TOLERANCE) + 1);
          expect(result.unattributedDpt).toBeCloseTo(dpt - attributed, 1);
        },
      );

      it.each(goldenCalls.filter(hasOnlyNonCritCharms).map((call) => ({ name: `link ${call.link} build ${call.build}`, call })))(
        'matches Σ effective·creaturesHit·weight + damageFromCharms ≈ DPT within 0.5% when no Low/Savage Blow is used ($name)',
        ({ call }) => {
          const result = interpretGolden(call);

          const attributed = result.rotation.reduce((sum, item) => sum + item.dptContribution, 0);
          const dpt = call.response.summary.effectiveDamagePerTurn;
          expect(Math.abs(attributed + call.response.summary.damageFromCharms - dpt) / dpt).toBeLessThan(DPT_TOLERANCE);
        },
      );

      it('puts only links 2 and 3 in the exact-identity group (no Low Blow or Savage Blow)', () => {
        const links = goldenCalls.filter(hasOnlyNonCritCharms).map((call) => call.link);

        expect([...new Set(links)]).toEqual([2, 3]);
      });

      it('computes per-cast damage and shares for link 2 build A', () => {
        const call = goldenCalls.find((item) => item.link === 2 && item.build === 'A');
        if (!call) {
          throw new Error('missing golden call');
        }

        const result = interpretGolden(call);

        const fierce = result.rotation.find((item) => item.spellId === 2);
        expect(fierce).toEqual(
          expect.objectContaining({
            name: 'Fierce Berserk',
            creaturesHit: 6,
            effectivePerTarget: 1275.04468,
            effectivePerCast: 7650.27,
            raw: { min: 879, avg: 1110, max: 1341 },
          }),
        );
        expect(fierce?.approxShareOfDpt).toBeCloseTo((1275.04468 * 6 * (10 / 30)) / 6947.41097, 3);
        expect(result.rotation.find((item) => item.spellId === 7)).toEqual(expect.objectContaining({ part: 'Red HP', isExtra: true, dptContribution: 0 }));
      });
    });

    it('returns the API summary unchanged', () => {
      const result = interpretResult({ response: response({ spells: [], damagePerTurn: 50, damageFromCharms: 0 }), rows: [], request: EMPTY_REQUEST });

      expect(result.summary).toEqual({ damagePerTurn: 50, damagePerHit: 100, damageFromCharms: 0 });
      expect(result.unattributedDpt).toBe(50);
    });

    it('adds the unmodeled-mechanics warning once and the charm warning when charms deal damage', () => {
      const result = interpretResult({
        response: response({ spells: [{ id: 2, avg: 100 }], damagePerTurn: 120, damageFromCharms: 20 }),
        rows: [row({ spellId: 2 })],
        request: EMPTY_REQUEST,
      });

      expect(result.warnings).toEqual([
        expect.objectContaining({ code: WarningCode.ElementalCharmUnattributed, message: expect.stringContaining('20') }),
        { code: WarningCode.UnmodeledMechanics, message: UNMODELED_MECHANICS_MESSAGE },
      ]);
      expect(result.unattributedDpt).toBe(20);
    });

    it('reports rows the engine did not return as zero damage with a warning', () => {
      const result = interpretResult({
        response: response({ spells: [], damagePerTurn: 0 }),
        rows: [row({ spellId: 4242, name: 'Mystery', part: 'Sides', range: { low: 1, high: 2, basis: 'spawns' } })],
        request: EMPTY_REQUEST,
      });

      expect(result.rotation).toEqual([
        expect.objectContaining({
          name: 'Mystery',
          part: 'Sides',
          range: { low: 1, high: 2, basis: 'spawns' },
          raw: { min: null, avg: 0, max: null },
          effectivePerTarget: 0,
          effectivePerCast: 0,
          approxShareOfDpt: 0,
        }),
      ]);
      expect(result.warnings).toEqual([
        expect.objectContaining({ code: WarningCode.UnmodeledSpell, message: expect.stringContaining('Mystery') }),
        expect.objectContaining({ code: WarningCode.UnmodeledMechanics }),
      ]);
    });

    it('omits part and range when the row has none', () => {
      const result = interpretResult({
        response: response({ spells: [{ id: 2, avg: 10 }], damagePerTurn: 10 }),
        rows: [row({ spellId: 2 })],
        request: EMPTY_REQUEST,
      });

      expect(result.rotation[0]).not.toHaveProperty('part');
      expect(result.rotation[0]).not.toHaveProperty('range');
      expect(result.rotation[0]?.approxShareOfDpt).toBe(1);
    });
  });
});
