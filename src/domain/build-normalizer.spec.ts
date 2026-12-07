import { fromAny } from '@total-typescript/shoehorn';
import { describe, expect, it, vi } from 'vitest';
import {
  GOLDEN_LINK_1_A,
  GOLDEN_LINK_2_A,
  GOLDEN_LINK_3_A,
  GOLDEN_LINK_4_A,
} from '../../test/fixtures/build-inputs/golden-build-inputs.js';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import type { BuildInput, RotationInput } from '../models/build-input.models.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import {
  Confidence,
  CreaturesHitDefaultsMode,
  CreaturesHitSource,
  HuntType,
  PartyMode,
  type CreaturesHitEstimate,
  type EstimateCreaturesHitFn,
} from '../models/creatures-hit.models.js';
import type { MetaCatalog, MetaSpell } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import {
  bonusPartOf,
  BuildQuestionCode,
  buildRowsFromRequest,
  findInvalidRequestNumbers,
  hasFocusMasteryPerk,
  isClassificadorUsed,
  normalizeBuild,
  partLabel,
  resolveTurnCooldown,
  SHARE_LINK_SOURCE_DETAIL,
  type NormalizeBuildResult,
  type NormalizedBuild,
  type NormalizedRotationRow,
  type BuildValidationFailure,
} from './build-normalizer.js';

const catalog = loadFixtureCatalog();

const KNIGHT_STATS = { vocation: 'knight', level: 500, skill: 120, magicLevel: 10 } as const;
const SORCERER_STATS = { vocation: 'sorcerer', level: 500, magicLevel: 100 } as const;
const CREATURE_MIX = [{ creature: 'Crypt Fiend' }] as const;

function noEstimates(): readonly CreaturesHitEstimate[] {
  return [];
}

function estimateFor(spellId: number, overrides: Partial<CreaturesHitEstimate> = {}): CreaturesHitEstimate {
  return {
    spellId,
    spellName: `Spell ${spellId}`,
    creaturesHit: 5.5,
    source: CreaturesHitSource.Default,
    confidence: Confidence.Medium,
    sourceDetail: 'estudo Porfz (porfz-study-2026-09)',
    ...overrides,
  };
}

function normalize(params: {
  readonly build: BuildInput;
  readonly mode?: CreaturesHitDefaultsMode;
  readonly estimate?: EstimateCreaturesHitFn;
  readonly catalog?: MetaCatalog;
}): NormalizeBuildResult {
  return normalizeBuild({
    build: params.build,
    catalog: params.catalog ?? catalog,
    creaturesHitDefaults: params.mode ?? CreaturesHitDefaultsMode.Estimate,
    estimate: params.estimate ?? noEstimates,
  });
}

function expectValid(result: NormalizeBuildResult): NormalizedBuild {
  if (!result.isValid) {
    throw new Error(`expected a valid build, got ${JSON.stringify(result.errors)}`);
  }
  return result;
}

function expectInvalid(result: NormalizeBuildResult): BuildValidationFailure {
  if (result.isValid) {
    throw new Error('expected an invalid build');
  }
  return result;
}

function knightWith(rotation: readonly RotationInput[], extra: Partial<BuildInput> = {}): BuildInput {
  return { stats: KNIGHT_STATS, creatureMix: CREATURE_MIX, rotation, ...extra };
}

function sorcererWith(rotation: readonly RotationInput[]): BuildInput {
  return { stats: SORCERER_STATS, creatureMix: CREATURE_MIX, rotation };
}

function spellById(id: number): MetaSpell {
  const spell = catalog.spells.find((item) => item.id === id);
  if (!spell) {
    throw new Error(`missing spell ${id}`);
  }
  return spell;
}

function withoutTargetsLabel(spell: MetaSpell): MetaSpell {
  const { targetsLabel: _removed, ...rest } = spell;
  return rest;
}

/** Catalog whose bundle parts have no `targetsLabel`, to check the fallback to spell names. */
const unlabelledCatalog: MetaCatalog = { ...catalog, spells: catalog.spells.map(withoutTargetsLabel) };

function goldenRequest(link: number): unknown {
  return loadGoldenCalls().find((call) => call.link === link && call.build === 'A')?.request;
}

/**
 * The calculator UI sends a repeated perk once per source and the engine compounds them; the
 * normalizer sums them as the TibiaTools guide asks. Every repeated perk of the golden links is a percent perk.
 */
function withSummedDuplicatePerks(request: unknown): unknown {
  const golden = fromAny<DamageRequest, unknown>(request);
  const valueById = new Map<number, number>();
  for (const perk of golden.perks ?? []) {
    valueById.set(perk.id, (valueById.get(perk.id) ?? 0) + perk.value);
  }
  return { ...golden, perks: [...valueById].map(([id, value]) => ({ id, value })) };
}

