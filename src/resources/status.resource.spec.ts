import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it, vi } from 'vitest';
import { FixtureMetaRepository, loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import type { MetaCatalog, MetaRepository } from '../models/meta.models.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import { STATUS_RESOURCE_URI, buildServerStatus, registerStatusResource, type ServerStatus } from './status.resource.js';

const ENGINE_URL = 'http://127.0.0.1:21001/api/v1';
const FIXTURE_FETCHED_AT = '2026-12-05T19:12:00.000Z';
const NINETY_MINUTES_LATER = new Date('2026-12-05T20:42:30.000Z');

function createDeps(meta: MetaRepository = new FixtureMetaRepository()): ToolDependencies {
  return fromPartial<ToolDependencies>({ meta, config: loadConfig({ TIBIATOOLS_API_URL: ENGINE_URL }) });
}

function createCatalogRepository(overrides: Partial<MetaCatalog>): MetaRepository {
  const catalog: MetaCatalog = { ...loadFixtureCatalog(), ...overrides };
  return { getCatalog: async () => catalog };
}

async function connectClient(deps: ToolDependencies): Promise<Client> {
  const server = new McpServer({ name: 'test-server', version: '0.0.0' });
  registerStatusResource(server, deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function parseStatus(result: ReadResourceResult): ServerStatus {
  const content = result.contents[0];
  const text = content !== undefined && 'text' in content ? content.text : '';
  return JSON.parse(text) as ServerStatus;
}

describe('status resource', () => {
  describe('buildServerStatus', () => {
    it('reports a healthy catalog with its age in minutes', async () => {
      const deps = createDeps();

      const status = await buildServerStatus(deps, NINETY_MINUTES_LATER);

      expect(status).toMatchObject({
        engineUrl: ENGINE_URL,
        isMetaAvailable: true,
        metaFingerprint: 'fixture-2026-12-05',
        fetchedAt: FIXTURE_FETCHED_AT,
        metaAgeMinutes: 90,
        isFromCache: false,
        isStale: false,
        message: null,
        checkedAt: NINETY_MINUTES_LATER.toISOString(),
        licence: 'EUPL-1.2',
      });
      expect(status.credits[0]).toContain('TibiaTools');
    });

    it('explains a stale cache served from disk', async () => {
      const deps = createDeps(createCatalogRepository({ isStale: true, isFromCache: true }));

      const status = await buildServerStatus(deps, NINETY_MINUTES_LATER);

      expect(status.isStale).toBe(true);
      expect(status.isFromCache).toBe(true);
      expect(status.message).toMatch(/vencidos/);
    });

    it('returns a null age when fetchedAt is not a date', async () => {
      const deps = createDeps(createCatalogRepository({ fetchedAt: 'unknown' }));

      const status = await buildServerStatus(deps, NINETY_MINUTES_LATER);

      expect(status.metaAgeMinutes).toBeNull();
    });

    it('never reports a negative age for a clock in the past', async () => {
      const deps = createDeps();

      const status = await buildServerStatus(deps, new Date('2026-12-05T00:00:00.000Z'));

      expect(status.metaAgeMinutes).toBe(0);
    });

    it('turns a catalog error into an unavailable status instead of throwing', async () => {
      const deps = createDeps({ getCatalog: vi.fn().mockRejectedValue(new Error('timeout')) });

      const status = await buildServerStatus(deps, NINETY_MINUTES_LATER);

      expect(status).toMatchObject({
        isMetaAvailable: false,
        metaFingerprint: null,
        fetchedAt: null,
        metaAgeMinutes: null,
        isFromCache: false,
        isStale: false,
      });
      expect(status.message).toBe('Não foi possível carregar os dados do jogo do motor do TibiaTools: timeout');
    });

    it('describes a non-Error rejection', async () => {
      const deps = createDeps({ getCatalog: vi.fn().mockRejectedValue('ECONNREFUSED') });

      const status = await buildServerStatus(deps, NINETY_MINUTES_LATER);

      expect(status.message).toContain('ECONNREFUSED');
    });
  });

  describe('protocol', () => {
    it('lists tibia://status as JSON', async () => {
      const client = await connectClient(createDeps());

      const result = await client.listResources();

      expect(result.resources).toContainEqual(expect.objectContaining({ uri: STATUS_RESOURCE_URI, mimeType: 'application/json' }));
    });

    it('serves the status of a healthy server', async () => {
      const client = await connectClient(createDeps());

      const result = await client.readResource({ uri: STATUS_RESOURCE_URI });

      expect(parseStatus(result)).toMatchObject({ engineUrl: ENGINE_URL, isMetaAvailable: true, metaFingerprint: 'fixture-2026-12-05' });
    });

    it('still answers when the engine is down', async () => {
      const client = await connectClient(createDeps({ getCatalog: vi.fn().mockRejectedValue(new Error('offline')) }));

      const result = await client.readResource({ uri: STATUS_RESOURCE_URI });

      expect(parseStatus(result).isMetaAvailable).toBe(false);
    });
  });
});
