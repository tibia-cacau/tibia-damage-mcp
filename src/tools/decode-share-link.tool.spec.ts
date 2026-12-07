import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import { loadConfig } from '../config.js';
import { TIBIATOOLS_CREDIT } from '../constants/app.constants.js';
import type { MetaCatalog, MetaRepository } from '../models/meta.models.js';
import { encodeShareLink } from '../domain/link-codec.js';
import { WarningCode } from '../models/tool-result.models.js';
import {
  DECODE_SHARE_LINK_TOOL_NAME,
  describeBuild,
  registerDecodeShareLinkTool,
  type DecodeShareLinkData,
} from './decode-share-link.tool.js';

/** Shape of `structuredContent`; a type alias so the SDK record type can be narrowed to it. */
type DecodeStructuredContent = {
  readonly data: DecodeShareLinkData;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly engineUrl: string; readonly credits: readonly string[] };
};

interface ShareLinkFixture {
  readonly name: string;
  readonly url: string;
  readonly goldenLink?: number;
}

const LINKS_FILE = fileURLToPath(new URL('../../test/fixtures/golden/share-links.json', import.meta.url));
const LINKS = JSON.parse(readFileSync(LINKS_FILE, 'utf8')) as ShareLinkFixture[];
const catalog = loadFixtureCatalog();

function linkUrl(name: string): string {
  return LINKS.find((link) => link.name === name)?.url ?? '';
}

