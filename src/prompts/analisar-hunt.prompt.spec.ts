import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { buildAnalisarHuntPrompt } from './analisar-hunt.prompt.js';

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

function expectInOrder(text: string, terms: readonly string[]): void {
  const positions = terms.map((term) => text.indexOf(term));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
}

describe('analisar_hunt prompt', () => {
  it('parses the analyser, estimates targets and calculates, in that order', () => {
    const text = readText(buildAnalisarHuntPrompt());

    expectInOrder(text, ['tibia_parse_hunt_analyser', 'tibia_decode_share_link', 'tibia_estimate_creatures_hit', 'tibia_calculate_damage']);
  });

  it('says the analyser gives the mix, not the targets', () => {
    const text = readText(buildAnalisarHuntPrompt());

    expect(text).toContain('NÃO o número de alvos');
    expect(text).toMatch(/área, boss ou mista/);
  });
});
