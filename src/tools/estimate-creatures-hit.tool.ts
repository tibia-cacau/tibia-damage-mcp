import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  CreaturesHitQuestionCode,
  estimateCreaturesHitReport,
  type CreaturesHitQuestion,
  type CreaturesHitReport,
  type ExplicitCreaturesHit,
} from '../domain/creatures-hit.js';
import { loadResolverAliases, normalizeName, resolveByIdOrName } from '../domain/name-resolver.js';
import type { IdOrName } from '../models/build-input.models.js';
import {
  CreaturesHitSource,
  HuntType,
  PartyMode,
  type CreaturesHitEstimate,
} from '../models/creatures-hit.models.js';
import { MetaResourceName, type MetaCatalog, type MetaSpell, type VocationId } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the creatures-hit estimator tool. */
export const ESTIMATE_CREATURES_HIT_TOOL_NAME = 'tibia_estimate_creatures_hit';

/** Highest average accepted from the player; real averages stay below ~20. */
export const MAX_CREATURES_HIT_VALUE = 50;
const MAX_SPELLS = 30;
const MAX_NAME_LENGTH = 100;
const MAX_CANDIDATES_SHOWN = 3;
const NUMERIC_REFERENCE_PATTERN = /^\d+$/;

const DESCRIPTION = `Estima creaturesHit: a MÉDIA de criaturas atingidas por cast de cada spell (ou de cada parte de uma spell agrupada). É o número que vai em rotation[].creaturesHit / creaturesHitByPart do tibia_calculate_damage. NÃO é o mix de criaturas da hunt (isso vem do tibia_parse_hunt_analyser).
Precedência, sempre informada no campo source de cada estimativa:
1. user: o número que o jogador disse (overrides).
2. measured: valor medido em logs, ex.: Classificador do Porfz via tibia_measure_creatures_hit (measured, com casts).
3. default: tabela tibia://creatures-hit/defaults, escolhida do nível mais específico com dados: spawn → vocação × solo/party → vocação. Traz as médias do TibiaPal (Kusnier, a partir do estudo do Porfz com o Classificador), por vocação, para hunts de área.
4. fallback-1: 1 alvo (padrão da API), confiança baixa: diga ao jogador que é um palpite e peça a média ou uma medição.
Regras:
- huntType "boss": 1 alvo por cast; 0 nas partes extras que atingem outro grupo (Red HP/Green HP de Executioner's Throw e bursts, laterais "Sides" de beams). Boss com adds precisa de medição.
- Auto-attack de knight, monk, sorcerer e druid = 1 (regra do jogo). Paladin com munição de área atinge várias criaturas: informe o valor.
- range {low, high} = variação entre as médias de spawns diferentes (2+ spawns com 30+ casts). Sem range = sem dados de variação entre hunts: não invente uma faixa.
- confidence (high/medium/low) vem do número de casts por trás do valor.
- Spells agrupadas: cada parte (part = targetsLabel, ex.: "Red HP" e "No bonus" do Executioner's Throw) tem o próprio valor; as partes atingem grupos disjuntos (total = soma). Para estimar a parte com bônus da Wheel, peça a variante com stage (ex.: "Executioner's Throw (Stage 2)"). Um override no nome base ou apelido ("exec": 4) é o TOTAL da spell e é dividido pela fração medida (aviso BUNDLE_TARGETS_SPLIT_ASSUMED); no nome exato da parte, ou por id, vale só para a parte.
- questions traz o que perguntar ao jogador (stage, divisão do total, solo/party, medição). Valores são médias ≥ 0 e podem ter casas decimais.`;

const idOrNameSchema = z.union([z.number().int().nonnegative(), z.string().trim().min(1).max(MAX_NAME_LENGTH)]);
const creaturesHitValueSchema = z.number().min(0).max(MAX_CREATURES_HIT_VALUE);

