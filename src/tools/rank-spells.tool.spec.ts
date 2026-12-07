import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { FakeDamageEngine, loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import { loadConfig } from '../config.js';
import { estimateCreaturesHit } from '../domain/creatures-hit.js';
import { DamageEngineError, DamageEngineErrorKind, type DamageEngine } from '../engine/damage-engine.js';
import type { BuildInput } from '../models/build-input.models.js';
import { Confidence, CreaturesHitSource, type CreaturesHitEstimate } from '../models/creatures-hit.models.js';
import type { DamageRequest, DamageResponse } from '../models/damage-api.models.js';
import type { MetaCatalog } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import {
  RANK_SPELLS_TOOL_NAME,
  RankMethod,
  registerRankSpellsTool,
  SpellTargeting,
  spellTargeting,
  type RankedSpell,
  type RankSpellsData,
} from './rank-spells.tool.js';

vi.mock('../domain/creatures-hit.js', () => ({ estimateCreaturesHit: vi.fn(() => []) }));

beforeEach(() => {
  vi.mocked(estimateCreaturesHit).mockReset();
});

type RankStructuredContent = {
  readonly data: RankSpellsData;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
};

const catalog = loadFixtureCatalog();

function goldenResponse(link: number): DamageResponse {
  const call = loadGoldenCalls().find((item) => item.link === link && item.build === 'A');
  if (!call) {
    throw new Error(`missing golden call ${link}`);
  }
  return call.response;
}

function estimate(spellId: number, creaturesHit: number, source = CreaturesHitSource.Default): CreaturesHitEstimate {
  return { spellId, spellName: `Spell ${spellId}`, creaturesHit, source, confidence: Confidence.Medium, sourceDetail: 'tibiatools guide' };
}

async function callRank(params: {
  readonly args: Record<string, unknown>;
  readonly engine: DamageEngine;
  readonly catalog?: MetaCatalog;
}): Promise<CallToolResult> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  const usedCatalog = params.catalog ?? catalog;
  registerRankSpellsTool(server, { engine: params.engine, meta: { getCatalog: async () => usedCatalog }, config: loadConfig({}) });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const result = await client.callTool({ name: RANK_SPELLS_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): RankStructuredContent {
  return result.structuredContent as RankStructuredContent;
}

function ranked(result: CallToolResult, spellId: number): RankedSpell | undefined {
  return structured(result).data.ranking.find((item) => item.spellId === spellId);
}

function warningCodes(result: CallToolResult): string[] {
  return structured(result).warnings.map((warning) => warning.code);
}

function allText(result: CallToolResult): string {
  return result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
}

const KNIGHT: BuildInput = {
  stats: { vocation: 'knight', level: 1000, skill: 150 },
  weapon: 'Moonsilver Axe',
  creatureMix: [{ creature: 'Crypt Fiend', charm: 'Poison', charmTier: 2 }],
};

const SORCERER: BuildInput = {
  stats: { vocation: 'sorcerer', level: 1000, magicLevel: 150 },
  creatureMix: [{ creature: 140 }],
  perks: [{ perk: 'Focus mastery', value: 26 }],
  rotation: [{ spell: 'gdb', stage: 3, creaturesHitByPart: { Central: 2.4, Sides: 5.5 }, ratio: 10 }],
};

/** Engine whose second call (the non-linear requery) doubles every beam's damage, to tell the two calls apart. */
function sorcererEngine(): FakeDamageEngine {
  const base = goldenResponse(1);
  return new FakeDamageEngine((request) => {
    const isRequery = (request.rotation ?? []).some((entry) => entry.id === 25);
    if (!isRequery) {
      return base;
    }
    return { ...base, spells: base.spells.map((spell) => ({ ...spell, effective: { avg: spell.effective.avg * 2 } })) };
  });
}

describe('rank-spells.tool', () => {
  describe('registerRankSpellsTool', () => {
    it('lists the tool with the ranking formula in the description', async () => {
      const server = new McpServer({ name: 'test', version: '0.0.0' });
      registerRankSpellsTool(server, { engine: fromPartial({}), meta: fromPartial({}), config: loadConfig({}) });
      const client = new Client({ name: 'test-client', version: '0.0.0' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const { tools } = await client.listTools();

      expect(tools.find((item) => item.name === RANK_SPELLS_TOOL_NAME)?.description).toContain('perTurnSlot = perTarget × creaturesHit ÷ turnCooldown');
      await client.close();
    });
  });

  describe('ranking with a fixed creatures hit', () => {
    it('ranks the knight spells by perTarget × N with single-target spells at 1', async () => {
      const engine = new FakeDamageEngine(() => goldenResponse(2));

      const result = await callRank({ args: { build: KNIGHT, creaturesHit: 5 }, engine });

      const content = structured(result);
      const slots = content.data.ranking.map((item) => item.perTurnSlot);
      expect(slots).toEqual([...slots].sort((first, second) => second - first));
      expect(content.data.ranking.map((item) => item.rank)).toEqual(content.data.ranking.map((_, index) => index + 1));
      expect(ranked(result, 2)).toEqual(
        expect.objectContaining({ creaturesHit: 5, perTarget: 1275.04468, perTurnSlot: 6375.22, method: RankMethod.Local, targeting: SpellTargeting.Aoe }),
      );
      expect(ranked(result, 11)).toEqual(expect.objectContaining({ creaturesHit: 1, creaturesHitDetail: 'single-target', targeting: SpellTargeting.Single }));
      expect(ranked(result, 6)?.note).toContain('Red HP');
      expect(ranked(result, 89)).toEqual(expect.objectContaining({ name: 'Shield Bash', creaturesHit: 1, targeting: SpellTargeting.Single }));
      expect(ranked(result, 1)).toBeUndefined();
      expect(ranked(result, 7)).toBeUndefined();
      expect(content.data).toEqual(expect.objectContaining({ creaturesHitSource: 'user', apiCalls: 1 }));
      expect(engine.requests).toHaveLength(1);
      expect(warningCodes(result)).toEqual([WarningCode.ElementalCharmUnattributed]);
      expect(allText(result)).toContain('1. ');
    });

    it.each([
      { filter: 'single', expected: SpellTargeting.Single },
      { filter: 'aoe', expected: SpellTargeting.Aoe },
    ])('keeps only $filter spells', async ({ filter, expected }) => {
      const result = await callRank({ args: { build: KNIGHT, creaturesHit: 5, filter }, engine: new FakeDamageEngine(() => goldenResponse(2)) });

      const targetings = new Set(structured(result).data.ranking.map((item) => item.targeting));
      expect([...targetings]).toEqual([expected]);
    });
  });

  describe('non-linear spells', () => {
    it('requeries beams with N in the rotation (replacing existing entries) in one extra call', async () => {
      const engine = sorcererEngine();

      const result = await callRank({ args: { build: SORCERER, creaturesHit: 4, filter: 'aoe' }, engine });

      expect(engine.requests).toHaveLength(2);
      const requery = engine.requests[1];
      expect(requery?.rotation).toEqual([
        { id: 26, targets: 4, ratio: 10 },
        { id: 93, targets: 5.5, ratio: 10 },
        { id: 25, targets: 4, ratio: 1 },
        { id: 35, targets: 4, ratio: 1 },
      ]);
      expect(ranked(result, 26)).toEqual(expect.objectContaining({ method: RankMethod.Requeried, perTarget: 2889.68256 * 2 }));
      expect(ranked(result, 21)).toEqual(expect.objectContaining({ method: RankMethod.Local, perTarget: 1699.90593 }));
      expect(structured(result).data.apiCalls).toBe(2);
      expect(warningCodes(result)).toContain(WarningCode.NonLinearSpellRequeried);
    });

    it('uses the Focus Mastery turn cooldown of 1 for Hell\'s Core', async () => {
      const result = await callRank({ args: { build: SORCERER, creaturesHit: 4, filter: 'aoe' }, engine: sorcererEngine() });

      expect(ranked(result, 23)?.turnCooldown).toBe(1);
    });

    it('keeps the meta turn cooldown without Focus Mastery', async () => {
      const build: BuildInput = { ...SORCERER, perks: [] };

      const result = await callRank({ args: { build, creaturesHit: 4, filter: 'aoe' }, engine: sorcererEngine() });

      expect(ranked(result, 23)).toEqual(expect.objectContaining({ turnCooldown: 2, perTurnSlot: Math.round(((2647.37386 * 4) / 2) * 100) / 100 }));
    });
  });

  describe('estimated creatures hit', () => {
    it('uses per-spell estimates and warns about defaults and fallbacks', async () => {
      vi.mocked(estimateCreaturesHit).mockReturnValue([estimate(2, 5.6), estimate(4, 1, CreaturesHitSource.FallbackOne)]);

      const result = await callRank({ args: { build: KNIGHT, creaturesHit: 'estimated' }, engine: new FakeDamageEngine(() => goldenResponse(2)) });

      expect(ranked(result, 2)).toEqual(expect.objectContaining({ creaturesHit: 5.6, creaturesHitDetail: 'default: tibiatools guide' }));
      expect(ranked(result, 5)).toEqual(expect.objectContaining({ creaturesHit: 1, creaturesHitDetail: 'sem estimativa disponível: 1' }));
      expect(structured(result).data.creaturesHitSource).toBe('estimated');
      expect(warningCodes(result)).toEqual(
        expect.arrayContaining([WarningCode.CreaturesHitFallbackOne, WarningCode.CreaturesHitDefaultUsed]),
      );
      const fallbackWarning = structured(result).warnings.find((warning) => warning.code === WarningCode.CreaturesHitFallbackOne);
      expect(fallbackWarning?.message).toContain('Groundshaker');
      expect(fallbackWarning?.message).not.toContain('Fierce Berserk');
    });

    it('does not call the estimator when only single-target spells are ranked', async () => {
      const result = await callRank({
        args: { build: KNIGHT, creaturesHit: 'estimated', filter: 'single' },
        engine: new FakeDamageEngine(() => goldenResponse(2)),
      });

      expect(estimateCreaturesHit).not.toHaveBeenCalled();
      expect(warningCodes(result)).not.toContain(WarningCode.CreaturesHitDefaultUsed);
    });

    it('warns only about fallbacks when no estimate exists', async () => {
      const result = await callRank({
        args: { build: KNIGHT, creaturesHit: 'estimated', filter: 'aoe' },
        engine: new FakeDamageEngine(() => goldenResponse(2)),
      });

      expect(warningCodes(result)).toContain(WarningCode.CreaturesHitFallbackOne);
      expect(warningCodes(result)).not.toContain(WarningCode.CreaturesHitDefaultUsed);
    });
  });

  describe('edge cases', () => {
    it('leaves out spells the engine did not return and says when nothing is ranked', async () => {
      const empty: DamageResponse = { summary: { effectiveDamagePerTurn: 0, effectiveDamagePerHit: 0, damageFromCharms: 0 }, spells: [] };

      const result = await callRank({ args: { build: KNIGHT, creaturesHit: 3 }, engine: new FakeDamageEngine(() => empty) });

      expect(structured(result).data.ranking).toEqual([]);
      expect(warningCodes(result)).toContain(WarningCode.UnmodeledSpell);
      expect(allText(result)).toContain('Nenhuma magia passou no filtro.');
    });

    it('warns about stale game data and omits the charm warning without charms', async () => {
      const build: BuildInput = { ...KNIGHT, creatureMix: [{ creature: 140 }] };

      const result = await callRank({
        args: { build, creaturesHit: 3 },
        engine: new FakeDamageEngine(() => goldenResponse(2)),
        catalog: { ...catalog, isStale: true },
      });

      expect(warningCodes(result)).toEqual([WarningCode.StaleGameData]);
    });

    it('returns validation errors without calling the engine', async () => {
      const engine = new FakeDamageEngine(() => goldenResponse(2));
      const build: BuildInput = { ...KNIGHT, weapon: 'Moonsilver Channeler' };

      const result = await callRank({ args: { build, creaturesHit: 3 }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('weapon');
      expect(engine.requests).toEqual([]);
    });

    it('maps engine failures to an isError result', async () => {
      const engine: DamageEngine = {
        calculate: async (_request: DamageRequest) => {
          throw new DamageEngineError({ kind: DamageEngineErrorKind.Timeout, message: 'timeout' });
        },
      };

      const result = await callRank({ args: { build: KNIGHT, creaturesHit: 3 }, engine });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('demorou demais');
    });
  });

  describe('spells with unconfirmed targeting', () => {
    it('ranks Thousand Fist Blows as area damage with a note saying the targeting is unconfirmed', async () => {
      const knightResponse = goldenResponse(2);
      const [template] = knightResponse.spells;
      if (!template) {
        throw new Error('missing golden spell');
      }
      const engine = new FakeDamageEngine(() => ({ ...knightResponse, spells: [{ ...template, id: 88, name: 'Thousand Fist Blows' }] }));
      const monk: BuildInput = { stats: { vocation: 'monk', level: 500, skill: 120 }, creatureMix: [{ creature: 140 }] };

      const result = await callRank({ args: { build: monk, creaturesHit: 4 }, engine });

      expect(ranked(result, 88)).toEqual(
        expect.objectContaining({ creaturesHit: 4, targeting: SpellTargeting.Aoe, note: expect.stringContaining('Alcance não confirmado') }),
      );
    });
  });

  describe('spellTargeting', () => {
    it.each([
      { id: 11, expected: SpellTargeting.Single },
      { id: 76, expected: SpellTargeting.Single },
      { id: 23, expected: SpellTargeting.Aoe },
      { id: 73, expected: SpellTargeting.Aoe },
      { id: 89, expected: SpellTargeting.Single },
      { id: 63, expected: SpellTargeting.Single },
      { id: 65, expected: SpellTargeting.Single },
      { id: 90, expected: SpellTargeting.Aoe },
    ])('classifies spell $id as $expected', ({ id, expected }) => {
      const spell = catalog.spells.find((item) => item.id === id);
      if (!spell) {
        throw new Error('missing spell');
      }

      const result = spellTargeting(spell);

      expect(result).toBe(expected);
    });
  });
});
