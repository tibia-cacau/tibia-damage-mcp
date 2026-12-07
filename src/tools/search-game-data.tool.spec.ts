import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { DamageEngineError, DamageEngineErrorKind } from '../engine/damage-engine.js';
import type { MetaCatalog, MetaRepository } from '../models/meta.models.js';
import { MetaResourceName } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { registerSearchGameDataTool, SEARCH_GAME_DATA_TOOL_NAME, searchCatalog } from './search-game-data.tool.js';

type SearchStructuredContent = {
  readonly data: {
    readonly resource: string;
    readonly items: readonly { readonly id: number | string; readonly name: string; readonly score?: number; readonly incantation?: string }[];
    readonly total: number;
  };
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly engineUrl: string; readonly credits: readonly string[]; readonly metaFingerprint: string | null };
};

const catalog = loadFixtureCatalog();

async function callSearch(params: {
  readonly args: Record<string, unknown>;
  readonly meta?: MetaRepository;
}): Promise<CallToolResult> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerSearchGameDataTool(server, {
    engine: fromPartial({}),
    meta: params.meta ?? { getCatalog: async () => catalog },
    config: loadConfig({}),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const result = await client.callTool({ name: SEARCH_GAME_DATA_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): SearchStructuredContent {
  return result.structuredContent as SearchStructuredContent;
}

function firstText(result: CallToolResult): string {
  const [first] = result.content;
  return first?.type === 'text' ? first.text : '';
}

describe('search-game-data.tool', () => {
  describe('registerSearchGameDataTool', () => {
    it('exposes the tool with a description of every resource', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerSearchGameDataTool(server, { engine: fromPartial({}), meta: fromPartial({}), config: loadConfig({}) });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { tools } = await client.listTools();

      const tool = tools.find((candidate) => candidate.name === SEARCH_GAME_DATA_TOOL_NAME);
      expect(tool?.description).toContain('encantamento');
      for (const resource of Object.values(MetaResourceName)) {
        expect(tool?.description).toContain(`${resource}:`);
      }
      await client.close();
    });

    it('lists items in API order with the default limit when there is no query', async () => {
      const result = await callSearch({ args: { resource: 'creatures' } });

      expect(result.isError).toBeFalsy();
      expect(structured(result).data.items).toHaveLength(20);
      expect(structured(result).data.total).toBe(catalog.creatures.length);
      expect(structured(result).data.items[0]?.score).toBeUndefined();
      expect(firstText(result)).toBe(`20 de ${catalog.creatures.length} itens de "creatures".`);
    });

    it('finds a spell by incantation and reports it', async () => {
      const result = await callSearch({ args: { resource: 'spells', query: 'exori amp kor', limit: 3 } });

      expect(structured(result).data.items[0]).toMatchObject({ id: 6, score: 1, incantation: 'exori amp kor' });
      expect(firstText(result)).toContain('para "exori amp kor"');
    });

    it('attaches provenance with the TibiaTools credit and no warnings for fresh data', async () => {
      const result = await callSearch({ args: { resource: 'charms', query: 'zap' } });

      expect(structured(result).warnings).toEqual([]);
      expect(structured(result).provenance.metaFingerprint).toBe(catalog.fingerprint);
      expect(structured(result).provenance.credits.join(' ')).toContain('Kikaro');
    });

    it('warns when the game data is stale', async () => {
      const staleCatalog: MetaCatalog = { ...catalog, isStale: true };

      const result = await callSearch({
        args: { resource: 'vocations' },
        meta: { getCatalog: async () => staleCatalog },
      });

      expect(structured(result).warnings).toEqual([
        { code: WarningCode.StaleGameData, message: expect.stringContaining(catalog.fetchedAt) },
      ]);
    });

    it('reports when nothing matches', async () => {
      const result = await callSearch({ args: { resource: 'charms', query: 'qwxz' } });

      expect(structured(result).data).toEqual({ resource: 'charms', items: [], total: 0 });
      expect(firstText(result)).toBe('Nenhum item de "charms" encontrado para "qwxz".');
    });

    it('returns an error result when the catalog cannot be loaded', async () => {
      const failingMeta: MetaRepository = {
        getCatalog: async () => {
          throw new DamageEngineError({ kind: DamageEngineErrorKind.Unavailable, message: 'down' });
        },
      };

      const result = await callSearch({ args: { resource: 'spells' }, meta: failingMeta });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('indisponível');
    });

    it('rejects a query longer than 100 characters', async () => {
      const result = await callSearch({ args: { resource: 'creatures', query: 'a'.repeat(101) } });

      expect(result.isError).toBe(true);
    });

    it('rejects a limit above 50', async () => {
      const result = await callSearch({ args: { resource: 'spells', limit: 51 } });

      expect(result.isError).toBe(true);
    });
  });

  describe('searchCatalog', () => {
    it('keeps only spells of the requested vocation', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Spells, vocation: 'druid', limit: 50 } });

      const druidSpells = catalog.spells.filter((spell) => spell.vocations.includes('druid'));
      expect(result.total).toBe(druidSpells.length);
      expect(result.items.map((item) => item.id)).not.toContain(2);
    });

    it('filters stances by their single vocation field', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Stances, vocation: 'monk', limit: 50 } });

      expect(result.items.map((item) => item.name)).toEqual(['Virtue of Justice', 'Virtue of Harmony', 'Virtue of Sustain']);
    });

    it('keeps items without vocation information', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Ammo, vocation: 'knight', limit: 50 } });

      expect(result.total).toBe(catalog.ammo.length);
    });

    it('restricts to the given ids', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Spells, ids: [26, 73, 9999], limit: 20 } });

      expect(result.items.map((item) => item.id)).toEqual([26, 73]);
      expect(result.items[0]).toMatchObject({ incantation: 'exevo max mort' });
      expect(result.items[1]).not.toHaveProperty('incantation');
    });

    it('combines the query with filters and counts matches before the limit', () => {
      const result = searchCatalog({
        catalog,
        args: { resource: MetaResourceName.Spells, query: 'strike', vocation: 'sorcerer', limit: 2 },
      });

      expect(result.items).toHaveLength(2);
      expect(result.total).toBeGreaterThan(2);
      expect(result.items.every((item) => (item.score ?? 0) > 0)).toBe(true);
    });

    it('treats a blank query as no query', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Shields, query: '   ', limit: 5 } });

      expect(result.items).toHaveLength(5);
      expect(result.total).toBe(catalog.shields.length);
    });

    it('resolves pt-BR creature aliases in the query', () => {
      const result = searchCatalog({ catalog, args: { resource: MetaResourceName.Creatures, query: 'Dragão', limit: 1 } });

      expect(result.items[0]).toMatchObject({ id: 206, score: 1 });
      expect(result.items[0]).not.toHaveProperty('incantation');
    });
  });
});
