import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BUILD_FORM_HTML } from '../ui/generated/build-form.html.js';
import { BUILD_FORM_RESOURCE_URI, type BuildFormInitialData } from '../ui/build-form/initial-data.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the tool that opens the interactive build form. */
export const OPEN_BUILD_FORM_TOOL_NAME = 'tibia_open_build_form';

const MAX_LINK_LENGTH = 4_000;

const DESCRIPTION = `Abre um FORMULÁRIO interativo (janela dentro do chat, MCP Apps) para o jogador montar a build passo a passo: personagem, arma e proficiência, Wheel/gems/equipamento, rotação (presets ou ciclo próprio), criaturas por magia (com sugestões), hunt (Hunt Analyser e charms) e cálculo. O formulário calcula com o motor do TibiaTools e manda o resumo para o chat.
Use quando o jogador pedir para montar/calcular uma build e ainda não tiver dado os dados (ex.: prompt montar_build sem argumentos). Se o jogador já tiver um link do TibiaTools, passe em shareLink para o formulário abrir preenchido.
Se o seu app NÃO mostrar o formulário (ex.: terminal), não espere: faça a entrevista em texto, seguindo as etapas listadas no resultado.`;

const FALLBACK_STEPS = [
  '1. Vocação, level, skill ou magic level FINAL (da ficha), crit (mínimo 5% / 10%), fatal e transcendence.',
  '2. Arma, munição ou escudo, imbuement e os perks escolhidos na proficiência da arma.',
  '3. Perks da Wheel, gems e equipamento (somando fontes iguais); estágios de Beam Mastery/Executioner\'s Throw vão na rotação.',
  '4. Rotação: o ciclo real ou um preset (tibia_build_rotation).',
  '5. Criaturas por cast de cada magia/parte (tibia_estimate_creatures_hit sugere).',
  '6. Hunt: Hunt Analyser (tibia_parse_hunt_analyser) e charms.',
  '7. Calcular com tibia_calculate_damage e mostrar o link do TibiaTools.',
].join('\n');

const inputSchema = {
  shareLink: z.string().trim().max(MAX_LINK_LENGTH).optional().describe('Link da calculadora do TibiaTools para abrir o formulário já preenchido (opcional).'),
};

/** Registers the build form View (ui:// resource) and the tool that opens it. */
export function registerOpenBuildFormTool(server: McpServer, deps: ToolDependencies): void {
  registerAppResource(
    server,
    'build-form',
    BUILD_FORM_RESOURCE_URI,
    { mimeType: RESOURCE_MIME_TYPE, description: 'Formulário interativo para montar a build e calcular o dano.' },
    async (): Promise<ReadResourceResult> => ({
      contents: [{ uri: BUILD_FORM_RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: BUILD_FORM_HTML }],
    }),
  );

  registerAppTool(
    server,
    OPEN_BUILD_FORM_TOOL_NAME,
    { title: 'Formulário de build', description: DESCRIPTION, inputSchema, _meta: { ui: { resourceUri: BUILD_FORM_RESOURCE_URI } } },
    async (args: { readonly shareLink?: string | undefined }) => handleOpenBuildForm({ shareLink: args.shareLink ?? null, deps }),
  );
}

async function handleOpenBuildForm(params: { readonly shareLink: string | null; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  try {
    const catalog = await params.deps.meta.getCatalog();
    const data: BuildFormInitialData = {
      vocations: catalog.vocations,
      stances: catalog.stances,
      charms: catalog.charms,
      spells: catalog.spells,
      shareLink: params.shareLink,
    };

    return buildToolResult({
      summary: `Abri o formulário de build. Se ele não aparecer no seu app, faça a entrevista em texto:\n${FALLBACK_STEPS}`,
      payload: { data, warnings: [], provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog }) },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}
