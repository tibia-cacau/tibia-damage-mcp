import { describe, expect, it } from 'vitest';
import { loadGoldenCalls } from '../../../test/helpers/fake-damage-engine.js';
import { loadFixtureCatalog } from '../../../test/helpers/fixture-catalog.js';
import type { MetaSpell } from '../../models/meta.models.js';
import {
  applyMeasuredParts,
  BASE_CRIT_CHANCE,
  BASE_CRIT_DAMAGE,
  createEmptyFormState,
  createRotationEntry,
  isMageVocation,
  isPlayerValue,
  applyWheelStages,
  countShapedLevels,
  mergePerks,
  proficiencyPerks,
  setProficiencyChoice,
  partLabelsFor,
  rotationFromRequest,
  stageOptionsFor,
  toBuildInput,
  validateFormState,
  variantFor,
  type BuildFormState,
  type FormProficiency,
  type FormWheel,
} from './form-model.js';

const catalog = loadFixtureCatalog();
const spells = catalog.spells;

function spell(id: number): MetaSpell {
  const found = spells.find((item) => item.id === id);
  if (!found) throw new Error(`spell ${id} missing`);
  return found;
}

function completeKnight(): BuildFormState {
  return {
    ...createEmptyFormState(),
    vocation: 'knight',
    level: 1000,
    skill: 150,
    weapon: { id: 839, name: 'Moonsilver Axe' },
    rotation: [createRotationEntry({ base: spell(2), spells, ratio: 1 })],
  };
}

