import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { buildMontarBuildPrompt } from './montar-build.prompt.js';

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

function expectInOrder(text: string, terms: readonly string[]): void {
  const positions = terms.map((term) => text.indexOf(term));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
}

describe('montar_build prompt', () => {
  it('decodes a link, resolves names, calculates and shows the link, in that order', () => {
    const text = readText(buildMontarBuildPrompt());

    expectInOrder(text, ['tibia_decode_share_link', 'tibia_search_game_data', 'tibia_estimate_creatures_hit', 'tibia_calculate_damage']);
    expect(text).toContain('isDefaultEmptyState');
    expect(text).toContain('tibia_encode_share_link');
  });

  it('carries the core rules', () => {
    const text = readText(buildMontarBuildPrompt());

    expect(text).toContain('FINAIS da ficha');
    expect(text).toContain('Front Sweep ampliado');
    expect(text).toContain('"creatureMix"');
    expect(text).toContain('HP vermelho');
    expect(text).toContain('fallback-1');
  });

  it('carries the filling rules from the TibiaTools calculator guide', () => {
    const text = readText(buildMontarBuildPrompt());

    expect(text).toContain('crit base de 5% de chance e 10% de dano extra');
    expect(text).toContain('Deepling Staff');
    expect(text).toContain('2:1:1 dá o mesmo que 4:2:2');
    expect(text).toContain('Focus Mastery recebe como valor o id da spell');
    expect(text).toContain('https://tibiatools.io/tools/calculator/guide');
  });

  it('builds the rotation from the real cycle with tibia_build_rotation', () => {
    const text = readText(buildMontarBuildPrompt());

    expect(text).toContain('o ciclo que eu realmente uso, na ordem de cast');
    expect(text).toContain('Nunca invente a rotação');
  });

  it('opens the interactive form first and keeps the text interview as fallback', () => {
    const text = readText(buildMontarBuildPrompt());

    expect(text).toContain('Primeiro chame tibia_open_build_form');
    expect(text).toContain('Se o seu app não mostrar o formulário, siga a entrevista abaixo em texto');
  });

  it('asks for the weapon proficiency perks', () => {
    const text = readText(buildMontarBuildPrompt());

    expect(text).toContain('proficiência da arma: quais perks escolhi em cada nível');
    expect(text).toContain('não tem a árvore de proficiência de cada arma');
  });
});
