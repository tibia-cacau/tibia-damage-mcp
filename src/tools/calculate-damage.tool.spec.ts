import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GOLDEN_LINK_2_A } from '../../test/fixtures/build-inputs/golden-build-inputs.js';
import shareLinks from '../../test/fixtures/golden/share-links.json' with { type: 'json' };
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { FakeDamageEngine, loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import { CLASSIFICADOR_CREDIT, TIBIATOOLS_CREDIT } from '../constants/app.constants.js';
import { loadConfig } from '../config.js';
import { estimateCreaturesHit } from '../domain/creatures-hit.js';
import { decodeShareLink, encodeShareLink } from '../domain/link-codec.js';
import { DamageEngineError, DamageEngineErrorKind, type DamageEngine } from '../engine/damage-engine.js';
import type { BuildInput } from '../models/build-input.models.js';
import { Confidence, CreaturesHitSource } from '../models/creatures-hit.models.js';
import type { DamageRequest, DamageResponse } from '../models/damage-api.models.js';
import type { MetaCatalog } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { CALCULATE_DAMAGE_TOOL_NAME, registerCalculateDamageTool, type CalculateDamageData } from './calculate-damage.tool.js';

vi.mock('../domain/creatures-hit.js', () => ({ estimateCreaturesHit: vi.fn(() => []) }));

beforeEach(() => {
  vi.mocked(estimateCreaturesHit).mockReset();
});

type CalculateStructuredContent = {
  readonly data: CalculateDamageData;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly credits: readonly string[]; readonly metaFingerprint: string | null };
};

/** "Groundshaker base damage", given twice (12 and 12.5) in golden link 2. */
const GROUNDSHAKER_BASE_DAMAGE_PERK_ID = 51;
const catalog = loadFixtureCatalog();
const goldenCalls = loadGoldenCalls();

function goldenCall(link: number, build: 'A' | 'B'): (typeof goldenCalls)[number] {
  const call = goldenCalls.find((item) => item.link === link && item.build === build);
  if (!call) {
    throw new Error(`missing golden call ${link}${build}`);
  }
  return call;
}

function shareLinkUrl(name: string): string {
  const link = shareLinks.find((item) => item.name === name);
  if (!link) {
    throw new Error(`missing share link ${name}`);
  }
  return link.url;
}

const FLAT_RESPONSE: DamageResponse = {
  summary: { effectiveDamagePerTurn: 1000, effectiveDamagePerHit: 500, damageFromCharms: 0 },
  spells: [
    { id: 1, name: 'Auto-attack', raw: { min: 1, avg: 2, max: 3 }, effective: { avg: 100 } },
    { id: 2, name: 'Fierce Berserk', raw: { min: 1, avg: 2, max: 3 }, effective: { avg: 300 } },
    { id: 6, name: "Executioner's Throw (No Bonus)", raw: { min: 1, avg: 2, max: 3 }, effective: { avg: 200 } },
    { id: 8, name: "Executioner's Throw (Stage 2)", raw: { min: 1, avg: 2, max: 3 }, effective: { avg: 400 } },
  ],
};