describe('form-model', () => {
  describe('createEmptyFormState', () => {
    it('starts with the base crit every character has', () => {
      const state = createEmptyFormState();

      expect([state.critChance, state.critDamage]).toEqual([BASE_CRIT_CHANCE, BASE_CRIT_DAMAGE]);
      expect([state.huntType, state.partyMode]).toEqual(['area', 'solo']);
    });
  });

  describe('isMageVocation', () => {
    it.each([
      ['sorcerer', true],
      ['druid', true],
      ['knight', false],
      ['monk', false],
      [null, false],
    ] as const)('%s → %s', (vocation, expected) => {
      expect(isMageVocation(vocation)).toBe(expected);
    });
  });

  describe('stages and parts', () => {
    it('lists the Wheel stages of Executioner\'s Throw', () => {
      expect(stageOptionsFor({ base: spell(6), spells })).toEqual([1, 2, 3]);
    });

    it('has no stages for a single spell', () => {
      expect(stageOptionsFor({ base: spell(2), spells })).toEqual([]);
    });

    it('picks the variant of a stage, or the base at stage 0', () => {
      expect(variantFor({ base: spell(6), stage: 2, spells }).id).toBe(8);
      expect(variantFor({ base: spell(6), stage: 0, spells }).id).toBe(6);
      expect(variantFor({ base: spell(2), stage: 2, spells }).id).toBe(2);
    });

    it('labels the base and bonus parts of a staged bundle', () => {
      expect(partLabelsFor({ base: spell(6), stage: 2, spells })).toEqual(['No bonus', 'Red HP']);
      expect(partLabelsFor({ base: spell(26), stage: 3, spells })).toEqual(['Central', 'Sides']);
      expect(partLabelsFor({ base: spell(2), stage: 0, spells })).toEqual(['Principal']);
    });

    it('keeps typed values when the stage changes', () => {
      const first = createRotationEntry({ base: spell(6), spells, ratio: 1, stage: 0, previousParts: [{ label: 'No bonus', creaturesHit: 3 }] });

      const second = createRotationEntry({ base: spell(6), spells, ratio: 1, stage: 2, previousParts: first.parts });

      expect(second.parts).toEqual([
        { label: 'No bonus', creaturesHit: 3 },
        { label: 'Red HP', creaturesHit: null },
      ]);
    });

    it('shows bundled spells without the base-part suffix', () => {
      expect(createRotationEntry({ base: spell(6), spells, ratio: 1 }).name).toBe("Executioner's Throw");
      expect(createRotationEntry({ base: spell(26), spells, ratio: 1 }).name).toBe('Great Death Beam');
    });

    it('ignores a stage the spell does not have', () => {
      const entry = createRotationEntry({ base: spell(2), spells, ratio: 1, stage: 3 });

      expect(entry.stage).toBe(0);
    });
  });

  describe('toBuildInput', () => {
    it('sends single spells with creaturesHit and lets empty values be estimated', () => {
      const state: BuildFormState = {
        ...completeKnight(),
        rotation: [
          { ...createRotationEntry({ base: spell(2), spells, ratio: 10 }), parts: [{ label: 'Principal', creaturesHit: 6 }] },
          createRotationEntry({ base: spell(5), spells, ratio: 10 }),
        ],
      };

      const build = toBuildInput(state);

      expect(build.rotation).toEqual([
        { spell: 1, creaturesHit: undefined },
        { spell: 2, ratio: 10, stage: undefined, creaturesHit: 6 },
        { spell: 5, ratio: 10, stage: undefined, creaturesHit: undefined },
      ]);
    });

    it('sends staged bundles with one value per part', () => {
      const entry = createRotationEntry({
        base: spell(6),
        spells,
        ratio: 1,
        stage: 2,
        previousParts: [
          { label: 'No bonus', creaturesHit: 0.6 },
          { label: 'Red HP', creaturesHit: 2.5 },
        ],
      });

      const build = toBuildInput({ ...completeKnight(), rotation: [entry] });

      expect(build.rotation?.[1]).toEqual({ spell: 6, ratio: 1, stage: 2, creaturesHitByPart: { 'No bonus': 0.6, 'Red HP': 2.5 } });
    });

    it('maps stats, equipment, perks and the creature mix', () => {
      const state: BuildFormState = {
        ...completeKnight(),
        fatalChance: 1.1,
        stances: [{ id: 1, name: 'Blood Rage' }],
        shield: { id: 85, name: 'Soulbastion' },
        imbuementElement: 'earth',
        imbuementTier: 3,
        perks: [{ id: 45, name: 'Fierce Berserk base damage', value: 9 }],
        autoAttackCreaturesHit: 1,
        creatureMix: [{ id: 140, name: 'Crypt Fiend', killRatio: 0.6, charmId: 3, charmTier: 2 }],
      };

      const build = toBuildInput(state);

      expect(build.stats).toMatchObject({ vocation: 'knight', level: 1000, skill: 150, critChance: 5, critDamage: 10, fatalChance: 1.1, stances: [1], imbuementElement: 'earth', imbuementTier: 3 });
      expect([build.weapon, build.shield, build.ammo]).toEqual([839, 85, undefined]);
      expect(build.perks).toEqual([{ perk: 45, value: 9 }]);
      expect(build.rotation?.[0]).toEqual({ spell: 1, creaturesHit: 1 });
      expect(build.creatureMix).toEqual([{ creature: 140, killRatio: 0.6, charm: 3, charmTier: 2 }]);
    });
  });

  describe('validateFormState', () => {
    it('accepts a complete build', () => {
      expect(validateFormState(completeKnight())).toEqual([]);
    });

    it('lists everything missing in an empty form', () => {
      const problems = validateFormState(createEmptyFormState());

      expect(problems).toEqual(['Escolha a vocação.', 'Informe o level.', 'Escolha a arma.', 'Monte a rotação (escolha um preset ou adicione as magias do ciclo).']);
    });

    it('asks mages for magic level and the others for skill', () => {
      const mage = validateFormState({ ...completeKnight(), vocation: 'sorcerer', magicLevel: null });
      const knight = validateFormState({ ...completeKnight(), skill: null });

      expect(mage).toContain('Informe o magic level final (da ficha).');
      expect(knight).toContain('Informe a skill da arma final (da ficha).');
    });

    it('rejects a ratio that is not positive', () => {
      const state = { ...completeKnight(), rotation: [createRotationEntry({ base: spell(2), spells, ratio: 0 })] };

      expect(validateFormState(state)).toContain('O ratio de Fierce Berserk precisa ser maior que zero.');
    });
  });

  describe('rotationFromRequest', () => {
    it('groups the Executioner\'s Throw parts of golden link 2 under the base spell', () => {
      const golden = loadGoldenCalls().find((call) => call.link === 2 && call.build === 'A');

      const rotation = rotationFromRequest({ request: golden!.request, spells });

      expect(rotation.map((entry) => [entry.spellId, entry.ratio, entry.stage, entry.parts.map((part) => [part.label, part.creaturesHit])])).toEqual([
        [2, 10, 0, [['Principal', 6]]],
        [5, 10, 0, [['Principal', 3]]],
        [4, 9, 0, [['Principal', 6.22]]],
        [6, 1, 1, [['No bonus', 3], ['Red HP', 0]]],
      ]);
    });

    it('keeps the beam central and sides of golden link 1', () => {
      const golden = loadGoldenCalls().find((call) => call.link === 1 && call.build === 'A');

      const rotation = rotationFromRequest({ request: golden!.request, spells });

      expect(rotation[0]).toMatchObject({ spellId: 26, stage: 3 });
      expect(rotation[0]?.parts.map((part) => [part.label, part.creaturesHit])).toEqual([
        ['Central', 2.44],
        ['Sides', 3.44],
      ]);
    });

    it('skips unknown spells and the auto-attack', () => {
      const rotation = rotationFromRequest({ request: { stats: { vocation: 'knight' }, rotation: [{ id: 1 }, { id: 99999 }] }, spells });

      expect(rotation).toEqual([]);
    });
  });
});

