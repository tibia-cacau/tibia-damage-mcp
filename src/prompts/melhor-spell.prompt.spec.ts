import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { buildMelhorSpellPrompt, parseCreaturesHitArgument } from './melhor-spell.prompt.js';

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

describe('melhor_spell prompt', () => {
  describe('parseCreaturesHitArgument', () => {
    it.each([
      ['5', 5],
      ['5,5', 5.5],
      [' 6.25 ', 6.25],
      ['', null],
      ['   ', null],
      [undefined, null],
      ['muitos', null],
      ['0', null],
      ['-2', null],
      ['Infinity', null],
    ])('parses %j as %j', (value, expected) => {
      expect(parseCreaturesHitArgument(value)).toBe(expected);
    });
  });

  it('uses the creatures hit given by the player as a user value', () => {
    const text = readText(buildMelhorSpellPrompt({ creaturesHit: '5,5' }));

    expect(text).toContain('creaturesHit = 5.5');
    expect(text).toContain('source "user"');
    expect(text).toContain('tibia_rank_spells');
  });

  it('asks and falls back to an estimate when no value is given', () => {
    const text = readText(buildMelhorSpellPrompt({}));

    expect(text).toContain('creaturesHit = "estimated"');
    expect(text).not.toContain('não é um número');
  });

  it('flags an invalid value before asking', () => {
    const text = readText(buildMelhorSpellPrompt({ creaturesHit: 'muitos' }));

    expect(text).toContain('O valor "muitos" não é um número de alvos válido.');
    expect(text).toContain('creaturesHit = "estimated"');
  });

  it('explains turn cooldown and non-linear spells', () => {
    const text = readText(buildMelhorSpellPrompt({ creaturesHit: '6' }));

    expect(text).toContain('requeried');
    expect(text).toContain('turnos de cooldown');
  });
});
