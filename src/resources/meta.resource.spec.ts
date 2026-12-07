import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it, vi } from 'vitest';
import { FixtureMetaRepository, loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { MetaResourceName, type MetaCatalog } from '../models/meta.models.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import {
  META_RESOURCE_URI_TEMPLATE,
  buildMetaResourceDocument,
  completeMetaResourceName,
  listMetaResources,
  registerMetaResource,
  type MetaResourceDocument,
} from './meta.resource.js';

function createDeps(meta: ToolDependencies['meta'] = new FixtureMetaRepository()): ToolDependencies {
  return fromPartial<ToolDependencies>({ meta, config: loadConfig({}) });
}

async function connectClient(deps: ToolDependencies): Promise<Client> {
  const server = new McpServer({ name: 'test-server', version: '0.0.0' });
  registerMetaResource(server, deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function readFirstText(result: ReadResourceResult): string {
  const content = result.contents[0];
  return content !== undefined && 'text' in content ? content.text : '';
}

function parseDocument(result: ReadResourceResult): MetaResourceDocument {
  return JSON.parse(readFirstText(result)) as MetaResourceDocument;
}

describe('meta resource', () => {
  describe('listing', () => {
    it('registers the tibia://meta/{resource} template', async () => {
      const client = await connectClient(createDeps());

      const result = await client.listResourceTemplates();

      expect(result.resourceTemplates.map((template) => template.uriTemplate)).toContain(META_RESOURCE_URI_TEMPLATE);
    });

    it('lists the nine concrete meta resources as JSON', async () => {
      const client = await connectClient(createDeps());

      const result = await client.listResources();

      expect(result.resources.map((resource) => resource.uri)).toEqual(
        Object.values(MetaResourceName).map((name) => `tibia://meta/${name}`),
      );
      expect(result.resources.every((resource) => resource.mimeType === 'application/json')).toBe(true);
    });

    it('describes every resource in Portuguese', () => {
      const result = listMetaResources();

      expect(result.resources).toHaveLength(9);
      expect(result.resources.every((resource) => (resource.description ?? '').length > 0)).toBe(true);
    });
  });

  describe('reading', () => {
    it.each(Object.values(MetaResourceName))('serves the %s items from the catalog', async (name) => {
      const catalog = loadFixtureCatalog();
      const client = await connectClient(createDeps());

      const result = await client.readResource({ uri: `tibia://meta/${name}` });

      const document = parseDocument(result);
      expect(document.resource).toBe(name);
      expect(document.count).toBe(catalog[name].length);
      expect(document.items).toEqual(catalog[name]);
      expect(result.contents[0]?.mimeType).toBe('application/json');
    });

    it('includes fingerprint, fetch time and staleness', async () => {
      const client = await connectClient(createDeps());

      const result = await client.readResource({ uri: 'tibia://meta/vocations' });

      expect(parseDocument(result)).toMatchObject({
        metaFingerprint: 'fixture-2026-12-05',
        fetchedAt: '2026-12-05T19:12:00.000Z',
        isStale: false,
      });
    });

    it('rejects an unknown resource name with a Portuguese message', async () => {
      const client = await connectClient(createDeps());

      const read = client.readResource({ uri: 'tibia://meta/mounts' });

      await expect(read).rejects.toThrow(/Recurso de dados desconhecido: "mounts"/);
    });

    it('propagates a catalog failure as a protocol error', async () => {
      const meta = { getCatalog: vi.fn().mockRejectedValue(new Error('engine down')) };
      const client = await connectClient(createDeps(meta));

      const read = client.readResource({ uri: 'tibia://meta/spells' });

      await expect(read).rejects.toThrow(/engine down/);
    });

    describe('when the URI variable arrives as a list', () => {
      function captureReadCallback(): (uri: URL, variables: Record<string, string | string[]>) => Promise<ReadResourceResult> {
        const registerResource = vi.fn();
        registerMetaResource(fromPartial<McpServer>({ registerResource }), createDeps());
        return registerResource.mock.calls[0]?.[3];
      }

      it('uses the first value', async () => {
        const read = captureReadCallback();

        const result = await read(new URL('tibia://meta/charms'), { resource: ['charms', 'spells'] });

        expect(parseDocument(result).resource).toBe('charms');
      });

      it('rejects an empty list', async () => {
        const read = captureReadCallback();

        const result = read(new URL('tibia://meta/'), { resource: [] });

        await expect(result).rejects.toThrow(/desconhecido: ""/);
      });

      it('rejects a missing variable', async () => {
        const read = captureReadCallback();

        const result = read(new URL('tibia://meta/'), {});

        await expect(result).rejects.toThrow(/desconhecido: ""/);
      });
    });
  });

  describe('completion', () => {
    it('completes resource names by prefix through the protocol', async () => {
      const client = await connectClient(createDeps());

      const result = await client.complete({
        ref: { type: 'ref/resource', uri: META_RESOURCE_URI_TEMPLATE },
        argument: { name: 'resource', value: 'S' },
      });

      expect(result.completion.values).toEqual(['stances', 'shields', 'spells']);
    });

    it('returns nothing for an unknown prefix', () => {
      const values = completeMetaResourceName('xyz');

      expect(values).toEqual([]);
    });
  });

  describe('buildMetaResourceDocument', () => {
    it('reports a stale catalog', () => {
      const catalog: MetaCatalog = { ...loadFixtureCatalog(), isStale: true };

      const document = buildMetaResourceDocument({ catalog, resource: MetaResourceName.Charms });

      expect(document.isStale).toBe(true);
      expect(document.description).toContain('Charms');
    });
  });
});
