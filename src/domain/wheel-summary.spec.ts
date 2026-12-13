import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { decodeWheelCode, extractWheelInput, WheelCodeError } from './wheel-code.js';
import { resolveWheelSelections } from './wheel-resolver.js';
import { attachPerkIds, summarizeWheel, WHEEL_OPTIONS } from './wheel-summary.js';

const casesSchema = z.object({
  cases: z.array(
    z.object({
      vocation: z.string(),
      code: z.string(),
      spent: z.number(),
      convictions: z.array(z.object({ id: z.number(), value: z.number() })),
      revelations: z.array(z.object({ largePerkId: z.number(), stage: z.number() })),
      unlockedVessels: z.number(),
      supremeMods: z.array(z.object({ id: z.number(), value: z.number() })),
      damageHealing: z.object({ revelations: z.number(), vessels: z.number() }),
    }),
  ),
});
const plannerCases = casesSchema.parse(JSON.parse(readFileSync(new URL('../../test/fixtures/wheel/planner-cases.json', import.meta.url), 'utf8'))).cases;

const KNIGHT_CODE = 'K1Y2BgSJl2goGBwRuIGYyMvCFkClhg2olpQAbDfzDQ5RcDknp87EBSRwBEAgA';
const MONK_CODE = 'M1Y2BgSJl2goGBwTsFSDAYeTNggv84AAA';

const options = attachPerkIds(WHEEL_OPTIONS, loadFixtureCatalog().perks);

describe('wheel-summary', () => {
  describe('against the official planner', () => {
    it.each(plannerCases.map((testCase, index) => [index, testCase] as const))('case %i matches the planner summary', (_index, testCase) => {
      const summary = summarizeWheel({ wheel: decodeWheelCode(testCase.code) });

      expect(summary.vocation).toBe(testCase.vocation);
      expect(summary.spentPoints).toBe(testCase.spent);
      expect(summary.unlockedVessels).toBe(testCase.unlockedVessels);
      expect(summary.convictions.map((item) => [item.convictionId, item.value]).sort()).toEqual(testCase.convictions.map((item) => [item.id, item.value]).sort());
      expect(summary.revelations.map((item) => [item.largePerkId, item.stage])).toEqual(testCase.revelations.map((item) => [item.largePerkId, item.stage]));
      expect([...new Set(summary.gems.map((gem) => gem.supremeModId))].sort()).toEqual([...new Set(testCase.supremeMods.map((mod) => mod.id))].sort());
      expect(summary.damageHealing).toEqual({
        revelations: testCase.damageHealing.revelations,
        vessels: testCase.damageHealing.vessels,
        total: testCase.damageHealing.revelations + testCase.damageHealing.vessels,
      });
    });
  });

  describe('player wheels', () => {
    it('reads the monk wheel of a tibia.com code', () => {
      const summary = summarizeWheel({ wheel: decodeWheelCode(MONK_CODE) });

      expect(summary.spentPoints).toBe(750);
      expect(summary.convictions.map((item) => [item.name, item.value])).toEqual(
        expect.arrayContaining([
          ['Augmented Thousand Fist Blows', 1],
          ['Augmented Mystic Repulse', 1],
          ['Augmented Chained Penance', 1],
          ['Gem Vessel', 2],
        ]),
      );
    });

    it('turns a knight wheel code into engine perks and stages', () => {
      const summary = summarizeWheel({ wheel: decodeWheelCode(KNIGHT_CODE) });

      const resolution = resolveWheelSelections({ options, vocation: summary.vocation, selections: summary.selections });

      expect(summary.revelations.map((item) => [item.name, item.stage])).toEqual([
        ['Gift of Life', 0],
        ["Executioner's Throw", 3],
        ['Combat Mastery', 2],
        ['Avatar of Steel', 1],
      ]);
      expect(resolution.perks.map((perk) => [perk.name, perk.value])).toEqual(
        expect.arrayContaining([
          ['Fierce Berserk base damage', 10],
          ['Front Sweep base damage', 40],
          ['Combat Mastery', 2],
        ]),
      );
      expect(resolution.stagesByScope).toEqual({ 'exec-throw': 3 });
      expect(resolution.cooldownHints.map((hint) => hint.text).join(' ')).toContain("Executioner's Throw: -2s");
    });
  });

  describe('extractWheelInput', () => {
    it.each([
      ['https://www.tibia.com/community/?subtopic=wheelofdestinyplanner&code=M1Y2BgSJl2goGBwTsFSDAYeTNggv84AAA', 'tibia.com'],
      ['https://www.tibia.com/community/?subtopic=wheelofdestinyplanner&code=M1Y2BgSJl2goGBwTsFSDAYeTNggv84AAA#top', 'tibia.com'],
      ['  M1Y2BgSJl2goGBwTsFSDAYeTNggv84AAA  ', 'code'],
    ])('finds the code in %s', (text, source) => {
      expect(extractWheelInput(text)).toMatchObject({ code: MONK_CODE, source });
    });

    it.each(['', 'https://example.com', 'X1Y2AgDP7jAAA', 'K9Y2AgDP7jAAA', 'K1AAAAAAAAAAAAAA', 'K1' + 'A'.repeat(300)])('rejects %s with a pt-BR message', (text) => {
      expect(() => decodeWheelCode(extractWheelInput(text || ' ').code)).toThrow(WheelCodeError);
    });
  });
});
