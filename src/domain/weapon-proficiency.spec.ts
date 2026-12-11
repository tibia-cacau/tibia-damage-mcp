import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import {
  allProficiencyTexts,
  buildPerkIndex,
  buildWeaponProficiency,
  parseProficiencyEffect,
  ProficiencyInfoReason,
  resolveProficiencyTable,
} from './weapon-proficiency.js';

const catalog = loadFixtureCatalog();
const perkIndex = buildPerkIndex(catalog.perks);

function weapon(name: string): { readonly name: string; readonly skill: string; readonly damageType?: string } {
  const found = catalog.weapons.find((item) => item.name === name);
  if (!found) throw new Error(`weapon ${name} missing in the fixture`);
  return found;
}

function perkOf(text: string): readonly [string, number] | ProficiencyInfoReason {
  const effect = parseProficiencyEffect(text, perkIndex);
  return effect.kind === 'perk' ? [effect.perkName, effect.value] : effect.reason;
}

describe('weapon-proficiency', () => {
  describe('resolveProficiencyTable', () => {
    it.each([
      ['Sanguine Claws', 'Sanguine 2H Fist'],
      ['Grand Sanguine Claws', 'Grand Sanguine 2H Fist'],
      ['Axe of Carving (Charged)', 'Replica Carving Axe'],
      ['Rod of Carving', 'Replica Carving Caster'],
      ['Bow of Remedy', 'Replica Remedy Distance'],
      ['Fiery War Axe', 'Replica Fire Axe'],
    ])('finds the table of %s', (name, table) => {
      expect(resolveProficiencyTable(weapon(name))).toBe(table);
    });

    it('answers null for a weapon the wiki has no table for', () => {
      expect(resolveProficiencyTable({ name: 'Test Weapon for Knights', skill: 'sword' })).toBeNull();
    });
  });

  describe('parseProficiencyEffect', () => {
    it.each([
      ['+4% critical extra damage', ['Critical hit extra damage', 4]],
      ['+2% critical hit chance', ['Critical hit chance', 2]],
      ['+3% critical hit chance for auto-attacks', ['Critical hit chance for auto‑attacks', 3]],
      ['+1 attack', ['+ attack', 1]],
      ['+1 Fist Fighting', ['+ fist fighting', 1]],
      ['+2 Holy Magic Level', [' + holy magic level', 2]],
      ['+5% of your Fist Fighting as extra damage for auto-attacks', ['% fist fighting as extra damage for auto‑attacks', 5]],
      ['+10% of your Fist Fighting as extra damage for your spells', ['% fist fighting as extra damage for spells', 10]],
      ['+4% of your Magic Level as extra damage for your spells', ['% magic level as extra damage for spells', 4]],
      ['+10% critical extra damage for Ice spells and runes', ['Critical % extra damage for ice spells and runes', 10]],
      ['+1% critical extra hit chance for Ice spells and runes', ['Ice critical hit chance', 1]],
      ['+6% Physical pierce', ['Physical pierce (weapon)', 6]],
      ['+3% damage against Humanoid', ['Damage against Humanoid', 3]],
      ['+10% damage against targets above 95% hit points', ['Alpha Strike', 10]],
      ['+2.50% damage against targets below 30% hit points', ['Omega Strike', 2.5]],
      ['Offensive spells have a 1% chance to fire a homing missile that deals Earth damage equal to 200% of your level', ['Homing missile (earth)', 200]],
      ['+4% base damage for Sweeping Takedown', ['Sweeping Takedown base damage', 4]],
      ['+20% critical extra damage for Sweeping Takedown', ['Sweeping Takedown critical hit damage', 20]],
      ['+3% critical hit chance for Fierce Berserk', ['Fierce Berserk critical hit chance', 3]],
    ])('maps "%s" to an engine perk', (text, expected) => {
      expect(perkOf(text)).toEqual(expected);
    });

    it.each([
      ['+5% life leech for Sweeping Takedown', ProficiencyInfoReason.Sustain],
      ['+20 mana on kill', ProficiencyInfoReason.Sustain],
      ['+100% of your Magic Level as extra healing for your spells', ProficiencyInfoReason.Healing],
      ['-6s cooldown for Annihilation', ProficiencyInfoReason.Cooldown],
      ['+1 defence', ProficiencyInfoReason.Defence],
      ['+3% damage against bosses and Sinister Embraced', ProficiencyInfoReason.NotModeled],
      ['+50% base damage for Scorch', ProficiencyInfoReason.NotModeled],
    ])('keeps "%s" out of the engine (%s)', (text, reason) => {
      expect(perkOf(text)).toBe(reason);
    });
  });

  describe('every option text on the wiki', () => {
    it('parses into a perk or a known reason, and only expected effects are not modeled', () => {
      const notModeled = allProficiencyTexts().filter((text) => perkOf(text) === ProficiencyInfoReason.NotModeled);
      const unexpected = notModeled.filter(
        (text) => !/damage against bosses|damage at range|highest combat skill|Lesser |Sudden Death|Apprentice's Strike|Scorch|Chill Out|Buzz|Force Strike/i.test(text),
      );

      expect(unexpected).toEqual([]);
    });
  });

  describe('buildWeaponProficiency', () => {
    it('gives Sanguine Claws its 7 levels with engine perks', () => {
      const tree = buildWeaponProficiency({ weapon: weapon('Sanguine Claws'), perkIndex });

      expect(tree?.table).toBe('Sanguine 2H Fist');
      expect(tree?.levels.map((level) => level.options.length)).toEqual([1, 3, 3, 2, 3, 2, 1]);
      expect(tree?.levels[3]?.options.map((option) => option.text)).toEqual([
        '+20% critical extra damage for Sweeping Takedown',
        '+4% base damage for Sweeping Takedown',
      ]);
      expect(tree?.levels[6]?.options[0]?.effect).toMatchObject({ kind: 'perk', perkName: 'Critical hit chance', value: 2 });
    });
  });
});
