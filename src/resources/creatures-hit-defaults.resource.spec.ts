import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { BUNDLE_SPLIT_RULES } from '../constants/bundle-split.constants.js';
import { CREATURES_HIT_DEFAULT_ROWS, type CreaturesHitDefaultTableRow } from '../domain/creatures-hit.js';
import { HuntType } from '../models/creatures-hit.models.js';
import type { MetaRepository } from '../models/meta.models.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import {
  buildCreaturesHitDefaultsDocument,
  CREATURES_HIT_DEFAULTS_RESOURCE_URI,
  registerCreaturesHitDefaultsResource,
  type CreaturesHitDefaultsDocument,
} from './creatures-hit-defaults.resource.js';

const catalog = loadFixtureCatalog();

function createDeps(meta: MetaRepository): ToolDependencies {
  return { engine: fromPartial({}), meta, config: loadConfig({}) };
}

function syntheticRow(permission: CreaturesHitDefaultTableRow['permission']): CreaturesHitDefaultTableRow {
  return { spellId: 22, creaturesHit: 6, vocation: 'sorcerer', huntType: HuntType.Area, source: 'teste', permission, recordedAt: '2026-12-05' };
}

describe('creatures-hit-defaults.resource', () => {
  describe('registerCreaturesHitDefaultsResource', () => {
    it('serves the default table with spell names, rules and split fractions', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerCreaturesHitDefaultsResource(server, createDeps({ getCatalog: async () => catalog }));
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { resources } = await client.listResources();
      const result = await client.readResource({ uri: CREATURES_HIT_DEFAULTS_RESOURCE_URI });

      const [content] = result.contents;
      const document = JSON.parse(content && 'text' in content ? content.text : '{}') as CreaturesHitDefaultsDocument;
      expect(resources.map((resource) => resource.uri)).toContain(CREATURES_HIT_DEFAULTS_RESOURCE_URI);
      expect(content?.mimeType).toBe('application/json');
      expect(document.rows).toHaveLength(CREATURES_HIT_DEFAULT_ROWS.length);
      expect(document.rows.find((row) => row.spellId === 2)).toMatchObject({ spellName: 'Fierce Berserk', creaturesHit: 6, permission: 'granted' });
      expect(document.bundleSplitRules).toEqual(BUNDLE_SPLIT_RULES);
      expect(document.precedence).toHaveLength(4);
      expect(document.rangeRule).toContain('30 casts');
      expect(document.rangeRule).toContain('nenhuma faixa é inventada');
      await client.close();
    });
  });

  describe('buildCreaturesHitDefaultsDocument', () => {
    it('never serves rows still waiting for permission', async () => {
      const deps = createDeps({ getCatalog: async () => catalog });

      const document = await buildCreaturesHitDefaultsDocument({ deps, rows: [syntheticRow('granted'), syntheticRow('pending')] });

      expect(document.rows.map((row) => row.permission)).toEqual(['granted']);
      expect(document.rows[0]?.spellName).toBe('Great Fire Wave');
    });

    it('still serves the rows without spell names when the game data is unavailable', async () => {
      const deps = createDeps({ getCatalog: async () => Promise.reject(new Error('offline')) });

      const document = await buildCreaturesHitDefaultsDocument({ deps });

      expect(document.rows.length).toBeGreaterThan(0);
      expect(document.rows.every((row) => row.spellName === null)).toBe(true);
    });
  });
});
