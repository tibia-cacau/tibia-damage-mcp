import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { MetaCatalog } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import { buildCreatureMix, MAX_KILL_LINES, parseHuntAnalyser, type CreatureMixEntry } from '../parsers/hunt-analyser.parser.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the Hunt Analyser parser tool. */
export const PARSE_HUNT_ANALYSER_TOOL_NAME = 'tibia_parse_hunt_analyser';

/** Largest paste accepted (64 KB); a Hunt Analyser export is a few KB. */
export const MAX_HUNT_ANALYSER_TEXT_LENGTH = 64 * 1024;

const DESCRIPTION = `Lê o texto do Hunt Analyser (Hunting Session Analyser do cliente do Tibia, em inglês ou português) e devolve o MIX DE CRIATURAS da hunt: quais criaturas foram mortas e em que proporção.
- Use o resultado como creatureMix (creature + killRatio) no tibia_calculate_damage, para aplicar resistências, armor e charms de cada criatura.
- NÃO informa quantas criaturas cada spell atinge por cast (creaturesHit): para isso use tibia_estimate_creatures_hit ou pergunte ao jogador.
- Lê só a duração ("Session: 01:21h" → durationMinutes = 81) e a seção "Killed Monsters" (linhas como "25x dragon" ou "1,234x dragon lord"); ignora XP, loot, supplies e "Looted Items".
- killRatio = kills da criatura ÷ total de kills da sessão (0–1). creatureId é o id em /meta/creatures; null quando o nome não bateu com nenhuma criatura (o nome vai também em unmatched: confirme com o jogador ou busque com tibia_search_game_data).
- Texto de até 64 KB; nada é guardado.`;

const inputSchema = {
  text: z
    .string()
    .min(1)
    .max(MAX_HUNT_ANALYSER_TEXT_LENGTH)
    .describe('Texto copiado do Hunt Analyser (botão de copiar do analyser), com a seção "Killed Monsters".'),
};

interface ParseHuntAnalyserArgs {
  readonly text: string;
}

/** Data returned by `tibia_parse_hunt_analyser`. */
export interface ParseHuntAnalyserResult {
  readonly durationMinutes?: number;
  readonly creatureMix: readonly CreatureMixEntry[];
  readonly unmatched: readonly string[];
}

const NO_SECTION_MESSAGE =
  'Não encontrei a seção "Killed Monsters" no texto. Copie o Hunt Analyser inteiro (botão de copiar do analyser) e cole de novo.';

/** Registers `tibia_parse_hunt_analyser`: Hunt Analyser text → creature mix (no engine call). */
export function registerParseHuntAnalyserTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    PARSE_HUNT_ANALYSER_TOOL_NAME,
    { title: 'Ler Hunt Analyser (mix de criaturas)', description: DESCRIPTION, inputSchema },
    async (args) => handleParse({ args, deps }),
  );
}

async function handleParse(params: {
  readonly args: ParseHuntAnalyserArgs;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  try {
    const parsed = parseHuntAnalyser(params.args.text);
    if (!parsed.hasKilledMonstersSection) {
      return buildToolError({ message: NO_SECTION_MESSAGE });
    }

    const catalog = await params.deps.meta.getCatalog();
    const mix = buildCreatureMix({ kills: parsed.kills, creatures: catalog.creatures });
    const data: ParseHuntAnalyserResult = {
      ...(parsed.durationMinutes === undefined ? {} : { durationMinutes: parsed.durationMinutes }),
      creatureMix: mix.creatureMix,
      unmatched: mix.unmatched,
    };

    return buildToolResult({
      summary: buildSummary({ data, totalKills: mix.totalKills }),
      payload: {
        data,
        warnings: buildWarnings({ catalog, droppedKillLines: parsed.droppedKillLines }),
        provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog }),
      },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}

function buildWarnings(params: { readonly catalog: MetaCatalog; readonly droppedKillLines: number }): readonly ToolWarning[] {
  const warnings: ToolWarning[] = [];
  if (params.droppedKillLines > 0) {
    warnings.push({
      code: WarningCode.ExtraContentIgnored,
      message: `Só as primeiras ${MAX_KILL_LINES} criaturas foram lidas; ${params.droppedKillLines} linhas foram ignoradas.`,
    });
  }

  if (params.catalog.isStale) {
    warnings.push({
      code: WarningCode.StaleGameData,
      message: `Os dados do jogo são de ${params.catalog.fetchedAt} e não puderam ser atualizados agora (TibiaTools fora do ar); podem estar desatualizados.`,
    });
  }

  return warnings;
}

function buildSummary(params: { readonly data: ParseHuntAnalyserResult; readonly totalKills: number }): string {
  const { data } = params;
  if (data.creatureMix.length === 0) {
    return 'A seção "Killed Monsters" está vazia: nenhuma criatura para montar o mix.';
  }

  const durationText = data.durationMinutes === undefined ? '' : ` em ${data.durationMinutes} min`;
  const unmatchedText = data.unmatched.length === 0 ? '' : ` ${data.unmatched.length} nome(s) sem correspondência: confirme com o jogador.`;
  return `Mix de criaturas: ${data.creatureMix.length} criatura(s), ${params.totalKills} kills${durationText}.${unmatchedText}`;
}
