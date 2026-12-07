import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { buildCompararEquipamentoPrompt } from './comparar-equipamento.prompt.js';

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

function expectInOrder(text: string, terms: readonly string[]): void {
  const positions = terms.map((term) => text.indexOf(term));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
}

describe('comparar_equipamento prompt', () => {
  it('compares build A with build B using the item and shares both in one link', () => {
    const text = readText(buildCompararEquipamentoPrompt({ item: 'Falcon Bow' }));

    expect(text).toContain('trocar meu equipamento atual por: Falcon Bow');
    expectInOrder(text, ['tibia_decode_share_link', 'tibia_search_game_data', 'tibia_calculate_damage', 'tibia_encode_share_link']);
    expect(text).toContain('"atual vs Falcon Bow"');
  });

  it('keeps creatures hit and creature mix equal between builds', () => {
    const text = readText(buildCompararEquipamentoPrompt({ item: 'Falcon Bow' }));

    expect(text).toContain('mantenha iguais a rotação, os números de alvos (creaturesHit) e o creatureMix');
  });

  it('carries the fair-comparison and filling rules from the TibiaTools guide', () => {
    const text = readText(buildCompararEquipamentoPrompt({ item: 'Falcon Bow' }));

    expect(text).toContain('mude uma coisa só entre A e B');
    expect(text).toContain('crit base de 5% de chance e 10% de dano extra');
    expect(text).toContain('Falcon Bow, de shielding');
    expect(text).toContain('https://tibiatools.io/tools/calculator/guide');
  });
});
