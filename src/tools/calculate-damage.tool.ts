import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  buildRowsFromRequest,
  findInvalidRequestNumbers,
  isClassificadorUsed,
  isTibiaPalDefaultUsed,
  normalizeBuild,
  SHARE_LINK_SOURCE_DETAIL,
  type BuildQuestion,
  type BuildValidationError,
  type NormalizedRotationRow,
} from '../domain/build-normalizer.js';
import { estimateCreaturesHit } from '../domain/creatures-hit.js';
import { decodeShareLink, encodeShareLink, ShareLinkError } from '../domain/link-codec.js';
import { interpretResult, type InterpretedResult } from '../domain/result-interpreter.js';
import type { BuildInput } from '../models/build-input.models.js';
import { CreaturesHitDefaultsMode, HuntType, PartyMode } from '../models/creatures-hit.models.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import type { MetaCatalog } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import { buildInputSchema, MAX_NAME_LENGTH } from './build-input.schema.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the damage calculation tool. */
export const CALCULATE_DAMAGE_TOOL_NAME = 'tibia_calculate_damage';

/** Which build of a share link to calculate. */
export enum ShareLinkBuild {
  A = 'A',
  B = 'B',
}

const DESCRIPTION = `Calcula o dano de uma build com o motor do TibiaTools (1 chamada à API). Informe EXATAMENTE um entre "build" (montada a partir do que o jogador disse) e "shareLink" (link da calculadora do TibiaTools).
Unidades e semântica:
- summary.damagePerTurn (DPT) = dano efetivo médio por turno (1 turno = 1 cast de magia + 1 auto-ataque), somando todas as criaturas atingidas e os charms. Não é DPS: não há segundos.
- summary.damagePerHit (DPH) = dano efetivo médio por criatura atingida. summary.damageFromCharms = parte do DPT que vem de charms.
- rotation[] tem uma linha por parte enviada à API (magias agrupadas como Executioner's Throw, bursts e beams viram 2 linhas, com "part").
  effectivePerTarget = dano efetivo médio em UMA criatura por cast; effectivePerCast = effectivePerTarget × creaturesHit; approxShareOfDpt = fatia aproximada do DPT (0–1).
  creaturesHit = média de criaturas atingidas POR CAST; source diz de onde veio (user, measured, default, fallback-1) e sourceDetail explica. Sempre cite a origem ao jogador.
- unattributedDpt = DPT que não dá para atribuir a uma magia (charms elementais, Overpower/Overflux, homing missiles).
- apiRequest = corpo exato enviado ao POST /damage; shareLink = link da calculadora para o jogador conferir.
- questions = perguntas a fazer ao jogador (ex.: quantos alvos estavam com HP vermelho).
Opções: creaturesHitDefaults decide o que fazer quando falta creaturesHit: "estimate" (padrão: valores de referência, ou 1 com aviso), "one" (sempre 1 com aviso) ou "none" (erro pedindo o valor). huntType/partyMode/spawn refinam a estimativa.
Skills, magic level e crit devem ser os valores FINAIS da ficha (não some buffs de novo). Erros de validação voltam em pt-BR com candidatos de nomes parecidos.`;

const inputSchema = {
  build: buildInputSchema.optional().describe('Build montada pela IA (use tibia_search_game_data para achar nomes/ids).'),
  shareLink: z.string().min(1).optional().describe('Link da calculadora do TibiaTools (https://tibiatools.io/tools/calculator?s=...) ou só o valor de "s".'),
  whichBuild: z.enum(ShareLinkBuild).default(ShareLinkBuild.A).describe('Qual build do link calcular (A ou B). Padrão A.'),
  creaturesHitDefaults: z
    .enum(CreaturesHitDefaultsMode)
    .default(CreaturesHitDefaultsMode.Estimate)
    .describe('O que fazer quando falta creaturesHit: estimate (padrão), one ou none.'),
  huntType: z.enum(HuntType).optional().describe('Tipo de hunt para a estimativa: area, boss ou mixed.'),
  partyMode: z.enum(PartyMode).optional().describe('solo ou party, para a estimativa.'),
  spawn: z.string().min(1).max(MAX_NAME_LENGTH).optional().describe('Spawn onde o jogador caça (refina a estimativa quando há dados daquele spawn).'),
};