describe('form-model sources', () => {
  it('sends typed values and values from a link, but not suggested defaults', () => {
    const typed = { label: 'Principal', creaturesHit: 6, source: 'user' };
    const untagged = { label: 'Principal', creaturesHit: 4 };
    const suggested = { label: 'Principal', creaturesHit: 6.5, source: 'default', sourceDetail: 'TibiaTools' };
    const empty = { label: 'Principal', creaturesHit: null };

    const measured = { label: 'Principal', creaturesHit: 5.4, source: 'measured' };

    expect([typed, untagged, suggested, empty, measured].map(isPlayerValue)).toEqual([true, true, false, false, true]);
  });

  it('leaves a suggested value out of the build so the server reports its real source', () => {
    const catalogSpells = loadFixtureCatalog().spells;
    const base = catalogSpells.find((item) => item.id === 2)!;
    const entry = { ...createRotationEntry({ base, spells: catalogSpells, ratio: 1 }), parts: [{ label: 'Principal', creaturesHit: 6.5, source: 'default' }] };

    const build = toBuildInput({ ...createEmptyFormState(), vocation: 'knight', rotation: [entry] });

    expect(build.rotation?.[1]).toEqual({ spell: 2, ratio: 1, stage: undefined, creaturesHit: undefined });
  });
});

describe('form-model measured values', () => {
  const formSpells = loadFixtureCatalog().spells;
  const byId = (id: number): MetaSpell => formSpells.find((item) => item.id === id)!;

  it('marks a spell as measured when every value sent came from the Classificador', () => {
    const entry = { ...createRotationEntry({ base: byId(2), spells: formSpells, ratio: 1 }), parts: [{ label: 'Principal', creaturesHit: 5.4, source: 'measured' }] };

    const build = toBuildInput({ ...createEmptyFormState(), vocation: 'knight', rotation: [entry] });

    expect(build.rotation?.[1]).toEqual({ spell: 2, ratio: 1, creaturesHit: 5.4, creaturesHitFrom: 'measured' });
  });

  it('fills suggested and empty parts with the measurement and keeps what the player typed', () => {
    const exec = createRotationEntry({
      base: byId(6),
      spells: formSpells,
      ratio: 1,
      stage: 2,
      previousParts: [
        { label: 'No bonus', creaturesHit: 0.7, source: 'default' },
        { label: 'Red HP', creaturesHit: 3, source: 'user' },
      ],
    });
    const berserk = createRotationEntry({ base: byId(2), spells: formSpells, ratio: 2 });

    const { rotation, matched } = applyMeasuredParts({
      rotation: [exec, berserk],
      measured: [
        { baseSpellId: 6, part: 'No bonus', creaturesHit: 0.76, turns: 130 },
        { baseSpellId: 6, part: 'Red HP', creaturesHit: 2.45, turns: 130 },
        { baseSpellId: 2, creaturesHit: 5.9, turns: 400 },
        { baseSpellId: 23, creaturesHit: 12, turns: 50 },
      ],
    });

    expect(matched).toBe(2);
    expect(rotation[0]?.parts).toEqual([
      { label: 'No bonus', creaturesHit: 0.76, source: 'measured', sourceDetail: 'Classificador, 130 casts' },
      { label: 'Red HP', creaturesHit: 3, source: 'user' },
    ]);
    expect(rotation[1]?.parts[0]).toMatchObject({ creaturesHit: 5.9, source: 'measured' });
  });
});

