import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { buildMedirAlvosPrompt } from './medir-alvos.prompt.js';

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

function expectInOrder(text: string, terms: readonly string[]): void {
  const positions = terms.map((term) => text.indexOf(term));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
}

describe('medir_alvos prompt', () => {
  it('walks through setup, privacy, classification and import', () => {
    const text = readText(buildMedirAlvosPrompt());

    expectInOrder(text, ['maxChatBacklogLength=10000', 'menos de 1 hora', 'nome do personagem', 'lucasporfz.github.io/classificador', 'tibia_measure_creatures_hit']);
    expect(text).toContain('tibia://guide/how-to-measure-creatures-hit');
    expect(text).toContain('Nunca colar o log bruto');
    expect(text).toContain('Classificador by Porfz');
  });
});
