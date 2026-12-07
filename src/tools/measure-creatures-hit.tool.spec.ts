import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { CLASSIFICADOR_CREDIT } from '../constants/app.constants.js';
import { loadConfig } from '../config.js';
import type { MetaRepository } from '../models/meta.models.js';
import { WarningCode } from '../models/tool-result.models.js';
import { RAW_LOG_MESSAGE } from '../parsers/classificador-table.parser.js';
import {
  CLASSIFICADOR_URL,
  MAX_TEXT_BYTES,
  MEASURE_CREATURES_HIT_TOOL_NAME,
  registerMeasureCreaturesHitTool,
} from './measure-creatures-hit.tool.js';

/** A type alias (not an interface) so it can be cast from the SDK's index-signature record. */
type MeasureStructuredContent = {
  readonly data: {
    readonly rotation: readonly {
      readonly spellId: number | null;
      readonly part?: string;
      readonly stage?: number;
      readonly creaturesHit: number;
      readonly confidence: string;
    }[];
    readonly suggestedRotation: readonly Record<string, unknown>[];
    readonly autoAttack?: { readonly creaturesHit: number };
    readonly huntType?: string;
    readonly gravSanAdjusted: boolean;
    readonly coverage?: number;
    readonly totalTurns?: number;
    readonly unmodeled: readonly { readonly label: string }[];
    readonly questions: readonly { readonly code: string }[];
    readonly measurement: {
      readonly source: string;
      readonly url: string;
      readonly importFormat: string;
      readonly origin: string;
      readonly engineVersion: string | null;
    };
  };
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly provenance: { readonly credits: readonly string[]; readonly engineUrl: string };
};

const catalog = loadFixtureCatalog();
const FIXTURES_DIRECTORY = new URL('../../test/fixtures/classificador/', import.meta.url);
const KNIGHT_TEXT = readFileSync(new URL('knight-pt.tsv.txt', FIXTURES_DIRECTORY), 'utf8');
const BERSERK_ROW = { label: 'Berserk', turns: 64, hitsMean: 5.99 };

async function connect(meta: MetaRepository): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  registerMeasureCreaturesHitTool(server, { engine: fromPartial({}), meta, config: loadConfig({}) });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function callMeasure(params: {
  readonly args: Record<string, unknown>;
  readonly meta?: MetaRepository;
}): Promise<CallToolResult> {
  const client = await connect(params.meta ?? { getCatalog: async () => catalog });

  const result = await client.callTool({ name: MEASURE_CREATURES_HIT_TOOL_NAME, arguments: params.args });

  await client.close();
  return result as CallToolResult;
}

function structured(result: CallToolResult): MeasureStructuredContent {
  return result.structuredContent as MeasureStructuredContent;
}

function allText(result: CallToolResult): string {
  return result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
}

function warningCodes(result: CallToolResult): string[] {
  return structured(result).warnings.map((warning) => warning.code);
}

