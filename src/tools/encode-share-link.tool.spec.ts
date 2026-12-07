import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { TIBIATOOLS_CREDIT } from '../constants/app.constants.js';
import { decodeShareLink } from '../domain/link-codec.js';
import type { MetaCatalog, MetaRepository } from '../models/meta.models.js';
import { ENCODE_SHARE_LINK_TOOL_NAME, registerEncodeShareLinkTool, type EncodeShareLinkData } from './encode-share-link.tool.js';

/** Shape of `structuredContent`; a type alias so the SDK record type can be narrowed to it. */
type EncodeStructuredContent = {
  readonly data: EncodeShareLinkData;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly credits: readonly string[]; readonly metaFingerprint: string | null };
};

interface ShareLinkFixture {
  readonly name: string;
  readonly url: string;
}

const LINKS_FILE = fileURLToPath(new URL('../../test/fixtures/golden/share-links.json', import.meta.url));
const LINKS = JSON.parse(readFileSync(LINKS_FILE, 'utf8')) as ShareLinkFixture[];
const catalog = loadFixtureCatalog();

async function callEncode(params: { readonly args: Record<string, unknown>; readonly meta?: MetaRepository }): Promise<CallToolResult> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerEncodeShareLinkTool(server, {
    engine: fromPartial({}),
    meta: params.meta ?? { getCatalog: async () => catalog },
    config: loadConfig({}),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const result = await client.callTool({ name: ENCODE_SHARE_LINK_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): EncodeStructuredContent {
  return result.structuredContent as EncodeStructuredContent;
}

function firstText(result: CallToolResult): string {
  const [first] = result.content;
  return first?.type === 'text' ? first.text : '';
}

describe('encode-share-link.tool', () => {
  describe('registerEncodeShareLinkTool', () => {
    it('exposes buildA as required and buildB and buildName as optional', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerEncodeShareLinkTool(server, { engine: fromPartial({}), meta: fromPartial({}), config: loadConfig({}) });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { tools } = await client.listTools();

      await client.close();
      const tool = tools.find((candidate) => candidate.name === ENCODE_SHARE_LINK_TOOL_NAME);
      expect(tool?.inputSchema.required).toEqual(['buildA']);
      expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(['buildA', 'buildB', 'buildName']);
      expect(tool?.description).toContain('NÃO é número de alvos');
    });
  });

  describe('tool call', () => {
    it.each(LINKS)('reproduces the user link $name from its decoded builds', async (link) => {
      const decoded = decodeShareLink(link.url);
      const args = decoded.showSecondBuild ? { buildA: decoded.buildA, buildB: decoded.buildB } : { buildA: decoded.buildA };

      const result = await callEncode({ args });

      expect(result.isError).toBeUndefined();
      expect(structured(result).data.url).toBe(link.url);
    });

    it('summarizes the link in pt-BR and credits TibiaTools', async () => {
      const decoded = decodeShareLink(LINKS[1]?.url ?? '');

      const result = await callEncode({ args: { buildA: decoded.buildA, buildB: decoded.buildB, buildName: 'Sorc 1825' } });

      const content = structured(result);
      expect(firstText(result)).toBe(`Link da calculadora do TibiaTools gerado (comparação A vs B): ${content.data.url}`);
      expect(decodeShareLink(content.data.url).buildName).toBe('Sorc 1825');
      expect(content.provenance.credits).toContain(TIBIATOOLS_CREDIT);
      expect(content.provenance.metaFingerprint).toBe(catalog.fingerprint);
      expect(content.warnings).toEqual([]);
    });

    it('still builds the link when the game data is unavailable', async () => {
      const meta: MetaRepository = {
        getCatalog: async () => {
          throw new Error('offline');
        },
      };

      const result = await callEncode({ args: { buildA: { stats: { vocation: 'knight' }, rotation: [{ id: 8 }, { id: 6 }] } }, meta });

      const content = structured(result);
      expect(firstText(result)).toContain('Link da calculadora do TibiaTools gerado: https://tibiatools.io/tools/calculator?s=');
      expect(decodeShareLink(content.data.url).layout.rotationOrder).toEqual([8, 6]);
      expect(content.provenance.metaFingerprint).toBeNull();
    });

    it('returns a pt-BR error for an imbuement value that is not a tier', async () => {
      const result = await callEncode({ args: { buildA: { stats: { vocation: 'knight', imbuementValue: 0.3 } } } });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('Valor de imbuement inválido');
    });

    it('returns an error result for unexpected failures', async () => {
      const brokenCatalog = fromPartial<MetaCatalog>({ fingerprint: 'x', fetchedAt: 'y', isFromCache: false });
      Object.defineProperty(brokenCatalog, 'spells', {
        get: () => {
          throw new Error('broken catalog');
        },
      });

      const result = await callEncode({ args: { buildA: { stats: { vocation: 'knight' } } }, meta: { getCatalog: async () => brokenCatalog } });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('broken catalog');
    });

    it('rejects a build without vocation through input validation', async () => {
      const result = await callEncode({ args: { buildA: { stats: { level: 8 } } } });

      expect(result.isError).toBe(true);
    });
  });
});
