import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { TIBIAPAL_CREDIT } from '../constants/app.constants.js';
import { buildRotation, listRotationPresets, type RotationPreset } from '../domain/rotation-builder.js';
import type { Provenance } from '../models/tool-result.models.js';
import type { IdOrName } from '../models/build-input.models.js';
import type { VocationId } from '../models/meta.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the rotation builder tool. */
export const BUILD_ROTATION_TOOL_NAME = 'tibia_build_rotation';

const MAX_NAME_LENGTH = 100;
const MAX_CYCLE_LENGTH = 40;
const VOCATIONS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const;

const DESCRIPTION = `Monta a rotação (rotation) de uma build a partir do CICLO que o jogador realmente usa, ou de um preset curado. Use SEMPRE antes de tibia_calculate_damage quando o jogador não deu os ratios: nunca invente a rotação nem coloque todas as magias da vocação.
- sequence: as magias de UM ciclo, na ordem em que são lançadas, repetindo as que aparecem mais de uma vez. Ex. monk: ["exori gran mas pug", "Thousand Fist Blows", "exori med pug", "Thousand Fist Blows", "exori mas nia"] → TFB ratio 2, as outras 1. Ex. knight: ["exori gran", "exori", "exori min"] → 1:1:1.
- presetId: um preset curado (chame sem sequence nem presetId para listar os presets da vocação). Há presets para todas as vocações: alguns descritos por jogadores do projeto (status user-confirmed, com a ordem do ciclo) e os "Common rotations" do TibiaPal (status tibiapal, só proporções; usados com permissão do Kusnier). Ofereça os presets, mas prefira o ciclo que o jogador disser.
- ratio = quantas vezes a magia aparece no ciclo (o motor do TibiaTools só usa a proporção). O auto-attack é incluído sozinho.
- Magias com bônus da Wheel (Executioner's Throw, beams, bursts, Spiritual Outburst): use a magia base e depois informe o stage e o creaturesHit de cada parte no tibia_calculate_damage.
A saída "rotation" vai direto em build.rotation do tibia_calculate_damage; falta só acrescentar creaturesHit (e stage quando houver).`;

const inputSchema = {
  vocation: z.enum(VOCATIONS).describe('Vocação do personagem.'),
  sequence: z
    .array(z.union([z.number().int().nonnegative(), z.string().trim().min(1).max(MAX_NAME_LENGTH)]))
    .max(MAX_CYCLE_LENGTH)
    .optional()
    .describe('Um ciclo da rotação, na ordem de cast (nome, id, encantamento ou apelido), repetindo magias usadas mais de uma vez.'),
  presetId: z.string().trim().max(MAX_NAME_LENGTH).optional().describe('Id de um preset curado (veja a lista sem informar sequence).'),
};

interface BuildRotationArgs {
  readonly vocation: VocationId;
  readonly sequence?: readonly IdOrName[] | undefined;
  readonly presetId?: string | undefined;
}

/** Adds the TibiaPal credit when any listed or used preset comes from TibiaPal. */
function withPresetCredits(params: { readonly provenance: Provenance; readonly presets: readonly (RotationPreset | null)[] }): Provenance {
  const isTibiaPalUsed = params.presets.some((preset) => preset?.status === 'tibiapal');
  return isTibiaPalUsed ? { ...params.provenance, credits: [...params.provenance.credits, TIBIAPAL_CREDIT] } : params.provenance;
}

/** One-line pt-BR summary of the presets of a vocation. */
export function summarizePresets(presets: readonly RotationPreset[]): string {
  if (presets.length === 0) {
    return 'Ainda não há preset curado para essa vocação: pergunte ao jogador o ciclo que ele usa.';
  }
  return `Presets: ${presets.map((preset) => `${preset.name} (${preset.id})`).join('; ')}.`;
}

/** Registers `tibia_build_rotation`: rotation lines from the player's cycle or a curated preset. */
export function registerBuildRotationTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    BUILD_ROTATION_TOOL_NAME,
    { title: 'Montar rotação a partir do ciclo', description: DESCRIPTION, inputSchema },
    async (args) => handleBuildRotation({ args, deps }),
  );
}

async function handleBuildRotation(params: { readonly args: BuildRotationArgs; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  try {
    const { args, deps } = params;
    const catalog = await deps.meta.getCatalog();
    const provenance = buildProvenance({ engineUrl: deps.config.tibiatoolsApiUrl, catalog });
    const isListing = !args.presetId && (args.sequence?.length ?? 0) === 0;

    if (isListing) {
      const presets = listRotationPresets(args.vocation);
      return buildToolResult({
        summary: summarizePresets(presets),
        payload: { data: { vocation: args.vocation, presets }, warnings: [], provenance: withPresetCredits({ provenance, presets }) },
      });
    }

    const result = buildRotation({ catalog, vocation: args.vocation, sequence: args.sequence, presetId: args.presetId });
    if (!result.isValid) {
      return buildToolError({ message: 'Não consegui montar a rotação.', details: { errors: result.errors } });
    }

    const ratios = result.entries.map((entry) => `${entry.name} ×${entry.ratio}`).join(', ');
    return buildToolResult({
      summary: `Ciclo de ${result.cycle.length} cast(s): ${ratios}. Auto-attack incluído. Falta informar creaturesHit (e stage) de cada magia.`,
      payload: { data: result, warnings: [], provenance: withPresetCredits({ provenance, presets: [result.preset] }) },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}