describe('measure-creatures-hit.tool', () => {
  describe('registerMeasureCreaturesHitTool', () => {
    it('describes the input sources, the units and the credit', async () => {
      const client = await connect(fromPartial({}));

      const { tools } = await client.listTools();

      await client.close();
      const tool = tools.find((candidate) => candidate.name === MEASURE_CREATURES_HIT_TOOL_NAME);
      expect(tool?.description).toContain('classificador_text');
      expect(tool?.description).toContain('média de criaturas por cast');
      expect(tool?.description).toContain(CLASSIFICADOR_URL);
      expect(tool?.inputSchema.properties).toHaveProperty('source');
    });
  });

  describe('source "classificador_text"', () => {
    it('imports the pasted table into rotation parts with Classificador credit', async () => {
      const result = await callMeasure({ args: { source: 'classificador_text', text: KNIGHT_TEXT, huntType: 'area' } });

      expect(result.isError).toBeFalsy();
      const content = structured(result);
      expect(content.data.rotation.map((entry) => [entry.spellId, entry.part, entry.creaturesHit])).toEqual([
        [2, undefined, 5.6],
        [4, undefined, 4.1],
        [6, 'No bonus', 0.63],
        [8, 'Red HP', 2.5],
        [73, undefined, 6.2],
      ]);
      expect(content.data.autoAttack?.creaturesHit).toBe(1);
      expect(content.data).toMatchObject({ huntType: 'area', coverage: 0.9423, totalTurns: 208, gravSanAdjusted: false });
      expect(content.data.measurement).toEqual({
        source: 'Classificador (Porfz)',
        url: CLASSIFICADOR_URL,
        importFormat: 'classificador_text',
        origin: 'classificador',
        engineVersion: null,
      });
      expect(content.provenance.credits).toContain(CLASSIFICADOR_CREDIT);
    });

    it('warns about ignored lines with a count and never echoes them', async () => {
      const result = await callMeasure({ args: { source: 'classificador_text', text: KNIGHT_TEXT, huntType: 'area' } });

      const ignored = structured(result).warnings.find((warning) => warning.code === WarningCode.ExtraContentIgnored);
      expect(ignored?.message).toContain('8 linha(s)');
      expect(allText(result)).not.toContain('Zyxwar');
      expect(allText(result)).not.toContain('Testchar');
    });

    it('summarizes parts, auto-attack, unmodeled rows and pending questions in pt-BR', async () => {
      const text = readFileSync(new URL('sorcerer-en.txt', FIXTURES_DIRECTORY), 'utf8');

      const result = await callMeasure({ args: { source: 'classificador_text', text } });

      const [summary] = result.content;
      expect(summary?.type === 'text' ? summary.text : '').toBe(
        'Medição importada (Classificador (Porfz)): 6 parte(s) de rotação; auto-ataque 1 alvo(s); 1 fora do TibiaTools; 3 pergunta(s) para o jogador antes de calcular.',
      );
      expect(structured(result).data.questions.map((question) => question.code)).toEqual([
        'BUNDLE_NO_SUBLINES',
        'BEAM_STAGE_UNKNOWN',
        'HUNT_TYPE_UNKNOWN',
      ]);
    });

    it('passes the confirmed wheel choices and the vocation to the mapping', async () => {
      const text = readFileSync(new URL('paladin-pt-gravsan.tsv.txt', FIXTURES_DIRECTORY), 'utf8');

      const result = await callMeasure({
        args: { source: 'classificador_text', text, huntType: 'area', vocation: 'paladin', assume: { grenadeStage: 3 } },
      });

      const content = structured(result);
      expect(content.data.rotation[1]).toMatchObject({ spellId: 16, stage: 3 });
      expect(content.data.gravSanAdjusted).toBe(true);
      expect(content.data.questions).toEqual([]);
      expect(content.data.coverage).toBeUndefined();
      expect(warningCodes(result)).toContain(WarningCode.UnmodeledMechanics);
    });

    it('leaves coverage out when the excluded-turns note has zero turns', async () => {
      const text = ['Berserk 64 (30.0%) 5.99', '0/0 turnos excluídos por não alinhar 100% os dois logs.'].join('\n');

      const result = await callMeasure({ args: { source: 'classificador_text', text, huntType: 'area' } });

      expect(structured(result).data.coverage).toBeUndefined();
      expect(warningCodes(result)).not.toContain(WarningCode.ExtraContentIgnored);
    });

    it.each([
      ['missing text', undefined],
      ['blank text', '   '],
    ])('rejects %s', async (_description, text) => {
      const result = await callMeasure({ args: { source: 'classificador_text', ...(text === undefined ? {} : { text }) } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('envie em text a tabela');
    });

    it('rejects text above 64 KB counted in bytes', async () => {
      const text = 'ã'.repeat(MAX_TEXT_BYTES / 2 + 1);

      const result = await callMeasure({ args: { source: 'classificador_text', text } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('maior que 64 KB');
    });

    it('rejects text above 64 KB in characters at validation', async () => {
      const result = await callMeasure({ args: { source: 'classificador_text', text: 'a'.repeat(MAX_TEXT_BYTES + 1) } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('maior que 64 KB');
    });

    it('rejects a raw server log', async () => {
      const text = Array.from({ length: 21 }, () => 'A dragon loses 120 hitpoints due to your attack.').join('\n');

      const result = await callMeasure({ args: { source: 'classificador_text', text } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain(RAW_LOG_MESSAGE);
      expect(allText(result)).not.toContain('dragon');
    });

    it('rejects text without a table', async () => {
      const result = await callMeasure({ args: { source: 'classificador_text', text: 'Zyxwar Testchar' } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('Não encontrei a tabela');
      expect(allText(result)).not.toContain('Zyxwar');
    });
  });

  describe('source "rows"', () => {
    it('maps typed rows, reading tier labels and explicit multipliers', async () => {
      const rows = [
        {
          label: "Executioner's Throw",
          turns: 16,
          turnsPct: 7.7,
          hitsMean: 3.13,
          tiers: [
            { label: 'No bonus', hitsMean: 0.63 },
            { label: 'Red HP', hitsMean: 2.5, multiplier: 2.5 },
          ],
        },
        { label: 'Spiritual Outburst', incantation: 'exori gran mas nia', turns: 60, hitsMean: 11.2, tiers: [
          { label: 'primeira explosão', hitsMean: 6.4 },
          { label: 'segunda explosão', hitsMean: 4.8, stage: 1 },
        ] },
      ];

      const result = await callMeasure({ args: { source: 'rows', origin: 'classificador', rows, huntType: 'mixed' } });

      expect(structured(result).data.rotation.map((entry) => [entry.spellId, entry.part])).toEqual([
        [6, 'No bonus'],
        [9, 'Red HP'],
        [59, 'Primary'],
        [60, 'Repeat'],
      ]);
      expect(structured(result).data.measurement).toMatchObject({ importFormat: 'rows', origin: 'classificador' });
      expect(warningCodes(result)).not.toContain(WarningCode.TranscribedByAi);
    });

    it('warns that a screenshot was transcribed by the AI', async () => {
      const result = await callMeasure({ args: { source: 'rows', origin: 'screenshot', rows: [BERSERK_ROW], huntType: 'area' } });

      expect(warningCodes(result)[0]).toBe(WarningCode.TranscribedByAi);
      expect(structured(result).provenance.credits).toContain(CLASSIFICADOR_CREDIT);
    });

    it('credits the player, not the Classificador, for manual rows', async () => {
      const result = await callMeasure({ args: { source: 'rows', origin: 'manual', rows: [BERSERK_ROW], huntType: 'area' } });

      const [summary] = result.content;
      expect(structured(result).data.measurement.source).toBe('Informado pelo jogador');
      expect(structured(result).provenance.credits).not.toContain(CLASSIFICADOR_CREDIT);
      expect(summary?.type === 'text' ? summary.text : '').toBe('Medição importada (Informado pelo jogador): 1 parte(s) de rotação.');
    });

    it('drops unknown tier labels with a counted warning', async () => {
      const rows = [{ ...BERSERK_ROW, label: 'Terra Burst', tiers: [{ label: 'Fulano', hitsMean: 1 }, { label: 'sem bônus', hitsMean: 3 }] }];

      const result = await callMeasure({ args: { source: 'rows', origin: 'manual', rows, huntType: 'area' } });

      const ignored = structured(result).warnings.find((warning) => warning.code === WarningCode.ExtraContentIgnored);
      expect(ignored?.message).toContain('1 linha(s)');
      expect(allText(result)).not.toContain('Fulano');
    });

    it('marks the grav san adjusted value as present but never uses it', async () => {
      const rows = [{ label: 'Divine Caldera', turns: 200, hitsMean: 7.9, gravSanAdjustedHits: 8.6 }];

      const result = await callMeasure({ args: { source: 'rows', origin: 'manual', rows, huntType: 'area' } });

      expect(structured(result).data.gravSanAdjusted).toBe(true);
      expect(structured(result).data.rotation[0]?.creaturesHit).toBe(7.9);
    });

    it('rejects raw log lines hidden in the labels', async () => {
      const rows = Array.from({ length: 21 }, () => ({ ...BERSERK_ROW, label: 'A rat loses 5 hitpoints' }));

      const result = await callMeasure({ args: { source: 'rows', origin: 'manual', rows } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain(RAW_LOG_MESSAGE);
    });

    it.each([
      ['no rows', { origin: 'manual' }, 'pelo menos uma linha'],
      ['an empty rows list', { origin: 'manual', rows: [] }, 'pelo menos uma linha'],
      ['no origin', { rows: [BERSERK_ROW] }, 'informe origin'],
    ])('rejects %s', async (_description, args, message) => {
      const result = await callMeasure({ args: { source: 'rows', ...args } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain(message);
    });
  });

  describe('source "classificador_json"', () => {
    it('explains that the JSON export is not supported yet', async () => {
      const result = await callMeasure({ args: { source: 'classificador_json', json: { format: 'x' } } });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('ainda não é suportado');
    });
  });

  describe('failures', () => {
    it('returns isError when the game data cannot be loaded', async () => {
      const meta: MetaRepository = { getCatalog: async () => Promise.reject(new Error('offline')) };

      const result = await callMeasure({ args: { source: 'rows', origin: 'manual', rows: [BERSERK_ROW] }, meta });

      expect(result.isError).toBe(true);
      expect(allText(result)).toContain('Erro inesperado: offline');
    });
  });
});
