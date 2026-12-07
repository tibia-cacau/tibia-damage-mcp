import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import { registerPrompts } from './index.js';

async function connectClient(): Promise<Client> {
  const server = new McpServer({ name: 'test-server', version: '0.0.0' });
  registerPrompts(server, fromPartial<ToolDependencies>({}));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function readText(result: GetPromptResult): string {
  const content = result.messages[0]?.content;
  return content?.type === 'text' ? content.text : '';
}

describe('registerPrompts', () => {
  it('lists the five pt-BR prompts with their arguments', async () => {
    const client = await connectClient();

    const result = await client.listPrompts();

    const summary = result.prompts.map((prompt) => ({
      name: prompt.name,
      arguments: (prompt.arguments ?? []).map((argument) => ({ name: argument.name, required: argument.required ?? false })),
    }));
    expect(summary).toEqual([
      { name: 'montar_build', arguments: [] },
      { name: 'analisar_hunt', arguments: [] },
      { name: 'melhor_spell', arguments: [{ name: 'creaturesHit', required: false }] },
      { name: 'comparar_equipamento', arguments: [{ name: 'item', required: true }] },
      { name: 'medir_alvos', arguments: [] },
    ]);
  });

  it.each([
    ['montar_build', {}, 'tibia_calculate_damage'],
    ['analisar_hunt', {}, 'tibia_parse_hunt_analyser'],
    ['melhor_spell', { creaturesHit: '6' }, 'tibia_rank_spells'],
    ['comparar_equipamento', { item: 'Falcon Bow' }, 'tibia_encode_share_link'],
    ['medir_alvos', {}, 'tibia_measure_creatures_hit'],
  ])('serves %s as a single user message', async (name, args, expectedTool) => {
    const client = await connectClient();

    const result = await client.getPrompt({ name, arguments: args });

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.role).toBe('user');
    expect(readText(result)).toContain(expectedTool);
  });

  it('rejects comparar_equipamento without an item', async () => {
    const client = await connectClient();

    const result = client.getPrompt({ name: 'comparar_equipamento', arguments: {} });

    await expect(result).rejects.toThrow();
  });
});