const inputSchema = {
  vocation: z.string().trim().min(1).max(MAX_NAME_LENGTH).describe('Vocação: knight, paladin, sorcerer, druid ou monk (aceita EK, RP, MS, ED, EM).'),
  spells: z
    .array(idOrNameSchema)
    .min(1)
    .max(MAX_SPELLS)
    .describe('Spells da rotação: id, nome, encantamento ("exori gran") ou apelido ("gfb"). Inclua o auto-attack (id 1) se ele fizer parte da rotação.'),
  huntType: z.enum(HuntType).optional().describe('Tipo de hunt: area (padrão), boss ou mixed.'),
  partyMode: z.enum(PartyMode).optional().describe('solo ou party; muda a média e a faixa.'),
  spawn: z.string().trim().max(MAX_NAME_LENGTH).optional().describe('Nome do spawn onde o jogador caça (usado quando a tabela tem média daquele spawn).'),
  overrides: z
    .record(z.string().trim().min(1).max(MAX_NAME_LENGTH), creaturesHitValueSchema)
    .optional()
    .describe('Valores ditos pelo jogador: spell (id, nome, encantamento ou apelido) → média de criaturas por cast. Vencem tudo (source user).'),
  measured: z
    .array(
      z.object({
        spell: idOrNameSchema,
        creaturesHit: creaturesHitValueSchema,
        casts: z.number().int().min(1).optional().describe('Casts medidos por trás da média.'),
        huntType: z
          .enum(HuntType)
          .optional()
          .describe('Tipo de hunt em que a medição foi feita (campo huntType do tibia_measure_creatures_hit). Sem ele, ou se diferir do huntType pedido, vem o aviso MEASURED_CONTEXT_MISMATCH.'),
      }),
    )
    .max(MAX_SPELLS)
    .optional()
    .describe('Valores medidos (ex.: saída do tibia_measure_creatures_hit). Vencem os defaults (source measured).'),
};

interface MeasuredInput {
  readonly spell: IdOrName;
  readonly creaturesHit: number;
  readonly casts?: number | undefined;
  readonly huntType?: HuntType | undefined;
}

interface EstimateCreaturesHitArgs {
  readonly vocation: string;
  readonly spells: readonly IdOrName[];
  readonly huntType?: HuntType | undefined;
  readonly partyMode?: PartyMode | undefined;
  readonly spawn?: string | undefined;
  readonly overrides?: Readonly<Record<string, number>> | undefined;
  readonly measured?: readonly MeasuredInput[] | undefined;
}

/** Data returned by `tibia_estimate_creatures_hit`. */
export interface EstimateCreaturesHitResult {
  readonly vocation: VocationId;
  readonly estimates: readonly CreaturesHitEstimate[];
  readonly questions: readonly CreaturesHitQuestion[];
}

interface ResolvedSpells {
  readonly spellIds: readonly number[];
  readonly questions: readonly CreaturesHitQuestion[];
}

interface ResolvedExplicitValues {
  readonly values: readonly ExplicitCreaturesHit[];
  readonly questions: readonly CreaturesHitQuestion[];
}

/** Registers `tibia_estimate_creatures_hit`: creatures hit per cast with source, confidence and range. */
export function registerEstimateCreaturesHitTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    ESTIMATE_CREATURES_HIT_TOOL_NAME,
    { title: 'Estimar criaturas atingidas por cast', description: DESCRIPTION, inputSchema },
    async (args) => handleEstimate({ args, deps }),
  );
}