async function callDecode(params: { readonly url: string; readonly meta?: MetaRepository }): Promise<CallToolResult> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerDecodeShareLinkTool(server, {
    engine: fromPartial({}),
    meta: params.meta ?? { getCatalog: async () => catalog },
    config: loadConfig({}),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const result = await client.callTool({ name: DECODE_SHARE_LINK_TOOL_NAME, arguments: { url: params.url } });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): DecodeStructuredContent {
  return result.structuredContent as DecodeStructuredContent;
}

function firstText(result: CallToolResult): string {
  const [first] = result.content;
  return first?.type === 'text' ? first.text : '';
}

describe('decode-share-link.tool', () => {
  describe('registerDecodeShareLinkTool', () => {
    it('exposes the tool with a url input and a description of the targets semantics', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerDecodeShareLinkTool(server, { engine: fromPartial({}), meta: fromPartial({}), config: loadConfig({}) });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { tools } = await client.listTools();

      await client.close();
      const tool = tools.find((candidate) => candidate.name === DECODE_SHARE_LINK_TOOL_NAME);
      expect(tool?.inputSchema.required).toEqual(['url']);
      expect(tool?.description).toContain('criaturas atingidas POR CAST');
      expect(tool?.description).toContain('NÃO é número de alvos');
    });
  });

  describe('tool call', () => {
    it('returns both builds as the exact API requests of the golden link', async () => {
      const golden = loadGoldenCalls().filter((call) => call.link === 2);

      const result = await callDecode({ url: linkUrl('link2-knight-axe') });

      const { data } = structured(result);
      expect(result.isError).toBeUndefined();
      expect(JSON.stringify(data.buildA.request)).toBe(JSON.stringify(golden.find((call) => call.build === 'A')?.request));
      expect(JSON.stringify(data.buildB.request)).toBe(JSON.stringify(golden.find((call) => call.build === 'B')?.request));
      expect(data).toMatchObject({ version: 2, sourceVersion: 2, isDefaultEmptyState: false, showSecondBuild: true, buildName: '' });
    });

    it('resolves the names of the sorcerer build', async () => {
      const result = await callDecode({ url: linkUrl('link1-sorcerer') });

      const { readable } = structured(result).data.buildA;
      expect(readable.vocation).toBe('Sorcerer');
      expect(readable.level).toBe(1825);
      expect(readable.weapon?.name).toEqual(expect.any(String));
      expect(readable.shield).toEqual({ id: 49, name: expect.any(String) });
      expect(readable.ammo).toBeNull();
      expect(readable.stances).toEqual([{ id: 7, name: expect.any(String) }]);
      expect(readable.perks[0]).toEqual({ id: 26, name: expect.any(String), value: 2 });
      expect(readable.rotation[0]).toEqual({
        spellId: 26,
        spellName: 'Great Death Beam (Central)',
        targetsLabel: 'Central',
        creaturesHit: 2.44,
        ratio: 10,
      });
      expect(readable.creatureMix[0]).toEqual({
        creatureId: 454,
        creatureName: expect.any(String),
        ratio: 2.22366,
        charm: { id: 5, name: expect.any(String), tier: 2 },
      });
    });

    it('reads ammo and creatures without charm of the paladin build', async () => {
      const result = await callDecode({ url: linkUrl('link3-paladin') });

      const { readable } = structured(result).data.buildA;
      expect(readable.ammo).toEqual({ id: 27, name: expect.any(String) });
      expect(readable.shield).toBeNull();
      expect(readable.creatureMix[0]?.charm).toBeNull();
    });

    it('summarizes both builds in pt-BR and credits TibiaTools', async () => {
      const result = await callDecode({ url: linkUrl('link3-paladin') });

      expect(firstText(result)).toContain('Build A: Paladin nível 990');
      expect(firstText(result)).toContain('Build B: Paladin nível 990');
      expect(structured(result).provenance.credits).toContain(TIBIATOOLS_CREDIT);
      expect(structured(result).warnings).toEqual([]);
    });

    it('warns about the empty default link', async () => {
      const result = await callDecode({ url: linkUrl('empty-default') });

      const content = structured(result);
      expect(content.data.isDefaultEmptyState).toBe(true);
      expect(content.warnings.map((warning) => warning.code)).toEqual([WarningCode.EmptyShareLink]);
      expect(content.warnings[0]?.message).toContain('build preenchida');
      expect(firstText(result)).toContain('calculadora vazia');
    });

    it('warns when the game data came from a stale cache', async () => {
      const staleCatalog: MetaCatalog = { ...catalog, isStale: true };

      const result = await callDecode({ url: linkUrl('link4-knight-sword'), meta: { getCatalog: async () => staleCatalog } });

      expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.StaleGameData]);
    });

    it('returns a pt-BR error for an invalid link', async () => {
      const result = await callDecode({ url: 'https://tibiatools.io/tools/calculator' });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('parâmetro "s"');
    });

    it('returns an error result when the game data cannot be loaded', async () => {
      const meta: MetaRepository = {
        getCatalog: async () => {
          throw new Error('offline');
        },
      };

      const result = await callDecode({ url: linkUrl('link1-sorcerer'), meta });

      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('offline');
    });
  });

  describe('describeBuild', () => {
    it('keeps unknown ids with a null name and applies the API defaults', () => {
      const readable = describeBuild({
        request: {
          stats: { vocation: 'knight' },
          weapon: { id: 999_999 },
          rotation: [{ id: 999_999 }],
          targets: [{ id: 999_999, charmId: 999_999, charmTier: 1 }],
        },
        catalog: { ...catalog, vocations: [] },
      });

      expect(readable).toEqual({
        vocation: 'knight',
        level: null,
        weapon: { id: 999_999, name: null },
        ammo: null,
        shield: null,
        stances: [],
        perks: [],
        rotation: [{ spellId: 999_999, spellName: null, targetsLabel: null, creaturesHit: 1, ratio: 1 }],
        creatureMix: [{ creatureId: 999_999, creatureName: null, ratio: 1, charm: { id: 999_999, name: null, tier: 1 } }],
      });
    });

    it('returns empty lists for a build without weapon, rotation or creatures', () => {
      const readable = describeBuild({ request: { stats: { vocation: 'druid', level: 300 } }, catalog });

      expect(readable).toMatchObject({ vocation: 'Druid', level: 300, weapon: null, rotation: [], creatureMix: [] });
    });

    it('summarizes a build without level or known weapon', async () => {
      const url = encodeShareLink({ buildA: { stats: { vocation: 'knight' }, weapon: { id: 999_999 } }, buildName: 'Teste' });

      const result = await callDecode({ url });

      expect(firstText(result)).toBe('Link "Teste" decodificado. Build A: Knight nível não informado, arma não identificada, 0 spell(s) na rotação.');
    });
  });
});