/** Arguments of `tibia_calculate_damage` after schema defaults. */
export interface CalculateDamageArgs {
  readonly build?: BuildInput | undefined;
  readonly shareLink?: string | undefined;
  readonly whichBuild: ShareLinkBuild;
  readonly creaturesHitDefaults: CreaturesHitDefaultsMode;
  readonly huntType?: HuntType | undefined;
  readonly partyMode?: PartyMode | undefined;
  readonly spawn?: string | undefined;
}

/** `data` of the `tibia_calculate_damage` result. */
export interface CalculateDamageData {
  readonly summary: InterpretedResult['summary'];
  readonly rotation: InterpretedResult['rotation'];
  readonly unattributedDpt: number;
  readonly apiRequest: DamageRequest;
  readonly shareLink: string;
  readonly questions: readonly BuildQuestion[];
}

interface PreparedRequest {
  readonly request: DamageRequest;
  readonly rows: readonly NormalizedRotationRow[];
  readonly warnings: readonly ToolWarning[];
  readonly questions: readonly BuildQuestion[];
}

type PrepareResult = { readonly isValid: true; readonly prepared: PreparedRequest } | { readonly isValid: false; readonly error: CallToolResult };

/** Where the build comes from: exactly one of a `BuildInput` or a share link. */
type CalculationSource = { readonly build: BuildInput } | { readonly shareLink: string };

/** Registers `tibia_calculate_damage`: one engine call, with creatures-hit origin per rotation part. */
export function registerCalculateDamageTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    CALCULATE_DAMAGE_TOOL_NAME,
    { title: 'Calcular dano (TibiaTools)', description: DESCRIPTION, inputSchema },
    async (args) => handleCalculateDamage({ args, deps }),
  );
}