async function callCalculate(params: {
  readonly args: Record<string, unknown>;
  readonly engine?: DamageEngine;
  readonly catalog?: MetaCatalog;
}): Promise<CallToolResult> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  const usedCatalog = params.catalog ?? catalog;
  registerCalculateDamageTool(server, {
    engine: params.engine ?? new FakeDamageEngine(),
    meta: { getCatalog: async () => usedCatalog },
    config: loadConfig({}),
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const result = await client.callTool({ name: CALCULATE_DAMAGE_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): CalculateStructuredContent {
  return result.structuredContent as CalculateStructuredContent;
}

function allText(result: CallToolResult): string {
  return result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
}

function warningCodes(result: CallToolResult): string[] {
  return structured(result).warnings.map((warning) => warning.code);
}

const SIMPLE_KNIGHT: BuildInput = {
  stats: { vocation: 'knight', level: 500 },
  creatureMix: [{ creature: 'Crypt Fiend' }],
  rotation: [{ spell: 'exori gran', creaturesHit: 5 }],
};

describe('calculate-damage.tool', () => {
  describe('registerCalculateDamageTool', () => {
    it('lists the tool with a description that explains units and both input modes', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerCalculateDamageTool(server, { engine: fromPartial({}), meta: fromPartial({}), config: loadConfig({}) });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { tools } = await client.listTools();

      const tool = tools.find((item) => item.name === CALCULATE_DAMAGE_TOOL_NAME);
      expect(tool?.description).toContain('POR CAST');
      expect(tool?.description).toContain('shareLink');
      expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
        expect.arrayContaining(['build', 'shareLink', 'whichBuild', 'creaturesHitDefaults', 'huntType', 'partyMode', 'spawn']),
      );
      await client.close();
    });
  });

  describe('build input', () => {
    it('sends the golden request (repeated perk summed) and returns per-part damage, the share link and credits', async () => {
      const golden = goldenCall(2, 'A');
      const engine = new FakeDamageEngine(() => golden.response);
      const goldenPerks = golden.request.perks ?? [];
      const summedPerks = goldenPerks
        .filter((perk, index) => goldenPerks.findIndex((item) => item.id === perk.id) === index)
        .map((perk) => (perk.id === GROUNDSHAKER_BASE_DAMAGE_PERK_ID ? { id: perk.id, value: 24.5 } : perk));
      const expectedRequest = { ...golden.request, perks: summedPerks };

      const result = await callCalculate({ args: { build: GOLDEN_LINK_2_A }, engine });

      const content = structured(result);
      expect(result.isError).toBeUndefined();
      expect(engine.requests).toEqual([expectedRequest]);
      expect(content.data.apiRequest).toEqual(expectedRequest);
      expect(content.data.summary.damagePerTurn).toBe(golden.response.summary.effectiveDamagePerTurn);
      expect(content.data.rotation).toHaveLength(6);
      expect(content.data.unattributedDpt).toBeCloseTo(931.98, 1);
      expect(decodeShareLink(content.data.shareLink).buildA).toEqual(expectedRequest);
      expect(content.provenance.credits).toContain(TIBIATOOLS_CREDIT);
      expect(content.provenance.credits).not.toContain(CLASSIFICADOR_CREDIT);
      expect(warningCodes(result)).toEqual([
        WarningCode.DuplicatePerksMerged,
        WarningCode.ElementalCharmUnattributed,
        WarningCode.UnmodeledMechanics,
      ]);
      expect(allText(result)).toContain('Dano efetivo por turno (DPT)');
      expect(allText(result)).toContain('Maior fatia: Fierce Berserk');
    });

    it('returns the questions and the split warning when a bundle total is split', async () => {
      const build: BuildInput = { ...SIMPLE_KNIGHT, rotation: [{ spell: 'exec', stage: 2, creaturesHit: 4 }] };

      const result = await callCalculate({ args: { build }, engine: new FakeDamageEngine(() => FLAT_RESPONSE) });

      const content = structured(result);
      expect(content.data.questions).toEqual([expect.objectContaining({ code: 'BUNDLE_SPLIT' })]);
      expect(content.data.apiRequest.rotation).toEqual([
        { id: 8, targets: 3.12, ratio: 1 },
        { id: 6, targets: 0.88, ratio: 1 },
      ]);
      expect(warningCodes(result)).toContain(WarningCode.BundleTargetsSplitAssumed);
      expect(allText(result)).toContain('1 pergunta(s)');
    });

    it('forwards the estimate options and credits the Classificador for Porfz defaults', async () => {
      vi.mocked(estimateCreaturesHit).mockReturnValue([
        {
          spellId: 2,
          spellName: 'Fierce Berserk',
          creaturesHit: 5.6,
          source: CreaturesHitSource.Default,
          confidence: Confidence.Medium,
          sourceDetail: 'porfz-study-2026-09',
        },
      ]);
      const build: BuildInput = { ...SIMPLE_KNIGHT, rotation: [{ spell: 'exori gran' }] };

      const result = await callCalculate({
        args: { build, huntType: 'area', partyMode: 'solo', spawn: 'Cobra Bastion' },
        engine: new FakeDamageEngine(() => FLAT_RESPONSE),
      });

      expect(structured(result).data.rotation[0]).toEqual(expect.objectContaining({ creaturesHit: 5.6, source: 'default' }));
      expect(structured(result).provenance.credits).toContain(CLASSIFICADOR_CREDIT);
      expect(estimateCreaturesHit).toHaveBeenCalledWith(
        expect.objectContaining({ vocation: 'knight', spellIds: [2], huntType: 'area', partyMode: 'solo', spawn: 'Cobra Bastion' }),
      );
    });

    it('returns the validation errors in pt-BR without calling the engine', async () => {
      const engine = new FakeDamageEngine(() => FLAT_RESPONSE);
      const build: BuildInput = { ...SIMPLE_KNIGHT, rotation: [{ spell: 'exori gran' }] };

      const result = await callCalculate({ args: { build, creaturesHitDefaults: 'none' }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('A build tem 1 problema(s)');
      expect(allText(result)).toContain('rotation[0].creaturesHit');
      expect(engine.requests).toEqual([]);
    });

    it('rejects negative values through the input schema', async () => {
      const build = { ...SIMPLE_KNIGHT, rotation: [{ spell: 'exori gran', creaturesHit: -2 }] };

      const result = await callCalculate({ args: { build } });

      expect(result.isError).toBe(true);
    });

    it.each([
      ['a name longer than 100 characters', { ...SIMPLE_KNIGHT, weapon: 'a'.repeat(101) }, {}],
      ['more than 50 rotation entries', { ...SIMPLE_KNIGHT, rotation: Array.from({ length: 51 }, () => ({ spell: 2 })) }, {}],
      ['a spawn longer than 100 characters', SIMPLE_KNIGHT, { spawn: 's'.repeat(101) }],
    ])('rejects %s through the input schema before any name matching', async (_description, build, extra) => {
      const engine = new FakeDamageEngine(() => FLAT_RESPONSE);

      const result = await callCalculate({ args: { build, ...extra }, engine });

      expect(result.isError).toBe(true);
      expect(engine.requests).toEqual([]);
    });

    it('warns about stale game data and omits the top spell when there is no rotation', async () => {
      const build: BuildInput = { stats: { vocation: 'knight' }, creatureMix: [{ creature: 140 }] };

      const result = await callCalculate({
        args: { build },
        engine: new FakeDamageEngine(() => FLAT_RESPONSE),
        catalog: { ...catalog, isStale: true },
      });

      expect(warningCodes(result)[0]).toBe(WarningCode.StaleGameData);
      expect(allText(result)).not.toContain('Maior fatia');
    });
  });

  describe('share link input', () => {
    it('calculates build B of a link with the request as-is and marks values as the player\'s', async () => {
      const engine = new FakeDamageEngine();

      const result = await callCalculate({ args: { shareLink: shareLinkUrl('link4-knight-sword'), whichBuild: 'B' }, engine });

      const golden = goldenCall(4, 'B');
      expect(engine.requests).toEqual([golden.request]);
      expect(structured(result).data.rotation[0]).toEqual(
        expect.objectContaining({ source: CreaturesHitSource.User, sourceDetail: 'link do TibiaTools' }),
      );
      expect(structured(result).data.questions).toEqual([]);
    });

    it('defaults to build A', async () => {
      const engine = new FakeDamageEngine();

      await callCalculate({ args: { shareLink: shareLinkUrl('link1-sorcerer') }, engine });

      expect(engine.requests).toEqual([goldenCall(1, 'A').request]);
    });

    it('warns when the link is the empty calculator', async () => {
      const result = await callCalculate({
        args: { shareLink: shareLinkUrl('empty-default') },
        engine: new FakeDamageEngine(() => FLAT_RESPONSE),
      });

      expect(warningCodes(result)).toEqual(
        expect.arrayContaining([WarningCode.EmptyShareLink, WarningCode.NoCreatureMix, WarningCode.UnmodeledMechanics]),
      );
    });

    it('warns that monk results are approximated', async () => {
      const monk: DamageRequest = { stats: { vocation: 'monk' }, rotation: [{ id: 56, targets: 5, ratio: 1 }], targets: [{ id: 140, ratio: 1 }] };

      const result = await callCalculate({
        args: { shareLink: encodeShareLink({ buildA: monk }) },
        engine: new FakeDamageEngine(() => FLAT_RESPONSE),
      });

      expect(warningCodes(result)).toContain(WarningCode.MonkApproximation);
      expect(warningCodes(result)).not.toContain(WarningCode.NoCreatureMix);
    });

    it('rejects links with negative creatures hit', async () => {
      const engine = new FakeDamageEngine(() => FLAT_RESPONSE);
      const negative: DamageRequest = { stats: { vocation: 'knight' }, rotation: [{ id: 2, targets: -3, ratio: 1 }] };

      const result = await callCalculate({ args: { shareLink: encodeShareLink({ buildA: negative }) }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('rotation[0].targets');
      expect(engine.requests).toEqual([]);
    });

    it('rejects links with negative stats', async () => {
      const engine = new FakeDamageEngine(() => FLAT_RESPONSE);
      const negative: DamageRequest = { stats: { vocation: 'knight', level: -100 } };

      const result = await callCalculate({ args: { shareLink: encodeShareLink({ buildA: negative }) }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('stats.level');
      expect(engine.requests).toEqual([]);
    });

    it('returns the pt-BR decoding error for an invalid link', async () => {
      const result = await callCalculate({ args: { shareLink: 'https://tibiatools.io/tools/calculator?s=!!!' } });

      expect(result.isError).toBe(true);
      expect(allText(result)).not.toContain('Erro inesperado');
    });
  });

  describe('errors', () => {
    it.each([
      { label: 'both build and shareLink', args: { build: SIMPLE_KNIGHT, shareLink: 'abc' } },
      { label: 'neither build nor shareLink', args: {} },
    ])('rejects $label', async ({ args }) => {
      const result = await callCalculate({ args });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('exatamente um entre "build" e "shareLink"');
    });

    it('maps engine failures to an isError result', async () => {
      const engine: DamageEngine = {
        calculate: async () => {
          throw new DamageEngineError({ kind: DamageEngineErrorKind.RateLimited, message: 'slow down' });
        },
      };

      const result = await callCalculate({ args: { build: SIMPLE_KNIGHT }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('limitando requisições');
    });
  });
});
