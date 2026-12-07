import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { buildRotation, listRotationPresets } from './rotation-builder.js';

const catalog = loadFixtureCatalog();
const MONK_CYCLE = ['exori gran mas pug', 'Thousand Fist Blows', 'exori med pug', 'Thousand Fist Blows', 'exori mas nia'];

describe('rotation-builder', () => {
  describe('listRotationPresets', () => {
    it('lists the curated presets of one vocation, user-confirmed first', () => {
      const presets = listRotationPresets('monk');

      expect(presets.map((preset) => [preset.id, preset.status])).toEqual([
        ['monk-gfob-tfb-chain-tfb-takedown', 'user-confirmed'],
        ['monk-gfob-tfb-chain-tfb-outburst', 'user-confirmed'],
        ['monk-voh-chain-gfob-chain-tfb-takedown', 'tibiapal'],
        ['monk-voj-chain-gfob-chain-tfb-chain-takedown', 'tibiapal'],
      ]);
    });

    it('lists every preset when no vocation is given', () => {
      const presets = listRotationPresets();

      expect(presets.length).toBe(16);
    });

    it.each(['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const)('has at least one preset for %s', (vocation) => {
      const presets = listRotationPresets(vocation);

      expect(presets.length).toBeGreaterThan(0);
    });

    it('credits TibiaPal as the source of its presets', () => {
      const presets = listRotationPresets().filter((preset) => preset.status === 'tibiapal');

      expect(presets.every((preset) => preset.source === 'TibiaPal (Kusnier)' && preset.sourceUrl === 'https://tibiapal.com/damage-calculator')).toBe(true);
    });

    it('only references spells that exist for the preset vocation', () => {
      const results = listRotationPresets().map((preset) => buildRotation({ catalog, vocation: preset.vocation, presetId: preset.id }));

      expect(results.every((result) => result.isValid)).toBe(true);
    });
  });

  describe('buildRotation', () => {
    it('counts how many times each spell appears in the monk cycle', () => {
      const result = buildRotation({ catalog, vocation: 'monk', sequence: MONK_CYCLE });

      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.entries.map((entry) => [entry.name, entry.ratio, entry.positions])).toEqual([
        ['Greater Flurry of Blows', 1, [1]],
        ['Thousand Fist Blows', 2, [2, 4]],
        ['Chained Penance', 1, [3]],
        ['Sweeping Takedown', 1, [5]],
      ]);
      expect(result.cycle).toEqual(['Greater Flurry of Blows', 'Thousand Fist Blows', 'Chained Penance', 'Thousand Fist Blows', 'Sweeping Takedown']);
    });

    it('returns a rotation ready for build.rotation, with the auto-attack first', () => {
      const result = buildRotation({ catalog, vocation: 'knight', sequence: ['exori gran', 'exori', 'exori min'] });

      expect(result.isValid && result.rotation).toEqual([
        { spell: 1 },
        { spell: 2, ratio: 1 },
        { spell: 3, ratio: 1 },
        { spell: 5, ratio: 1 },
      ]);
    });

    it('ignores the auto-attack when it is listed in the cycle', () => {
      const result = buildRotation({ catalog, vocation: 'knight', sequence: ['Auto-attack', 'exori gran'] });

      expect(result.isValid && result.entries.map((entry) => entry.spellId)).toEqual([2]);
    });

    it('builds a preset and carries its notes', () => {
      const result = buildRotation({ catalog, vocation: 'monk', presetId: 'monk-gfob-tfb-chain-tfb-outburst' });

      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.preset?.id).toBe('monk-gfob-tfb-chain-tfb-outburst');
      expect(result.entries.at(-1)?.name).toBe('Spiritual Outburst (Primary)');
      expect(result.notes.some((note) => note.includes('cooldown'))).toBe(true);
    });

    it('builds a ratio-based preset without inventing an order', () => {
      const result = buildRotation({ catalog, vocation: 'druid', presetId: 'druid-2x-fork-ice-burst-eternal-winter' });

      expect(result.isValid).toBe(true);
      if (!result.isValid) return;
      expect(result.isOrderKnown).toBe(false);
      expect(result.cycle).toHaveLength(20);
      expect(result.entries.map((entry) => [entry.name, entry.ratio, entry.positions])).toEqual([
        ['Forked Thorns', 8, []],
        ['Forked Glacier', 9, []],
        ['Ice Burst (No Bonus)', 2, []],
        ['Eternal Winter', 1, []],
      ]);
      expect(result.notes).toContain('Fonte do preset: TibiaPal (Kusnier).');
      expect(result.notes.some((note) => note.includes('ordem real dos casts não é conhecida'))).toBe(true);
    });

    it('keeps the cast order of a sequence-based preset', () => {
      const result = buildRotation({ catalog, vocation: 'knight', presetId: 'knight-exori-gran-exori-exori-min' });

      expect(result.isValid && result.isOrderKnown).toBe(true);
      expect(result.isValid && result.entries.map((entry) => entry.positions)).toEqual([[1], [2], [3]]);
    });

    it('builds the sorcerer preset with one Hell\'s Core per twenty casts', () => {
      const result = buildRotation({ catalog, vocation: 'sorcerer', presetId: 'sorcerer-gfw-death-echo' });

      expect(result.isValid && result.rotation).toEqual([
        { spell: 1 },
        { spell: 22, ratio: 10 },
        { spell: 85, ratio: 10 },
        { spell: 23, ratio: 1 },
      ]);
    });

    it('rejects a preset of another vocation and lists the valid ones', () => {
      const result = buildRotation({ catalog, vocation: 'knight', presetId: 'monk-gfob-tfb-chain-tfb-takedown' });

      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.errors[0]?.candidates).toEqual(['knight-exori-gran-exori-exori-min', 'knight-exori-gran-exori-exori-mas']);
    });

    it('rejects an empty cycle', () => {
      const result = buildRotation({ catalog, vocation: 'knight', sequence: [] });

      expect(result.isValid).toBe(false);
    });

    it('rejects a cycle that is too long', () => {
      const result = buildRotation({ catalog, vocation: 'knight', sequence: Array.from({ length: 41 }, () => 'exori') });

      expect(result.isValid).toBe(false);
    });

    it('rejects spells of another vocation with candidates', () => {
      const result = buildRotation({ catalog, vocation: 'monk', sequence: ['exori gran'] });

      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.errors[0]).toMatchObject({ position: 1, reference: 'exori gran' });
      expect(result.errors[0]?.message).toContain('monk');
    });

    it('rejects a bonus part and asks for the base spell with a stage', () => {
      const result = buildRotation({ catalog, vocation: 'knight', sequence: [8] });

      expect(result.isValid).toBe(false);
      if (result.isValid) return;
      expect(result.errors[0]?.message).toContain('campo stage');
    });
  });
});