/** Runs `tibia_calculate_damage`; never throws. */
export async function handleCalculateDamage(params: {
  readonly args: CalculateDamageArgs;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  const { args, deps } = params;
  const source = selectSource(args);
  if (!source) {
    return buildToolError({ message: 'Informe exatamente um entre "build" e "shareLink".' });
  }

  try {
    const catalog = await deps.meta.getCatalog();
    const preparation = prepareRequest({ args, source, catalog });
    if (!preparation.isValid) {
      return preparation.error;
    }

    const { prepared } = preparation;
    const response = await deps.engine.calculate(prepared.request);
    const interpreted = interpretResult({ response, rows: prepared.rows, request: prepared.request });
    const data: CalculateDamageData = {
      summary: interpreted.summary,
      rotation: interpreted.rotation,
      unattributedDpt: interpreted.unattributedDpt,
      apiRequest: prepared.request,
      shareLink: encodeShareLink({ buildA: prepared.request, spells: catalog.spells }),
      questions: prepared.questions,
    };

    return buildToolResult({
      summary: buildSummary(data),
      payload: {
        data,
        warnings: [...staleWarnings(catalog), ...prepared.warnings, ...interpreted.warnings],
        provenance: buildProvenance({
          engineUrl: deps.config.tibiatoolsApiUrl,
          catalog,
          isClassificadorUsed: isClassificadorUsed(prepared.rows),
          isTibiaPalDefaultUsed: isTibiaPalDefaultUsed(prepared.rows),
        }),
      },
    });
  } catch (error) {
    if (error instanceof ShareLinkError) {
      return buildToolError({ message: error.message });
    }
    return buildToolErrorFromException(error);
  }
}

function selectSource(args: CalculateDamageArgs): CalculationSource | null {
  if (args.build !== undefined && args.shareLink === undefined) {
    return { build: args.build };
  }
  if (args.shareLink !== undefined && args.build === undefined) {
    return { shareLink: args.shareLink };
  }
  return null;
}

function prepareRequest(params: {
  readonly args: CalculateDamageArgs;
  readonly source: CalculationSource;
  readonly catalog: MetaCatalog;
}): PrepareResult {
  const { args, source, catalog } = params;
  if ('shareLink' in source) {
    return prepareFromShareLink({ shareLink: source.shareLink, whichBuild: args.whichBuild, catalog });
  }

  const normalized = normalizeBuild({
    build: source.build,
    catalog,
    creaturesHitDefaults: args.creaturesHitDefaults,
    estimate: estimateCreaturesHit,
    huntType: args.huntType,
    partyMode: args.partyMode,
    spawn: args.spawn,
  });
  if (!normalized.isValid) {
    return { isValid: false, error: validationError(normalized.errors) };
  }
  return { isValid: true, prepared: normalized };
}

function prepareFromShareLink(params: {
  readonly shareLink: string;
  readonly whichBuild: ShareLinkBuild;
  readonly catalog: MetaCatalog;
}): PrepareResult {
  const decoded = decodeShareLink(params.shareLink);
  const request = params.whichBuild === ShareLinkBuild.B ? decoded.buildB : decoded.buildA;
  const errors = findInvalidRequestNumbers(request);
  if (errors.length > 0) {
    return { isValid: false, error: validationError(errors) };
  }

  const warnings: ToolWarning[] = [];
  if (decoded.isDefaultEmptyState) {
    warnings.push({
      code: WarningCode.EmptyShareLink,
      message: 'O link é a calculadora vazia (knight nível 8, sem arma e sem rotação). Peça ao jogador o link copiado depois de preencher a build.',
    });
  }
  if (!request.targets?.length) {
    warnings.push({
      code: WarningCode.NoCreatureMix,
      message: 'O link não tem criaturas: o cálculo não aplica resistências, armadura nem charms.',
    });
  }
  if (request.stats.vocation === 'monk') {
    warnings.push({
      code: WarningCode.MonkApproximation,
      message: 'Monk é aproximado no TibiaTools (fixo em Virtue of Harmony); trate os números como estimativa.',
    });
  }

  const rows = buildRowsFromRequest({ request, catalog: params.catalog, sourceDetail: SHARE_LINK_SOURCE_DETAIL });
  return { isValid: true, prepared: { request, rows, warnings, questions: [] } };
}

function validationError(errors: readonly BuildValidationError[]): CallToolResult {
  const list = errors.map((error) => `- ${error.field}: ${error.message}`).join('\n');
  return buildToolError({
    message: `A build tem ${errors.length} problema(s); corrija e tente de novo:\n${list}`,
    details: { errors },
  });
}

function staleWarnings(catalog: MetaCatalog): ToolWarning[] {
  if (!catalog.isStale) {
    return [];
  }
  return [
    {
      code: WarningCode.StaleGameData,
      message: 'Os dados do jogo vieram de um cache vencido (TibiaTools fora do ar); nomes e ids podem estar desatualizados.',
    },
  ];
}

function formatNumber(value: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
}

function buildSummary(data: CalculateDamageData): string {
  const top = [...data.rotation].sort((first, second) => second.dptContribution - first.dptContribution)[0];
  const topText = top ? ` Maior fatia: ${top.name} (~${Math.round(top.approxShareOfDpt * 100)}% do DPT).` : '';
  const questionText = data.questions.length > 0 ? ` ${data.questions.length} pergunta(s) para o jogador em questions.` : '';
  return (
    `Dano efetivo por turno (DPT): ${formatNumber(data.summary.damagePerTurn)}; por criatura atingida (DPH): ` +
    `${formatNumber(data.summary.damagePerHit)}; charms: ${formatNumber(data.summary.damageFromCharms)}/turno.${topText}${questionText}`
  );
}
