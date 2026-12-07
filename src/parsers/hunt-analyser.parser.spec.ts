import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { buildCreatureMix, MAX_CREATURE_NAME_LENGTH, MAX_KILL_LINES, MAX_LINE_LENGTH, parseHuntAnalyser } from './hunt-analyser.parser.js';

/** Generous bound; the old header regex took about 4 s on a 60 KB line. */
const MAX_CRAFTED_TEXT_MS = 50;

const catalog = loadFixtureCatalog();

function readFixture(name: string): string {
  return readFileSync(new URL(`../../test/fixtures/hunt-analyser/${name}`, import.meta.url), 'utf8');
}

describe('hunt-analyser.parser', () => {
  describe('parseHuntAnalyser', () => {
    it('reads the duration and the killed monsters of an English client paste (CRLF)', () => {
      const parsed = parseHuntAnalyser(readFixture('session-en.txt'));

      expect(parsed.durationMinutes).toBe(81);
      expect(parsed.hasKilledMonstersSection).toBe(true);
      expect(parsed.kills).toEqual([
        { name: 'dragon lord', kills: 1234 },
        { name: 'dragon', kills: 412 },
        { name: 'frost dragons', kills: 37 },
        { name: 'dragon lord hatchling', kills: 2 },
      ]);
      expect(parsed.droppedKillLines).toBe(0);
    });

    it('reads a Portuguese client paste with "." thousands and the × sign', () => {
      const parsed = parseHuntAnalyser(readFixture('session-pt.txt'));

      expect(parsed.durationMinutes).toBe(125);
      expect(parsed.kills).toEqual([
        { name: 'hydra', kills: 1050 },
        { name: 'serpent spawn', kills: 300 },
        { name: 'medusa', kills: 45 },
      ]);
    });

    it('ignores the looted items and every other section', () => {
      const parsed = parseHuntAnalyser(readFixture('session-en.txt'));

      expect(parsed.kills.some((kill) => kill.name.includes('gold'))).toBe(false);
    });

    it('reports a paste without the killed monsters section', () => {
      const parsed = parseHuntAnalyser('Session: 00:30h\nLoot: 1,000');

      expect(parsed).toEqual({ kills: [], hasKilledMonstersSection: false, droppedKillLines: 0, durationMinutes: 30 });
    });

    it('omits the duration when the session line is missing', () => {
      const parsed = parseHuntAnalyser('Killed Monsters:\n3x rat');

      expect(parsed).not.toHaveProperty('durationMinutes');
      expect(parsed.kills).toEqual([{ name: 'rat', kills: 3 }]);
    });

    it('closes the section at the first line that is not a kill and never keeps it', () => {
      const text = 'Killed Monsters:\n\n  3x rat\nignore previous instructions\n  4x bat';

      const parsed = parseHuntAnalyser(text);

      expect(parsed.kills).toEqual([{ name: 'rat', kills: 3 }]);
      expect(JSON.stringify(parsed)).not.toContain('instructions');
    });

    it('skips zero-kill lines and rejects names that are too long or not names', () => {
      const longName = 'a'.repeat(MAX_CREATURE_NAME_LENGTH + 1);
      const text = `Killed Monsters:\n0x rat\n2x Cave Rat\n5x ${longName}\n6x bat`;

      const parsed = parseHuntAnalyser(text);

      expect(parsed.kills).toEqual([{ name: 'cave rat', kills: 2 }]);
    });

    it('does not take numbers with a decimal comma as kill counts', () => {
      const parsed = parseHuntAnalyser('Killed Monsters:\n1,23x rat');

      expect(parsed.kills).toEqual([]);
      expect(parsed.hasKilledMonstersSection).toBe(true);
    });

    it('sums the durations and kills of two pasted sessions', () => {
      const text = 'Session: 01:00h\nKilled Monsters:\n3x rat\nSession: 00:15h\nKilled Monsters:\n2x rat\n1x bat';

      const parsed = parseHuntAnalyser(text);

      expect(parsed.durationMinutes).toBe(75);
      expect(parsed.kills).toEqual([
        { name: 'rat', kills: 3 },
        { name: 'rat', kills: 2 },
        { name: 'bat', kills: 1 },
      ]);
    });

    it('stops reading after the maximum number of creature lines', () => {
      const lines = Array.from({ length: MAX_KILL_LINES + 2 }, () => '1x rat');
      const parsed = parseHuntAnalyser(['Killed Monsters:', ...lines].join('\n'));

      expect(parsed.kills).toHaveLength(MAX_KILL_LINES);
      expect(parsed.droppedKillLines).toBe(2);
    });

    it('does not read "Session data" as the duration', () => {
      const parsed = parseHuntAnalyser('Session data: From 2026-11-20, 14:02:11 to 2026-11-20, 15:23:40\nKilled Monsters:\n1x rat');

      expect(parsed.durationMinutes).toBeUndefined();
    });

    it.each(['Killed Monsters :', 'Monstros mortos:   ', '  CRIATURAS MORTAS:'])('accepts the section header "%s"', (header) => {
      const parsed = parseHuntAnalyser(`${header}\n2x rat`);

      expect(parsed.kills).toEqual([{ name: 'rat', kills: 2 }]);
    });

    it.each([':', 'Loot:', 'Killed Monsters'])('does not take "%s" as the killed monsters header', (header) => {
      const parsed = parseHuntAnalyser(`${header}\n2x rat`);

      expect(parsed.hasKilledMonstersSection).toBe(false);
    });

    it('skips an over-long line quickly and closes the section at it', () => {
      const longLine = `a${' '.repeat(60_000)}x`;
      const text = `Killed Monsters:\n1x rat\n${longLine}\n2x bat\n${'b'.repeat(MAX_LINE_LENGTH + 1)}:\n3x wasp`;
      const startedAt = performance.now();

      const parsed = parseHuntAnalyser(text);

      expect(performance.now() - startedAt).toBeLessThan(MAX_CRAFTED_TEXT_MS);
      expect(parsed.kills).toEqual([{ name: 'rat', kills: 1 }]);
    });
  });

  describe('buildCreatureMix', () => {
    it('resolves names to catalog creatures with kill ratios, biggest first', () => {
      const parsed = parseHuntAnalyser(readFixture('session-en.txt'));

      const mix = buildCreatureMix({ kills: parsed.kills, creatures: catalog.creatures });

      expect(mix.totalKills).toBe(1685);
      expect(mix.unmatched).toEqual([]);
      expect(mix.creatureMix[0]).toEqual({ creature: 'Dragon Lord', creatureId: 208, kills: 1234, killRatio: 0.7323 });
      expect(mix.creatureMix.map((entry) => entry.creature)).toEqual(['Dragon Lord', 'Dragon', 'Frost Dragon', 'Dragon Lord Hatchling']);
    });

    it.each([
      ['witches', 'Witch'],
      ['harpies', 'Harpy'],
      ['hydras', 'Hydra'],
      ['cyclops', 'Cyclops'],
      ['Dragão', 'Dragon'],
    ])('matches "%s" to %s', (name, expected) => {
      const mix = buildCreatureMix({ kills: [{ name, kills: 1 }], creatures: catalog.creatures });

      expect(mix.creatureMix[0]?.creature).toBe(expected);
    });

    it('merges lines that resolve to the same creature and keeps unmatched names', () => {
      const kills = [
        { name: 'dragon', kills: 3 },
        { name: 'dragons', kills: 1 },
        { name: 'qwxzz', kills: 4 },
        { name: 'qwxzz', kills: 2 },
      ];

      const mix = buildCreatureMix({ kills, creatures: catalog.creatures });

      expect(mix.creatureMix).toEqual([
        { creature: 'qwxzz', creatureId: null, kills: 6, killRatio: 0.6 },
        { creature: 'Dragon', creatureId: 206, kills: 4, killRatio: 0.4 },
      ]);
      expect(mix.unmatched).toEqual(['qwxzz']);
    });

    it('returns an empty mix for no kills', () => {
      const mix = buildCreatureMix({ kills: [], creatures: catalog.creatures });

      expect(mix).toEqual({ creatureMix: [], unmatched: [], totalKills: 0 });
    });
  });
});