describe('build-normalizer', () => {
  describe('normalizeBuild', () => {
    describe('golden share links', () => {
      it.each([
        { link: 1, build: GOLDEN_LINK_1_A },
        { link: 2, build: GOLDEN_LINK_2_A },
        { link: 3, build: GOLDEN_LINK_3_A },
        { link: 4, build: GOLDEN_LINK_4_A },
      ])('builds exactly the golden request of link $link (build A)', ({ link, build }) => {
        const result = expectValid(normalize({ build }));

        const expected = withSummedDuplicatePerks(goldenRequest(link));
        expect(result.request).toEqual(expected);
        expect(JSON.stringify(result.request)).toBe(JSON.stringify(expected));
      });

      it('expands Executioner\'s Throw stage 1 into ids 7 and 6 with the same ratio', () => {
        const result = expectValid(normalize({ build: GOLDEN_LINK_2_A }));

        const exec = result.rows.filter((row) => row.spellId === 7 || row.spellId === 6);
        expect(exec).toEqual([
          expect.objectContaining({ spellId: 7, part: 'Red HP', creaturesHit: 0, ratio: 1, isExtra: true, source: CreaturesHitSource.User }),
          expect.objectContaining({ spellId: 6, part: 'No bonus', creaturesHit: 3, ratio: 1, isExtra: false, source: CreaturesHitSource.User }),
        ]);
      });

      it('sums a repeated percent perk into one entry, as the TibiaTools guide asks, and warns', () => {
        const result = expectValid(normalize({ build: GOLDEN_LINK_2_A }));

        expect(result.request.perks?.filter((perk) => perk.id === 51)).toEqual([{ id: 51, value: 24.5 }]);
        expect(result.warnings).toEqual([
          expect.objectContaining({ code: WarningCode.DuplicatePerksMerged, message: expect.stringContaining('Groundshaker base damage') }),
        ]);
      });

      it('resets the turn cooldown of spells to 1 when Focus Mastery is present', () => {
        const result = expectValid(normalize({ build: GOLDEN_LINK_1_A }));

        expect(result.rows.find((row) => row.spellId === 23)?.turnCooldown).toBe(1);
      });

      it('returns no warnings or questions for a complete build', () => {
        const result = expectValid(normalize({ build: GOLDEN_LINK_4_A }));

        expect(result.warnings).toEqual([]);
        expect(result.questions).toEqual([]);
      });
    });

    describe('stats', () => {
      it('maps imbuement tiers to the API imbuement value', () => {
        const build: BuildInput = {
          stats: { vocation: 'knight', imbuementElement: 'fire', imbuementTier: 2, hitPoints: 100 },
          creatureMix: CREATURE_MIX,
        };

        const result = expectValid(normalize({ build }));

        expect(result.request.stats).toEqual({ vocation: 'knight', imbuementElement: 'fire', imbuementValue: 0.25, hitPoints: 100 });
        expect(Object.keys(result.request.stats)).toEqual(['vocation', 'imbuementElement', 'imbuementValue', 'hitPoints']);
      });

      it('omits weapon and stanceIds and sends empty lists when nothing is given', () => {
        const result = expectValid(normalize({ build: { stats: { vocation: 'druid' } } }));

        expect(result.request).toEqual({ stats: { vocation: 'druid' }, perks: [], rotation: [], targets: [] });
      });

      it('rejects an unknown vocation', () => {
        const build = fromAny<BuildInput, unknown>({ stats: { vocation: 'necromancer' } });

        const result = expectInvalid(normalize({ build }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'stats.vocation' })]);
      });

      it.each([
        { label: 'negative', value: -1 },
        { label: 'infinite', value: Number.POSITIVE_INFINITY },
        { label: 'NaN', value: Number.NaN },
      ])('rejects a $label stat', ({ value }) => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight', level: value } } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'stats.level', message: expect.stringContaining('stats.level') })]);
      });

      it('rejects negative numbers in perks, rotation and creature mix in one pass', () => {
        const build: BuildInput = {
          stats: { vocation: 'knight' },
          perks: [{ perk: 1, value: -2 }],
          rotation: [{ spell: 2, creaturesHit: -3, ratio: -1, creaturesHitByPart: { Central: -1 } }],
          creatureMix: [{ creature: 140, killRatio: -1 }],
        };

        const result = expectInvalid(normalize({ build }));

        expect(result.errors.map((error) => error.field)).toEqual([
          'perks[0].value',
          'rotation[0].creaturesHit',
          'rotation[0].ratio',
          'rotation[0].creaturesHitByPart.Central',
          'creatureMix[0].killRatio',
        ]);
      });

      it('rejects an imbuement tier outside 1–3', () => {
        const build = fromAny<BuildInput, unknown>({ stats: { vocation: 'knight', imbuementTier: 4 } });

        const result = expectInvalid(normalize({ build }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'stats.imbuementTier' })]);
      });
    });

    describe('stances', () => {
      it('rejects a stance of another vocation', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight', stances: ['Master of Flames'] } } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'stats.stances[0]', message: expect.stringContaining('sorcerer') })]);
      });

      it('drops a stance the engine does not model, with a warning', () => {
        const result = expectValid(normalize({ build: { stats: { vocation: 'knight', stances: ['Blood Rage'] }, creatureMix: CREATURE_MIX } }));

        expect(result.request.stats.stanceIds).toBeUndefined();
        expect(result.warnings).toEqual([expect.objectContaining({ code: WarningCode.UnmodeledMechanics, message: expect.stringContaining('Blood Rage') })]);
      });

      it('reports unresolved stances with candidates', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'sorcerer', stances: ['Master of'] } } }));

        expect(result.errors[0]?.field).toBe('stats.stances[0]');
        expect(result.errors[0]?.candidates?.length).toBeGreaterThan(0);
        expect(result.errors[0]?.message).toContain('Você quis dizer');
      });
    });

    describe('weapon, ammo and shield', () => {
      it('rejects ammo or a shield without a weapon', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'paladin' }, ammo: 'Arrow' } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'weapon' })]);
      });

      it('rejects a weapon of another vocation', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'sorcerer' }, weapon: 'Moonsilver Axe' } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'weapon', message: expect.stringContaining('sorcerer') })]);
      });

      it('reports an unknown weapon without candidates', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, weapon: 999_999 } }));

        expect(result.errors).toEqual([{ field: 'weapon', message: 'Não encontrei a arma "999999".' }]);
      });

      it('rejects ammo of the wrong type', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'paladin' }, weapon: 'Sanguine Bow', ammo: 'Bolt' } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'ammo', message: expect.stringContaining('usa arrows') })]);
      });

      it('rejects ammo on a weapon that uses none', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, weapon: 'Moonsilver Axe', ammo: 'Arrow' } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'ammo', message: expect.stringContaining('não usa munição') })]);
      });

      it('reports unknown ammo and shields', () => {
        const build: BuildInput = { stats: { vocation: 'paladin' }, weapon: 'Sanguine Bow', ammo: 999_999, shield: 999_999 };

        const result = expectInvalid(normalize({ build }));

        expect(result.errors.map((error) => error.field)).toEqual(['ammo', 'shield']);
      });

      it('rejects a shield with a two-handed weapon', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, weapon: 'Grand Sanguine Razor', shield: 'Soulbastion' } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'shield', message: expect.stringContaining('duas mãos') })]);
      });
    });

    describe('perks', () => {
      it('keeps repeated staged perks as separate entries without warning', () => {
        const perks = [
          { perk: 'Combat Mastery', value: 1 },
          { perk: 'Combat Mastery', value: 2 },
        ];

        const result = expectValid(normalize({ build: { stats: { vocation: 'knight' }, creatureMix: CREATURE_MIX, perks } }));

        expect(result.request.perks.map((perk) => perk.value)).toEqual([1, 2]);
        expect(result.warnings).toEqual([]);
      });

      it('rounds the sum of repeated percent perks', () => {
        const perks = [
          { perk: 'Fierce Berserk base damage', value: 0.1 },
          { perk: 'Fierce Berserk base damage', value: 0.2 },
        ];

        const result = expectValid(normalize({ build: { stats: { vocation: 'knight' }, creatureMix: CREATURE_MIX, perks } }));

        expect(result.request.perks).toEqual([{ id: expect.any(Number), value: 0.3 }]);
      });

      it('rejects a perk of another vocation', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'sorcerer' }, perks: [{ perk: 'Fierce Berserk base damage', value: 5 }] } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'perks[0].perk' })]);
      });

      it('reports an unknown perk', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, perks: [{ perk: 999_999, value: 1 }] } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'perks[0].perk' })]);
      });

      it('rejects a Focus Mastery value that is not a spell of the vocation', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, perks: [{ perk: 'Focus mastery', value: 26 }] } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'perks[0].value', message: expect.stringContaining('id de uma magia') })]);
      });

      it('rejects a Focus Mastery value that is not a spell id', () => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, perks: [{ perk: 'Focus mastery', value: 999 }] } }));

        expect(result.errors[0]?.field).toBe('perks[0].value');
      });

      it.each([4, 1.5])('rejects a staged perk value of %s', (value) => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, perks: [{ perk: 'Combat Mastery', value }] } }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'perks[0].value', message: expect.stringContaining('estágio') })]);
      });
    });

    describe('rotation spells', () => {
      it('reports an unresolved spell with candidates', () => {
        const result = expectInvalid(normalize({ build: knightWith([{ spell: 'berserkk xyz' }]) }));

        expect(result.errors[0]).toEqual(expect.objectContaining({ field: 'rotation[0].spell', candidates: expect.any(Array) }));
      });

      it('rejects a spell of another vocation', () => {
        const result = expectInvalid(normalize({ build: knightWith([{ spell: 'exevo gran mas flam', creaturesHit: 5 }]) }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'rotation[0].spell', message: expect.stringContaining('knight') })]);
      });

      it('maps a non-selectable stage part to its base spell and stage', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 8, creaturesHitByPart: { 'Red HP': 2, 'No bonus': 1 } }]) }));

        expect(result.request.rotation).toEqual([
          { id: 8, targets: 2, ratio: 1 },
          { id: 6, targets: 1, ratio: 1 },
        ]);
      });

      it('rejects a stage that conflicts with the chosen stage part', () => {
        const result = expectInvalid(normalize({ build: knightWith([{ spell: 8, stage: 3, creaturesHit: 3 }]) }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'rotation[0].spell', message: expect.stringContaining('estágio 2') })]);
      });

      it('rejects spells that cannot be chosen (homing missiles)', () => {
        const result = expectInvalid(normalize({ build: knightWith([{ spell: 106, creaturesHit: 1 }]) }));

        expect(result.errors).toEqual([expect.objectContaining({ message: expect.stringContaining('não pode ser escolhida') })]);
      });

      it('rejects a stage on a spell without stages', () => {
        const result = expectInvalid(normalize({ build: knightWith([{ spell: 'exori gran', stage: 2, creaturesHit: 5 }]) }));

        expect(result.errors).toEqual([expect.objectContaining({ field: 'rotation[0].stage', message: '"Fierce Berserk" não tem estágio 2.' })]);
      });

      it('asks for the stage when a spell with a bonus part has none', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'exec', creaturesHit: 3 }]) }));

        expect(result.request.rotation).toEqual([{ id: 6, targets: 3, ratio: 1 }]);
        expect(result.questions).toEqual([expect.objectContaining({ code: BuildQuestionCode.StageNotInformed, text: expect.stringContaining('Red HP') })]);
      });

      it('expands beams in bundle order (central first)', () => {
        const result = expectValid(normalize({ build: sorcererWith([{ spell: 'gdb', stage: 1, creaturesHitByPart: { Central: 2.4, Sides: 5.5 } }]) }));

        expect(result.request.rotation).toEqual([
          { id: 26, targets: 2.4, ratio: 1 },
          { id: 91, targets: 5.5, ratio: 1 },
        ]);
      });
    });

    describe('creatures hit of bundles', () => {
      it('splits a single total by the measured fraction, warns and asks the real split', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'exori amp kor', stage: 2, creaturesHit: 4 }]) }));

        expect(result.request.rotation).toEqual([
          { id: 8, targets: 3.12, ratio: 1 },
          { id: 6, targets: 0.88, ratio: 1 },
        ]);
        expect(result.rows[0]).toEqual(expect.objectContaining({ confidence: Confidence.Medium, source: CreaturesHitSource.User }));
        expect(result.warnings).toEqual([
          expect.objectContaining({ code: WarningCode.BundleTargetsSplitAssumed, message: expect.stringContaining('78%') }),
        ]);
        expect(result.questions).toEqual([expect.objectContaining({ code: BuildQuestionCode.BundleSplit, text: expect.stringContaining('Red HP') })]);
      });

      it('fills the other part with the total minus the given part', () => {
        const result = expectValid(
          normalize({ build: knightWith([{ spell: 'exec', stage: 1, creaturesHit: 4, creaturesHitByPart: { 'Red HP': 2.5 } }]) }),
        );

        expect(result.request.rotation).toEqual([
          { id: 7, targets: 2.5, ratio: 1 },
          { id: 6, targets: 1.5, ratio: 1 },
        ]);
        expect(result.rows[1]?.sourceDetail).toBe('total informado menos as outras partes');
      });

      it('rejects a total smaller than the given parts', () => {
        const result = expectInvalid(
          normalize({ build: knightWith([{ spell: 'exec', stage: 1, creaturesHit: 1, creaturesHitByPart: { 'Red HP': 2.5 } }]) }),
        );

        expect(result.errors).toEqual([expect.objectContaining({ field: 'rotation[0].creaturesHit' })]);
      });

      it.each([
        { spell: 'gdb', labels: ['"Central"', '"Sides"'] },
        { spell: 'Spiritual Outburst', labels: ['"Primary"', '"Repeat"'] },
      ])('rejects a single total for $spell, whose parts hit different creatures and have no measured split', ({ spell, labels }) => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(noEstimates);
        const build: BuildInput = { stats: { vocation: spell === 'gdb' ? 'sorcerer' : 'monk' }, rotation: [{ spell, stage: 2, creaturesHit: 8 }] };

        const result = expectInvalid(normalize({ build, estimate }));

        expect(result.errors).toEqual([
          { field: 'rotation[0].creaturesHitByPart', message: expect.stringContaining(`${labels.join(' e ')} atingem grupos diferentes`) },
        ]);
        expect(result.errors[0]?.message).toContain('total (8)');
        expect(estimate).not.toHaveBeenCalled();
      });

      it('addresses parts by spell name when the data has no targetsLabel', () => {
        const build = sorcererWith([{ spell: 'gdb', stage: 2, creaturesHit: 2.4 }]);

        const result = expectInvalid(normalize({ build, catalog: unlabelledCatalog, mode: CreaturesHitDefaultsMode.One }));

        expect(result.errors[0]?.message).toContain('"Great Death Beam (Central)" e "Great Death Beam (Stage 2 Sides)"');
      });

      it('estimates a missing base part from every part of the staged entry, not as the no-stage total', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(() => [estimateFor(8, { creaturesHit: 2.5 }), estimateFor(6, { creaturesHit: 0.5 })]);

        const result = expectValid(normalize({ build: knightWith([{ spell: 'exec', stage: 2, creaturesHitByPart: { 'Red HP': 3 } }]), estimate }));

        expect(result.request.rotation).toEqual([
          { id: 8, targets: 3, ratio: 1 },
          { id: 6, targets: 0.5, ratio: 1 },
        ]);
        expect(estimate).toHaveBeenCalledWith(expect.objectContaining({ spellIds: [8, 6] }));
      });

      it('estimates the parts of each rotation entry separately', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(({ spellIds }) =>
          spellIds.length === 1 ? [estimateFor(6, { creaturesHit: 3.2 })] : [estimateFor(6, { creaturesHit: 0.5 })],
        );
        const rotation: RotationInput[] = [{ spell: 'exec' }, { spell: 'exec', stage: 2, creaturesHitByPart: { 'Red HP': 3 } }];

        const result = expectValid(normalize({ build: knightWith(rotation), estimate }));

        expect(result.request.rotation.map((entry) => entry.targets)).toEqual([3.2, 3, 0.5]);
        expect(estimate).toHaveBeenCalledTimes(2);
      });

      it('adds the disjoint base and bonus values when a split bundle has no stage', () => {
        const build = knightWith([{ spell: 6, creaturesHitByPart: { 'No bonus': 0.625, 'Red HP': 2.5 }, ratio: 16 }]);

        const result = expectValid(normalize({ build }));

        expect(result.request.rotation).toEqual([{ id: 6, targets: 3.125, ratio: 16 }]);
        expect(result.rows[0]?.sourceDetail).toContain('somadas as partes "No bonus" (0.625) e "Red HP" (2.5)');
        expect(result.questions).toEqual([expect.objectContaining({ code: BuildQuestionCode.StageNotInformed })]);
      });

      it('uses only the bonus value when a split bundle without stage has no base value', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 6, creaturesHitByPart: { 'Red HP': 2.5 } }]) }));

        expect(result.request.rotation).toEqual([{ id: 6, targets: 2.5, ratio: 1 }]);
      });

      it('prefers the total over the bonus part when a split bundle without stage has both', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 6, creaturesHit: 4, creaturesHitByPart: { 'Red HP': 2.5 } }]) }));

        expect(result.request.rotation).toEqual([{ id: 6, targets: 4, ratio: 1 }]);
        expect(result.rows[0]?.sourceDetail).toBe('informado pelo jogador');
      });

      it('keeps only the central value of a beam without stage', () => {
        const result = expectValid(normalize({ build: sorcererWith([{ spell: 'gdb', creaturesHitByPart: { Central: 2.4, Sides: 5.5 } }]) }));

        expect(result.request.rotation).toEqual([{ id: 26, targets: 2.4, ratio: 1 }]);
      });

      it('fills a bundle with no values at all from the estimator', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(() => [estimateFor(39, { creaturesHit: 5.6 }), estimateFor(38, { creaturesHit: 3.9 })]);
        const build: BuildInput = { stats: { vocation: 'druid' }, creatureMix: CREATURE_MIX, rotation: [{ spell: 'ice burst', stage: 1 }] };

        const result = expectValid(normalize({ build, estimate }));

        expect(result.request.rotation).toEqual([
          { id: 39, targets: 5.6, ratio: 1 },
          { id: 38, targets: 3.9, ratio: 1 },
        ]);
        expect(estimate).toHaveBeenCalledTimes(1);
      });
    });

    describe('measured creatures hit', () => {
      it('labels values from tibia_measure_creatures_hit as measured, so the Classificador is credited', () => {
        const build = knightWith([{ spell: 2, creaturesHit: 5.6, ratio: 67, creaturesHitFrom: CreaturesHitSource.Measured }]);

        const result = expectValid(normalize({ build }));

        expect(result.rows[0]).toEqual(
          expect.objectContaining({ source: CreaturesHitSource.Measured, sourceDetail: expect.stringContaining('Classificador'), confidence: Confidence.Medium }),
        );
        expect(isClassificadorUsed(result.rows)).toBe(true);
      });

      it('keeps the measured origin when a measured total is split or completed', () => {
        const rotation: RotationInput[] = [
          { spell: 'exec', stage: 2, creaturesHit: 4, creaturesHitFrom: CreaturesHitSource.Measured },
          { spell: 'exec', stage: 1, creaturesHit: 4, creaturesHitByPart: { 'Red HP': 2.5 }, creaturesHitFrom: CreaturesHitSource.Measured },
        ];

        const result = expectValid(normalize({ build: knightWith(rotation) }));

        expect(result.rows.map((row) => row.source)).toEqual(Array.from({ length: 4 }, () => CreaturesHitSource.Measured));
      });

      it('treats values marked as user as the player values', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 2, creaturesHit: 5.6, creaturesHitFrom: CreaturesHitSource.User }]) }));

        expect(result.rows[0]).toEqual(expect.objectContaining({ source: CreaturesHitSource.User, sourceDetail: 'informado pelo jogador' }));
        expect(isClassificadorUsed(result.rows)).toBe(false);
      });
    });

    describe('missing creatures hit', () => {
      it('uses the estimator and warns that defaults were used', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(() => [estimateFor(2, { creaturesHit: 5.6 })]);

        const result = normalizeBuild({
          build: knightWith([{ spell: 'exori gran' }]),
          catalog,
          creaturesHitDefaults: CreaturesHitDefaultsMode.Estimate,
          estimate,
          huntType: HuntType.Area,
          partyMode: PartyMode.Solo,
          spawn: 'Cobra Bastion',
        });

        expect(expectValid(result).request.rotation).toEqual([{ id: 2, targets: 5.6, ratio: 1 }]);
        expect(expectValid(result).warnings).toEqual([expect.objectContaining({ code: WarningCode.CreaturesHitDefaultUsed })]);
        expect(estimate).toHaveBeenCalledWith(
          expect.objectContaining({ huntType: HuntType.Area, partyMode: PartyMode.Solo, spawn: 'Cobra Bastion', catalog }),
        );
      });

      it('warns when the estimator itself falls back to 1', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(() => [
          estimateFor(2, { creaturesHit: 1, source: CreaturesHitSource.FallbackOne, confidence: Confidence.Low, sourceDetail: 'fallback' }),
        ]);

        const result = expectValid(normalize({ build: knightWith([{ spell: 'exori gran' }]), estimate }));

        expect(result.warnings).toEqual([expect.objectContaining({ code: WarningCode.CreaturesHitFallbackOne, message: expect.stringContaining('Fierce Berserk') })]);
      });

      it('falls back to 1 when the estimator has no value for the spell', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'exori gran' }]) }));

        expect(result.rows[0]).toEqual(
          expect.objectContaining({ creaturesHit: 1, source: CreaturesHitSource.FallbackOne, sourceDetail: 'sem estimativa disponível: 1 (padrão da API)' }),
        );
        expect(result.warnings.map((warning) => warning.code)).toEqual([WarningCode.CreaturesHitFallbackOne]);
      });

      it('uses 1 with a warning in mode "one" without calling the estimator', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(noEstimates);

        const result = expectValid(normalize({ build: knightWith([{ spell: 'exori gran' }]), mode: CreaturesHitDefaultsMode.One, estimate }));

        expect(result.rows[0]).toEqual(expect.objectContaining({ creaturesHit: 1, sourceDetail: 'sem valor informado: 1 (padrão da API)' }));
        expect(estimate).not.toHaveBeenCalled();
      });

      it('fails asking the player in mode "none"', () => {
        const build = knightWith([{ spell: 'exori gran' }, { spell: 'exec', stage: 1, creaturesHitByPart: { 'Red HP': 2 } }]);

        const result = expectInvalid(normalize({ build, mode: CreaturesHitDefaultsMode.None }));

        expect(result.errors).toEqual([
          expect.objectContaining({ field: 'rotation[0].creaturesHit', message: expect.stringContaining('Quantas criaturas o Fierce Berserk') }),
          expect.objectContaining({ field: 'rotation[1].creaturesHitByPart.No bonus', message: expect.stringContaining('parte "No bonus"') }),
        ]);
      });

      it('does not call the estimator when every value is known', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(noEstimates);

        normalize({ build: GOLDEN_LINK_2_A, estimate });

        expect(estimate).not.toHaveBeenCalled();
      });
    });

    describe('auto-attack', () => {
      it('uses 1 for melee auto-attack and notes an ignored player value', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'aa', creaturesHit: 4 }]) }));

        expect(result.rows[0]).toEqual(
          expect.objectContaining({ creaturesHit: 1, source: CreaturesHitSource.Default, sourceDetail: expect.stringContaining('valor informado 4 ignorado') }),
        );
        expect(result.warnings).toEqual([
          expect.objectContaining({ code: WarningCode.AutoAttackTargetsIgnored, message: expect.stringContaining('(4 criaturas) foi trocado por 1') }),
        ]);
      });

      it('warns a paladin without ammo that the auto-attack value was ignored', () => {
        const build: BuildInput = { stats: { vocation: 'paladin' }, weapon: 'Sanguine Bow', creatureMix: CREATURE_MIX, rotation: [{ spell: 1, creaturesHit: 6 }] };

        const result = expectValid(normalize({ build }));

        expect(result.request.rotation).toEqual([{ id: 1, targets: 1, ratio: 1 }]);
        expect(result.warnings).toEqual([expect.objectContaining({ code: WarningCode.AutoAttackTargetsIgnored, message: expect.stringContaining('"ammo"') })]);
      });

      it('keeps a player value of 1 for melee auto-attack as a player value, without warning', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'aa', creaturesHit: 1 }]) }));

        expect(result.rows[0]).toEqual(expect.objectContaining({ creaturesHit: 1, source: CreaturesHitSource.User, confidence: Confidence.High }));
        expect(result.warnings).toEqual([]);
      });

      it('uses 1 from the default rule when no value is given', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'aa' }]) }));

        expect(result.rows[0]).toEqual(
          expect.objectContaining({ creaturesHit: 1, source: CreaturesHitSource.Default, confidence: Confidence.High, sourceDetail: 'auto-ataque sem munição de área acerta 1 criatura' }),
        );
      });

      it('estimates the auto-attack of area ammo when no value is given', () => {
        const estimate = vi.fn<EstimateCreaturesHitFn>(() => [estimateFor(1, { creaturesHit: 6.29 })]);
        const build: BuildInput = {
          stats: { vocation: 'paladin' },
          weapon: 'Sanguine Bow',
          ammo: 'Diamond Arrow',
          creatureMix: CREATURE_MIX,
          rotation: [{ spell: 'aa' }],
        };

        const result = expectValid(normalize({ build, estimate }));

        expect(result.request.rotation).toEqual([{ id: 1, targets: 6.29, ratio: 1 }]);
        expect(result.request.weapon).toEqual({ id: 227, ammoId: 4 });
      });

      it('always sends ratio 1 and warns once when the player gave another ratio', () => {
        const result = expectValid(normalize({ build: knightWith([{ spell: 'aa', ratio: 3 }, { spell: 1, ratio: 2 }]) }));

        expect(result.request.rotation?.map((entry) => entry.ratio)).toEqual([1, 1]);
        expect(result.warnings.filter((warning) => warning.code === WarningCode.AutoAttackRatioIgnored)).toHaveLength(1);
      });
    });

    describe('creature mix', () => {
      it('maps kill ratio and charm to the API targets', () => {
        const build: BuildInput = { stats: { vocation: 'knight' }, creatureMix: [{ creature: 'Dragão', charm: 'Low Blow', charmTier: 1 }] };

        const result = expectValid(normalize({ build }));

        expect(result.request.targets).toEqual([{ id: 206, ratio: 1, charmId: 1, charmTier: 1 }]);
      });

      it('warns when there is no creature mix', () => {
        const result = expectValid(normalize({ build: { stats: { vocation: 'knight' } } }));

        expect(result.warnings).toEqual([expect.objectContaining({ code: WarningCode.NoCreatureMix })]);
      });

      it.each([
        { label: 'a charm without tier', input: { creature: 140, charm: 'Poison' }, field: 'creatureMix[0].charmTier' },
        { label: 'a tier without charm', input: { creature: 140, charmTier: 2 }, field: 'creatureMix[0].charm' },
        { label: 'an unknown charm', input: { creature: 140, charm: 999, charmTier: 2 }, field: 'creatureMix[0].charm' },
        { label: 'an unknown creature', input: { creature: 999_999 }, field: 'creatureMix[0].creature' },
      ] as const)('rejects $label', ({ input, field }) => {
        const result = expectInvalid(normalize({ build: { stats: { vocation: 'knight' }, creatureMix: [input] } }));

        expect(result.errors).toEqual([expect.objectContaining({ field })]);
      });
    });

    describe('vocation warnings', () => {
      it('warns that monk is approximated', () => {
        const result = expectValid(normalize({ build: { stats: { vocation: 'monk' }, creatureMix: CREATURE_MIX } }));

        expect(result.warnings).toEqual([expect.objectContaining({ code: WarningCode.MonkApproximation })]);
      });
    });
  });

  describe('partLabel', () => {
    it.each([
      { spell: spellById(8), expected: 'Red HP' },
      { spell: withoutTargetsLabel(spellById(8)), expected: "Executioner's Throw (Stage 2)" },
    ])('returns $expected', ({ spell, expected }) => {
      const result = partLabel(spell);

      expect(result).toBe(expected);
    });
  });

  describe('bonusPartOf', () => {
    it.each([
      { id: 6, expected: 7 },
      { id: 2, expected: null },
    ])('returns the bonus part of spell $id', ({ id, expected }) => {
      const result = bonusPartOf({ spell: spellById(id), catalog });

      expect(result?.id ?? null).toBe(expected);
    });
  });

  describe('resolveTurnCooldown', () => {
    it.each([
      { label: 'keeps the meta cooldown without Focus Mastery', id: 23, isFocusMastery: false, expected: 2 },
      { label: 'resets spells to 1 with Focus Mastery', id: 23, isFocusMastery: true, expected: 1 },
    ])('$label', ({ id, isFocusMastery, expected }) => {
      const result = resolveTurnCooldown({ spell: spellById(id), isFocusMastery });

      expect(result).toBe(expected);
    });

    it('does not reset a rune with a longer cooldown', () => {
      const rune: MetaSpell = { ...spellById(73), turnCooldown: 2 };

      const result = resolveTurnCooldown({ spell: rune, isFocusMastery: true });

      expect(result).toBe(2);
    });
  });

  describe('hasFocusMasteryPerk', () => {
    it.each([
      { perks: [{ id: 273, value: 26 }], expected: true },
      { perks: [{ id: 26, value: 2 }], expected: false },
    ])('returns $expected for $perks', ({ perks, expected }) => {
      const result = hasFocusMasteryPerk({ perks, catalog });

      expect(result).toBe(expected);
    });
  });

  describe('buildRowsFromRequest', () => {
    it('rebuilds rows with parts, the player source and API defaults', () => {
      const request = { stats: { vocation: 'sorcerer' as const }, rotation: [{ id: 26, targets: 2.4, ratio: 10 }, { id: 93 }, { id: 4242 }] };

      const rows = buildRowsFromRequest({ request, catalog, sourceDetail: SHARE_LINK_SOURCE_DETAIL });

      expect(rows).toEqual([
        expect.objectContaining({ spellId: 26, part: 'Central', creaturesHit: 2.4, ratio: 10, isExtra: false, source: CreaturesHitSource.User }),
        expect.objectContaining({ spellId: 93, part: 'Sides', creaturesHit: 1, ratio: 1, isExtra: true, sourceDetail: SHARE_LINK_SOURCE_DETAIL }),
        expect.objectContaining({ spellId: 4242, name: 'Spell 4242', isExtra: false, turnCooldown: 1 }),
      ]);
      expect(rows[2]).not.toHaveProperty('part');
    });

    it('returns no rows for a request without rotation', () => {
      const rows = buildRowsFromRequest({ request: { stats: { vocation: 'knight' } }, catalog, sourceDetail: 'x' });

      expect(rows).toEqual([]);
    });
  });

  describe('findInvalidRequestNumbers', () => {
    it('reports negative and non-finite values of a raw request', () => {
      const request = {
        stats: { vocation: 'knight' as const },
        rotation: [{ id: 2, targets: -1, ratio: 1 }],
        perks: [{ id: 1, value: Number.NaN }],
        targets: [{ id: 140, ratio: -2 }],
      };

      const errors = findInvalidRequestNumbers(request);

      expect(errors.map((error) => error.field)).toEqual(['rotation[0].targets', 'perks[0].value', 'targets[0].ratio']);
    });

    it('accepts a request without lists', () => {
      const errors = findInvalidRequestNumbers({ stats: { vocation: 'knight' } });

      expect(errors).toEqual([]);
    });

    it('reports negative and non-finite stats of a raw request', () => {
      const request = { stats: { vocation: 'knight' as const, level: -100, imbuementValue: Number.POSITIVE_INFINITY, manaPoints: -1, skill: 120 } };

      const errors = findInvalidRequestNumbers(request);

      expect(errors.map((error) => error.field)).toEqual(['stats.level', 'stats.imbuementValue', 'stats.manaPoints']);
    });
  });

  describe('isClassificadorUsed', () => {
    const baseRow: NormalizedRotationRow = {
      spellId: 2,
      name: 'Fierce Berserk',
      creaturesHit: 5,
      source: CreaturesHitSource.User,
      confidence: Confidence.Medium,
      sourceDetail: 'informado pelo jogador',
      ratio: 1,
      isExtra: false,
      turnCooldown: 1,
    };

    it.each([
      { label: 'player values', row: baseRow, expected: false },
      { label: 'measured values', row: { ...baseRow, source: CreaturesHitSource.Measured }, expected: true },
      { label: 'Porfz study defaults', row: { ...baseRow, source: CreaturesHitSource.Default, sourceDetail: 'porfz-study-2026-09' }, expected: true },
      { label: 'TibiaTools public defaults', row: { ...baseRow, source: CreaturesHitSource.Default, sourceDetail: 'tibiatools guide' }, expected: false },
    ])('returns $expected for $label', ({ row, expected }) => {
      const result = isClassificadorUsed([row]);

      expect(result).toBe(expected);
    });
  });
});