async function handleEstimate(params: {
  readonly args: EstimateCreaturesHitArgs;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  try {
    const { args } = params;
    const catalog = await params.deps.meta.getCatalog();
    const vocation = resolveVocation({ reference: args.vocation, catalog });
    if (!vocation) {
      return buildToolError({
        message: `Vocação "${args.vocation}" não reconhecida. Use knight, paladin, sorcerer, druid ou monk.`,
      });
    }

    const spells = resolveSpells({ references: args.spells, catalog });
    const explicit = resolveExplicitValues({ args, catalog });
    const report = estimateCreaturesHitReport({
      catalog,
      vocation,
      spellIds: spells.spellIds,
      huntType: args.huntType,
      partyMode: args.partyMode,
      spawn: args.spawn,
      explicitValues: explicit.values,
    });
    const data: EstimateCreaturesHitResult = {
      vocation,
      estimates: report.estimates,
      questions: [...spells.questions, ...explicit.questions, ...report.questions],
    };

    return buildToolResult({
      summary: buildSummary(data),
      payload: {
        data,
        warnings: [...buildWarnings({ report, catalog }), ...buildMeasuredContextWarnings(args)],
        provenance: buildProvenance({
          engineUrl: params.deps.config.tibiatoolsApiUrl,
          catalog,
          isClassificadorUsed: report.usage.usedMeasured || report.usage.usedDefaultRows,
          isTibiaPalDefaultUsed: report.usage.usedDefaultRows,
        }),
      },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}

function resolveVocation(params: { readonly reference: string; readonly catalog: MetaCatalog }): VocationId | null {
  const result = resolveByIdOrName({
    items: params.catalog.vocations,
    reference: params.reference,
    aliases: loadResolverAliases(MetaResourceName.Vocations),
  });
  return result.isResolved ? result.item.id : null;
}

function resolveSpells(params: { readonly references: readonly IdOrName[]; readonly catalog: MetaCatalog }): ResolvedSpells {
  const spellIds: number[] = [];
  const questions: CreaturesHitQuestion[] = [];
  for (const reference of params.references) {
    const resolved = resolveSpell({ reference, catalog: params.catalog });
    if (resolved.spell) {
      spellIds.push(resolved.spell.id);
      continue;
    }

    questions.push(resolved.question);
  }

  return { spellIds, questions };
}

type SpellResolution =
  | { readonly spell: MetaSpell; readonly question?: undefined }
  | { readonly spell?: undefined; readonly question: CreaturesHitQuestion };

function resolveSpell(params: { readonly reference: IdOrName; readonly catalog: MetaCatalog }): SpellResolution {
  const result = resolveByIdOrName({
    items: params.catalog.spells,
    reference: params.reference,
    aliases: loadResolverAliases(MetaResourceName.Spells),
  });
  if (result.isResolved) {
    return { spell: result.item };
  }

  const candidates = result.candidates.slice(0, MAX_CANDIDATES_SHOWN).map((candidate) => candidate.item.name);
  const hint = candidates.length > 0 ? ` Você quis dizer: ${candidates.join(', ')}?` : ' Busque o nome certo com tibia_search_game_data.';
  return {
    question: {
      code: CreaturesHitQuestionCode.SpellNotFound,
      text: `Não reconheci a spell "${String(params.reference)}".${hint}`,
    },
  };
}

function resolveExplicitValues(params: {
  readonly args: EstimateCreaturesHitArgs;
  readonly catalog: MetaCatalog;
}): ResolvedExplicitValues {
  const userInputs = Object.entries(params.args.overrides ?? {}).map(([reference, creaturesHit]) => ({
    reference,
    creaturesHit,
    source: CreaturesHitSource.User as const,
    casts: undefined,
  }));
  const measuredInputs = (params.args.measured ?? []).map((entry) => ({
    reference: entry.spell,
    creaturesHit: entry.creaturesHit,
    source: CreaturesHitSource.Measured as const,
    casts: entry.casts,
  }));

  const values: ExplicitCreaturesHit[] = [];
  const questions: CreaturesHitQuestion[] = [];
  for (const input of [...userInputs, ...measuredInputs]) {
    const resolved = resolveSpell({ reference: input.reference, catalog: params.catalog });
    if (!resolved.spell) {
      questions.push(resolved.question);
      continue;
    }

    values.push({
      spellId: resolved.spell.id,
      creaturesHit: input.creaturesHit,
      source: input.source,
      ...(input.casts === undefined ? {} : { casts: input.casts }),
      isBundleTotal: isBundleTotalReference({ reference: input.reference, spell: resolved.spell, catalog: params.catalog }),
    });
  }

  return { values, questions };
}

/**
 * A value given on the base name or a nickname of a staged bundle ("exec": 4) is the spell total;
 * a value given by id or by the exact part name ("Executioner's Throw (No Bonus)") is one part.
 */
function isBundleTotalReference(params: {
  readonly reference: IdOrName;
  readonly spell: MetaSpell;
  readonly catalog: MetaCatalog;
}): boolean {
  const { reference, spell } = params;
  if (typeof reference === 'number' || NUMERIC_REFERENCE_PATTERN.test(reference.trim())) {
    return false;
  }

  if (spell.isExtra || normalizeName(reference) === normalizeName(spell.name)) {
    return false;
  }

  return params.catalog.spells.some(
    (candidate) => candidate.isExtra && candidate.id !== spell.id && candidate.bundledSpellIds.includes(spell.id),
  );
}

function buildWarnings(params: { readonly report: CreaturesHitReport; readonly catalog: MetaCatalog }): readonly ToolWarning[] {
  const { report, catalog } = params;
  const warnings: ToolWarning[] = [];
  const fallbackNames = [
    ...new Set(
      report.estimates
        .filter((estimate) => estimate.source === CreaturesHitSource.FallbackOne)
        .map((estimate) => estimate.spellName),
    ),
  ];
  if (fallbackNames.length > 0) {
    warnings.push({
      code: WarningCode.CreaturesHitFallbackOne,
      message: `Sem dado de alvos para: ${fallbackNames.join(', ')}. Usado 1 alvo por cast (padrão da API); em hunt de área o dano dessas spells fica subestimado.`,
    });
  }

  if (report.usage.usedDefaultRows) {
    warnings.push({
      code: WarningCode.CreaturesHitDefaultUsed,
      message: 'Alguns valores vêm da tabela padrão (tibia://creatures-hit/defaults), não da sua hunt; a origem de cada um está em sourceDetail.',
    });
  }

  if (report.usage.assumedBundleSplit) {
    warnings.push({
      code: WarningCode.BundleTargetsSplitAssumed,
      message: 'O total de alvos de uma spell agrupada foi dividido entre as partes pela fração medida (ver note); confirme a divisão com o jogador.',
    });
  }

  if (catalog.isStale) {
    warnings.push({
      code: WarningCode.StaleGameData,
      message: `Os dados do jogo são de ${catalog.fetchedAt} e não puderam ser atualizados agora (TibiaTools fora do ar); podem estar desatualizados.`,
    });
  }

  return warnings;
}

/**
 * PLANO §12.6: a measurement only fits hunts like the one it came from (on a boss every area
 * spell hits about 1), so a measurement of another or unknown hunt type is flagged.
 */
function buildMeasuredContextWarnings(args: EstimateCreaturesHitArgs): readonly ToolWarning[] {
  const measured = args.measured ?? [];
  const requested = args.huntType ?? HuntType.Area;
  const names = (entries: readonly MeasuredInput[]): string => entries.map((entry) => String(entry.spell)).join(', ');
  const mismatched = measured.filter((entry) => entry.huntType !== undefined && entry.huntType !== requested);
  const unknown = measured.filter((entry) => entry.huntType === undefined);
  const messages = [
    ...mismatched.map(
      (entry) =>
        `A medição de ${String(entry.spell)} foi feita em hunt "${String(entry.huntType)}", mas a estimativa é para hunt "${requested}"; o número de alvos pode não valer aqui.`,
    ),
    ...(unknown.length > 0
      ? [`As medições de ${names(unknown)} não dizem o tipo de hunt (area, boss ou mixed); confirme que foram numa hunt parecida com a da pergunta (em boss as magias de área ficam perto de 1 alvo).`]
      : []),
  ];

  return messages.map((message) => ({ code: WarningCode.MeasuredContextMismatch, message }));
}

function buildSummary(data: EstimateCreaturesHitResult): string {
  if (data.estimates.length === 0) {
    return 'Nenhuma spell reconhecida: veja as perguntas.';
  }

  const countBySource = (source: CreaturesHitSource): number =>
    data.estimates.filter((estimate) => estimate.source === source).length;
  const sourceText = [
    `${countBySource(CreaturesHitSource.User)} do jogador`,
    `${countBySource(CreaturesHitSource.Measured)} medidas`,
    `${countBySource(CreaturesHitSource.Default)} padrão`,
    `${countBySource(CreaturesHitSource.FallbackOne)} com fallback de 1 alvo`,
  ].join(', ');
  const questionText = data.questions.length === 0 ? '' : ` ${data.questions.length} pergunta(s) para o jogador.`;

  return `${data.estimates.length} estimativa(s) de criaturas por cast (${data.vocation}): ${sourceText}.${questionText}`;
}
