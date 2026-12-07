import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { CreaturesHitQuestionCode } from '../domain/creatures-hit.js';
import { CreaturesHitSource, HuntType } from '../models/creatures-hit.models.js';
import type { MetaRepository } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { ESTIMATE_CREATURES_HIT_TOOL_NAME, MAX_CREATURES_HIT_VALUE, registerEstimateCreaturesHitTool } from './estimate-creatures-hit.tool.js';

type EstimateStructuredContent = {
  readonly data: {
    readonly vocation: string;
    readonly estimates: readonly {
      readonly spellId: number;
      readonly part?: string;
      readonly creaturesHit: number;
      readonly source: string;
      readonly casts?: number;
    }[];
    readonly questions: readonly { readonly code: string; readonly text: string }[];
  };
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly credits: readonly string[] };
};

const catalog = loadFixtureCatalog();

async function connect(meta: MetaRepository): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerEstimateCreaturesHitTool(server, { engine: fromPartial({}), meta, config: loadConfig({}) });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function callEstimate(params: {
  readonly args: Record<string, unknown>;
  readonly meta?: MetaRepository;
}): Promise<CallToolResult> {
  const client = await connect(params.meta ?? { getCatalog: async () => catalog });

  const result = await client.callTool({ name: ESTIMATE_CREATURES_HIT_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): EstimateStructuredContent {
  return result.structuredContent as EstimateStructuredContent;
}

function allText(result: CallToolResult): string {
  return result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
}

function questionCodes(result: CallToolResult): readonly string[] {
  return structured(result).data.questions.map((question) => question.code);
}

describe('estimate-creatures-hit.tool', () => {
  describe('registerEstimateCreaturesHitTool', () => {
    it('explains the precedence user > measured > default > fallback-1', async () => {
      const client = await connect(fromPartial({}));

      const { tools } = await client.listTools();

      const description = tools.find((tool) => tool.name === ESTIMATE_CREATURES_HIT_TOOL_NAME)?.description ?? '';
      const positions = ['1. user', '2. measured', '3. default', '4. fallback-1'].map((step) => description.indexOf(step));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect([...positions].sort((left, right) => left - right)).toEqual(positions);
      expect(description).toContain('NÃO é o mix de criaturas');
      await client.close();
    });

    it('estimates names, nicknames and incantations for a vocation alias', async () => {
      const result = await callEstimate({ args: { vocation: 'EK', spells: ['aa', 'exori gran', 'Front Sweep'] } });

      expect(result.isError).toBeFalsy();
      expect(structured(result).data.vocation).toBe('knight');
      expect(structured(result).data.estimates.map((estimate) => [estimate.spellId, estimate.creaturesHit, estimate.source])).toEqual([
        [1, 1, CreaturesHitSource.Default],
        [2, 6, CreaturesHitSource.Default],
        [5, 4, CreaturesHitSource.Default],
      ]);
      expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.CreaturesHitDefaultUsed]);
      expect(allText(result)).toContain('3 estimativa(s) de criaturas por cast (knight): 0 do jogador, 0 medidas, 3 padrão, 0 com fallback de 1 alvo.');
    });

    it('asks for the Wheel stage of a bundle given by nickname', async () => {
      const result = await callEstimate({ args: { vocation: 'knight', spells: ['exec'] } });

      expect(structured(result).data.estimates).toHaveLength(1);
      expect(questionCodes(result)).toContain(CreaturesHitQuestionCode.BundleStageUnknown);
    });

    it('splits a player total given on the bundle nickname', async () => {
      const result = await callEstimate({
        args: { vocation: 'knight', spells: ["Executioner's Throw (Stage 2)"], overrides: { exec: 4 } },
      });

      expect(structured(result).data.estimates.map((estimate) => [estimate.part, estimate.creaturesHit, estimate.source])).toEqual([
        ['Red HP', 3.12, CreaturesHitSource.User],
        ['No bonus', 0.88, CreaturesHitSource.User],
      ]);
      expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.BundleTargetsSplitAssumed]);
      expect(questionCodes(result)).toEqual([CreaturesHitQuestionCode.BundleSplit]);
    });

    it.each([
      ["Executioner's Throw (No Bonus)", 1],
      ['6', 1],
    ])('treats the override "%s" as the value of one part', async (reference, value) => {
      const result = await callEstimate({
        args: { vocation: 'knight', spells: [8], overrides: { [reference]: value } },
      });

      expect(structured(result).data.estimates.map((estimate) => [estimate.spellId, estimate.creaturesHit, estimate.source])).toEqual([
        [8, 2.5, CreaturesHitSource.Default],
        [6, 1, CreaturesHitSource.User],
      ]);
    });

    it('treats an override on a spell without stages as its value', async () => {
      const result = await callEstimate({ args: { vocation: 'sorcerer', spells: ['gfw'], overrides: { gfw: 7 } } });

      expect(structured(result).data.estimates[0]).toMatchObject({ creaturesHit: 7, source: CreaturesHitSource.User });
      expect(structured(result).warnings).toEqual([]);
    });

    it('uses measured values and credits the Classificador', async () => {
      const result = await callEstimate({
        args: {
          vocation: 'sorcerer',
          spells: [22, 'Hell\'s Core'],
          measured: [{ spell: 'great fire wave', creaturesHit: 6.4, casts: 200 }, { spell: 23, creaturesHit: 12 }],
        },
      });

      expect(structured(result).data.estimates.map((estimate) => [estimate.creaturesHit, estimate.source, estimate.casts])).toEqual([
        [6.4, CreaturesHitSource.Measured, 200],
        [12, CreaturesHitSource.Measured, undefined],
      ]);
      expect(structured(result).provenance.credits.join(' ')).toContain('Classificador');
    });

    describe('measured hunt type', () => {
      it('warns when a measurement comes from another hunt type than the one asked', async () => {
        const result = await callEstimate({
          args: { vocation: 'sorcerer', spells: [22], huntType: HuntType.Area, measured: [{ spell: 22, creaturesHit: 1.1, huntType: HuntType.Boss }] },
        });

        expect(structured(result).warnings).toEqual([
          { code: WarningCode.MeasuredContextMismatch, message: expect.stringContaining('hunt "boss", mas a estimativa é para hunt "area"') },
        ]);
      });

      it('compares with area when the hunt type asked is omitted', async () => {
        const result = await callEstimate({
          args: { vocation: 'sorcerer', spells: [22], measured: [{ spell: 22, creaturesHit: 1.1, huntType: HuntType.Mixed }] },
        });

        expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.MeasuredContextMismatch]);
      });

      it('warns once when measurements do not say their hunt type', async () => {
        const result = await callEstimate({
          args: { vocation: 'sorcerer', spells: [22, 23], measured: [{ spell: 22, creaturesHit: 6 }, { spell: 23, creaturesHit: 12 }] },
        });

        expect(structured(result).warnings).toEqual([
          { code: WarningCode.MeasuredContextMismatch, message: expect.stringContaining('As medições de 22, 23 não dizem o tipo de hunt') },
        ]);
      });

      it('does not warn when the measurement matches the hunt type asked', async () => {
        const result = await callEstimate({
          args: { vocation: 'sorcerer', spells: [22], huntType: HuntType.Boss, measured: [{ spell: 22, creaturesHit: 1, huntType: HuntType.Boss }] },
        });

        expect(structured(result).warnings.map((warning) => warning.code)).not.toContain(WarningCode.MeasuredContextMismatch);
      });
    });

    it('asks about spell names it cannot resolve, with candidates when there are any', async () => {
      const result = await callEstimate({
        args: { vocation: 'sorcerer', spells: ['strike', 'zzqqxxww'], overrides: { qqzzxxyy: 3 } },
      });

      const texts = structured(result).data.questions.map((question) => question.text);
      expect(structured(result).data.estimates).toEqual([]);
      expect(texts[0]).toContain('Você quis dizer:');
      expect(texts[1]).toContain('tibia_search_game_data');
      expect(texts[2]).toContain('"qqzzxxyy"');
      expect(allText(result)).toContain('Nenhuma spell reconhecida');
    });

    it('fails with a pt-BR message for an unknown vocation', async () => {
      const result = await callEstimate({ args: { vocation: 'bardo', spells: [1] } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('Vocação "bardo" não reconhecida');
    });

    it('answers 1 per spell for a boss without adds', async () => {
      const result = await callEstimate({ args: { vocation: 'sorcerer', spells: ['gfw'], huntType: 'boss' } });

      expect(structured(result).data.estimates[0]?.creaturesHit).toBe(1);
      expect(questionCodes(result)).toEqual([CreaturesHitQuestionCode.BossAdds]);
    });

    it('warns when the game data is stale', async () => {
      const staleCatalog = { ...catalog, isStale: true };

      const result = await callEstimate({ args: { vocation: 'knight', spells: [1] }, meta: { getCatalog: async () => staleCatalog } });

      expect(structured(result).warnings.map((warning) => warning.code)).toEqual([WarningCode.StaleGameData]);
    });

    it('returns isError when the game data cannot be loaded', async () => {
      const failing: MetaRepository = { getCatalog: async () => Promise.reject(new Error('offline')) };

      const result = await callEstimate({ args: { vocation: 'knight', spells: [1] }, meta: failing });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('offline');
    });

    it('rejects values above the maximum average', async () => {
      const result = await callEstimate({
        args: { vocation: 'knight', spells: [2], overrides: { 'fierce berserk': MAX_CREATURES_HIT_VALUE + 1 } },
      });

      expect(result.isError).toBe(true);
    });
  });
});