describe('form-model wheel', () => {
  const formSpells = loadFixtureCatalog().spells;
  const byId = (id: number): MetaSpell => formSpells.find((item) => item.id === id)!;

  it('sums the same perk from the wheel and the perk list', () => {
    const merged = mergePerks(
      [{ id: 45, name: 'Fierce Berserk base damage', value: 5, group: 'wheel' }],
      [
        { perkId: 45, name: 'Fierce Berserk base damage', value: 10 },
        { perkId: 249, name: 'Combat Mastery', value: 2 },
      ],
    );

    expect(merged).toEqual([
      { perk: 45, value: 15 },
      { perk: 249, value: 2 },
    ]);
  });

  it("gives Executioner's Throw and beams the stage of the wheel's revelation", () => {
    const exec = createRotationEntry({ base: byId(6), spells: formSpells, ratio: 1 });
    const chosen = createRotationEntry({ base: byId(26), spells: formSpells, ratio: 1, stage: 1 });
    const berserk = createRotationEntry({ base: byId(2), spells: formSpells, ratio: 2 });

    const rotation = applyWheelStages({ rotation: [exec, chosen, berserk], stagesByScope: { 'exec-throw': 3, 'great-death-beam': 2 }, spells: formSpells });

    expect(rotation.map((entry) => [entry.spellId, entry.stage])).toEqual([
      [6, 3],
      [26, 2],
      [2, 0],
    ]);
    expect(rotation[0]?.parts.map((part) => part.label)).toEqual(['No bonus', 'Red HP']);
  });

  it("sends the wheel's Damage and Healing as stats.bonus, and none without a wheel", () => {
    const wheel: FormWheel = {
      link: 'K1Y2AgDP7jAAA',
      vocation: 'knight',
      spentPoints: 0,
      revelations: [],
      damageHealing: 40,
      convictions: [],
      gems: [],
      perks: [],
      stagesByScope: {},
      hints: [],
    };

    expect(toBuildInput({ ...createEmptyFormState(), vocation: 'knight', wheel }).stats.bonus).toBe(40);
    expect(toBuildInput({ ...createEmptyFormState(), vocation: 'knight' }).stats.bonus).toBeUndefined();
  });

  it('turns off the stage of a spell whose revelation is off in the wheel', () => {
    const exec = createRotationEntry({ base: byId(6), spells: formSpells, ratio: 1, stage: 2 });

    const rotation = applyWheelStages({ rotation: [exec], stagesByScope: {}, spells: formSpells });

    expect(rotation[0]?.stage).toBe(0);
    expect(rotation[0]?.parts.map((part) => part.label)).toEqual(['No bonus']);
  });
});


describe('weapon proficiency picks', () => {
  const tree: FormProficiency = {
    weaponId: 507,
    table: 'Sanguine 2H Fist',
    levels: [
      { level: 1, options: [{ index: 0, text: '+1 Fist Fighting', perk: { id: 208, name: '+ fist fighting', value: 1 }, info: null }] },
      {
        level: 2,
        options: [
          { index: 0, text: '+5% of your Fist Fighting as extra damage for auto-attacks', perk: { id: 14, name: '% fist fighting as extra damage for auto-attacks', value: 5 }, info: null },
          { index: 1, text: '+5% life leech for Sweeping Takedown', perk: null, info: 'leech/recuperação: não entra no dano' },
          { index: 2, text: '+4% critical extra damage', perk: { id: 2, name: 'Critical hit extra damage', value: 4 }, info: null },
        ],
      },
      { level: 3, options: [{ index: 0, text: '+8% critical extra damage', perk: { id: 2, name: 'Critical hit extra damage', value: 8 }, info: null }] },
    ],
    choices: {},
  };

  it('turns the picked options into engine perks and skips info-only options', () => {
    let proficiency = setProficiencyChoice({ proficiency: tree, level: 1, choice: { optionIndex: 0, isShaped: false, shaped: null } });
    proficiency = setProficiencyChoice({ proficiency, level: 2, choice: { optionIndex: 1, isShaped: false, shaped: null } });

    expect(proficiencyPerks(proficiency).map((perk) => [perk.id, perk.value])).toEqual([[208, 1]]);
  });

  it('uses the shaped perk of a customized level instead of its options', () => {
    const shaped = { id: 3, name: 'Critical hit chance', value: 1.5 };
    const proficiency = setProficiencyChoice({ proficiency: tree, level: 3, choice: { optionIndex: 0, isShaped: true, shaped } });

    expect(proficiencyPerks(proficiency)).toEqual([{ ...shaped, group: 'proficiência' }]);
    expect(countShapedLevels(proficiency)).toBe(1);
  });

  it('sums proficiency perks with the same manual perk in the build', () => {
    const proficiency = setProficiencyChoice({ proficiency: tree, level: 2, choice: { optionIndex: 2, isShaped: false, shaped: null } });
    const state: BuildFormState = { ...completeKnight(), proficiency, perks: [{ id: 2, name: 'Critical hit extra damage', value: 3, group: 'link' }] };

    expect(toBuildInput(state).perks).toEqual([{ perk: 2, value: 7 }]);
  });

  it('refuses more than two shaped levels', () => {
    const shapedChoice = { optionIndex: null, isShaped: true, shaped: null };
    let proficiency = tree;
    for (const level of [1, 2, 3]) proficiency = setProficiencyChoice({ proficiency, level, choice: shapedChoice });

    expect(validateFormState({ ...completeKnight(), proficiency })).toContain('A proficiência só permite personalizar 2 níveis (Perk Shaping).');
  });
});
