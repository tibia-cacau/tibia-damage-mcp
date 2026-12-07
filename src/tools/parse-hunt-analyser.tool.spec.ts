import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import type { MetaRepository } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { MAX_KILL_LINES } from '../parsers/hunt-analyser.parser.js';
import { MAX_HUNT_ANALYSER_TEXT_LENGTH, PARSE_HUNT_ANALYSER_TOOL_NAME, registerParseHuntAnalyserTool } from './parse-hunt-analyser.tool.js';

type ParseStructuredContent = {
  readonly data: {
    readonly durationMinutes?: number;
    readonly creatureMix: readonly { readonly creature: string; readonly creatureId: number | null; readonly kills: number; readonly killRatio: number }[];
    readonly unmatched: readonly string[];
  };
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly credits: readonly string[] };
};

const catalog = loadFixtureCatalog();
const ENGLISH_SESSION = readFileSync(new URL('../../test/fixtures/hunt-analyser/session-en.txt', import.meta.url), 'utf8');

async function connect(meta: MetaRepository): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerParseHuntAnalyserTool(server, { engine: fromPartial({}), meta, config: loadConfig({}) });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function callParse(params: { readonly text: string; readonly meta?: MetaRepository }): Promise<CallToolResult> {
  const client = await connect(params.meta ?? { getCatalog: async () => catalog });

  const result = await client.callTool({ name: PARSE_HUNT_ANALYSER_TOOL_NAME, arguments: { text: params.text } });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): ParseStructuredContent {
  return result.structuredContent as ParseStructuredContent;
}

function allText(result: CallToolResult): string {
  return result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
}

describe('parse-hunt-analyser.tool', () => {
  describe('registerParseHuntAnalyserTool', () => {
    it('describes the output as the creature mix, not the creatures hit per spell', async () => {
      const client = await connect(fromPartial({}));

      const { tools } = await client.listTools();

      const tool = tools.find((candidate) => candidate.name === PARSE_HUNT_ANALYSER_TOOL_NAME);
      expect(tool?.description).toContain('MIX DE CRIATURAS');
      expect(tool?.description).toContain('NÃO informa quantas criaturas cada spell atinge');
      expect(tool?.description).toContain('killRatio');
      await client.close();
    });

    it('returns the creature mix, duration and credits', async () => {
      const result = await callParse({ text: ENGLISH_SESSION });

      expect(result.isError).toBeFalsy();
      expect(structured(result).data.durationMinutes).toBe(81);
      expect(structured(result).data.creatureMix).toHaveLength(4);
      expect(structured(result).data.creatureMix[0]).toMatchObject({ creature: 'Dragon Lord', creatureId: 208, kills: 1234 });
      expect(structured(result).data.unmatched).toEqual([]);
      expect(structured(result).warnings).toEqual([]);
      expect(structured(result).provenance.credits.join(' ')).toContain('Kikaro');
      expect(allText(result)).toContain('4 criatura(s), 1685 kills em 81 min.');
    });

    it('lists unmatched names and omits a missing duration', async () => {
      const result = await callParse({ text: 'Killed Monsters:\n3x qwxzz\n1x rat' });

      expect(structured(result).data).not.toHaveProperty('durationMinutes');
      expect(structured(result).data.unmatched).toEqual(['qwxzz']);
      expect(allText(result)).toContain('1 nome(s) sem correspondência');
    });

    it('explains an empty killed monsters section', async () => {
      const result = await callParse({ text: 'Killed Monsters:\nLooted Items:\n1x gold coin' });

      expect(result.isError).toBeFalsy();
      expect(structured(result).data.creatureMix).toEqual([]);
      expect(allText(result)).toContain('está vazia');
    });

    it('fails with a pt-BR message when there is no killed monsters section', async () => {
      const result = await callParse({ text: 'Loot: 1,000\nSupplies: 500' });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('Não encontrei a seção "Killed Monsters"');
      expect(allText(result)).not.toContain('Supplies');
    });

    it('warns about dropped lines and stale game data', async () => {
      const lines = Array.from({ length: MAX_KILL_LINES + 1 }, () => '1x rat');
      const staleCatalog = { ...catalog, isStale: true };

      const result = await callParse({ text: ['Killed Monsters:', ...lines].join('\n'), meta: { getCatalog: async () => staleCatalog } });

      expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.ExtraContentIgnored, WarningCode.StaleGameData]);
      expect(structured(result).warnings[0]?.message).toContain('1 linhas foram ignoradas');
    });

    it('returns isError when the game data cannot be loaded', async () => {
      const failing: MetaRepository = { getCatalog: async () => Promise.reject(new Error('offline')) };

      const result = await callParse({ text: ENGLISH_SESSION, meta: failing });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('offline');
    });

    it('rejects texts above 64 KB', async () => {
      const result = await callParse({ text: 'x'.repeat(MAX_HUNT_ANALYSER_TEXT_LENGTH + 1) });

      expect(result.isError).toBe(true);
    });
  });
});
