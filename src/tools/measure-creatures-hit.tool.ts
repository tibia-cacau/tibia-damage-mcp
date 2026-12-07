import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { mapMeasuredRows, type MeasuredAssumptions, type MeasuredMappingResult } from '../domain/measured-mapping.js';
import { HuntType } from '../models/creatures-hit.models.js';
import type { VocationId } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import {
  assertNotRawLog,
  ClassificadorParseError,
  classifyTierLabel,
  inferRowKind,
  parseClassificadorTable,
  type BundleStage,
  type ClassifiedTierLabel,
  type ExcludedTurns,
  type MeasuredRow,
  type MeasuredTier,
} from '../parsers/classificador-table.parser.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the tool that imports measured creatures hit (Classificador table or typed rows). */
export const MEASURE_CREATURES_HIT_TOOL_NAME = 'tibia_measure_creatures_hit';

/** Public page of the Classificador, credited in every result. */
export const CLASSIFICADOR_URL = 'https://lucasporfz.github.io/classificador/';
const CLASSIFICADOR_SOURCE_NAME = 'Classificador (Porfz)';

/** Pasted text limit (PLANO §12.6): a results table is a few KB; raw logs are hundreds of KB. */
export const MAX_TEXT_BYTES = 64 * 1024;
const MAX_ROWS = 60;
const MAX_TIERS_PER_ROW = 4;
const MAX_LABEL_LENGTH = 80;
const MAX_INCANTATION_LENGTH = 40;
const MAX_HITS_MEAN = 50;
const MAX_TURNS = 100_000;
const MAX_PERCENT = 100;
/** Coverage is reported with 4 decimals (0.9423 = 94.23%). */
const COVERAGE_ROUNDING_FACTOR = 10_000;

const TOO_LARGE_MESSAGE = 'Texto maior que 64 KB. Cole só a tabela de resultados do Classificador, não o log bruto.';

/** Where the measurement came from. */
export enum MeasureSource {
  ClassificadorText = 'classificador_text',
  Rows = 'rows',
  ClassificadorJson = 'classificador_json',
}

/** Who produced the rows of `source: "rows"`. */
export enum MeasuredRowsOrigin {
  Classificador = 'classificador',
  Manual = 'manual',
  Screenshot = 'screenshot',
}

const VOCATION_IDS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const satisfies readonly VocationId[];
const stageSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const DESCRIPTION = `Importa a quantidade MEDIDA de criaturas atingidas por cast ("hits méd" / "avg hits") de uma hunt real, a partir da tabela de resultados do Classificador (by Porfz, ${CLASSIFICADOR_URL}) ou de valores informados pelo jogador.
Entrada (source):
- classificador_text: text = a tabela copiada do Classificador (PT ou EN, com ou sem o cabeçalho, separada por tab ou espaço; até 64 KB). Linhas fora da tabela (ex.: cabeçalho com o nome do personagem) são ignoradas e nunca devolvidas. NUNCA envie o Server Log bruto.
- rows: origin = classificador | manual | screenshot (use screenshot quando você transcreveu um print) e rows = [{ label (nome da magia ou encantamento), turns (casts que acertaram algo), hitsMean (média de alvos por cast), tiers? = sub-linhas [{ label ("com bônus (×2.25)", "lateral", "segunda explosão (Stage 2)", "Red HP"…), hitsMean, multiplier?, stage? }] }]. Não mande a coluna "ajustados (grav san)" como hitsMean.
- classificador_json: ainda não suportado.
Comuns: huntType = area | boss | mixed (se faltar, vira pergunta), vocation, assume = { execThrowMultiplier (2, 2.25 ou 2.5), beamMasteryStage (1–3), grenadeStage (1–3) } confirmados pelo jogador.
Saída (data): rotation[] por parte do TibiaTools { spellId (null se depende de estágio não confirmado), baseSpellId, part (targetsLabel: "No bonus", "Red HP", "Green HP", "Central", "Sides", "Primary", "Repeat"), stage, creaturesHit (média de criaturas por cast), ratio (= turns), turns (casts medidos), uptimePct, confidence (pelo número de casts e cobertura), derivation (tier | row | deathEcho(P+0.5E)/1.5) }, suggestedRotation (pronta para tibia_calculate_damage), autoAttack, gravSanAdjusted, unmodeled[] (magias que o TibiaTools não tem), questions[] (pergunte ao jogador antes de calcular). A medição vale para ESTA hunt: boss dá ~1 alvo para magias de área. Uptime não está embutido em creaturesHit. Cite sempre o Classificador (Porfz).`;

const tierSchema = z.object({
  label: z.string().min(1).max(MAX_LABEL_LENGTH).describe('Sub-linha: "sem bônus", "com bônus (×2.25)", "central", "lateral", "primeira explosão", "segunda explosão (Stage 2)" ou o targetsLabel do TibiaTools.'),
  hitsMean: z.number().min(0).max(MAX_HITS_MEAN).describe('Média de criaturas atingidas por cast da magia, só nesta parte.'),
  multiplier: z.number().positive().optional().describe('×A do Executioner\'s Throw, ×1.2/1.4/1.6 dos bursts ou ×F da lateral do beam, se mostrado.'),
  stage: stageSchema.optional().describe('Stage N da segunda explosão, se mostrado.'),
});

const rowSchema = z.object({
  label: z.string().min(1).max(MAX_LABEL_LENGTH).describe('Nome da magia/runa como na tabela (ex.: "Executioner\'s Throw", "Auto ataque") ou encantamento.'),
  incantation: z.string().max(MAX_INCANTATION_LENGTH).optional().describe('Encantamento, se conhecido (ex.: "exori amp kor").'),
  turns: z.number().int().min(1).max(MAX_TURNS).describe('Turnos/casts em que a magia acertou pelo menos uma criatura.'),
  turnsPct: z.number().min(0).max(MAX_PERCENT).optional().describe('Percentual de uptime mostrado ao lado dos turnos, se houver.'),
  hitsMean: z.number().min(0).max(MAX_HITS_MEAN).describe('Média de criaturas atingidas por cast (coluna "hits méd").'),
  gravSanAdjustedHits: z.number().min(0).optional().describe('Valor da coluna "ajustados (grav san)", se existir; nunca é usado como criaturas.'),
  tiers: z.array(tierSchema).max(MAX_TIERS_PER_ROW).optional(),
});

const inputSchema = {
  source: z.enum(MeasureSource).describe('Formato da medição.'),
  text: z.string().max(MAX_TEXT_BYTES, TOO_LARGE_MESSAGE).optional().describe('Tabela copiada do Classificador (source classificador_text).'),
  origin: z.enum(MeasuredRowsOrigin).optional().describe('Quem produziu as linhas (source rows). Use screenshot se você transcreveu um print.'),
  rows: z.array(rowSchema).max(MAX_ROWS).optional().describe('Linhas medidas (source rows).'),
  json: z.unknown().optional().describe('Export JSON do Classificador (ainda não suportado).'),
  huntType: z.enum(HuntType).optional().describe('Tipo da hunt medida: area, boss ou mixed.'),
  vocation: z.enum(VOCATION_IDS).optional().describe('Vocação do personagem medido.'),
  assume: z
    .object({
      execThrowMultiplier: z.number().min(2).max(2.5).optional().describe('Bônus "A" do Executioner\'s Throw no Wheel: 2, 2.25 ou 2.5.'),
      beamMasteryStage: stageSchema.optional().describe('Estágio do Beam Mastery (1–3).'),
      grenadeStage: stageSchema.optional().describe('Estágio da Divine Grenade (1–3).'),
    })
    .optional()
    .describe('Escolhas do Wheel confirmadas pelo jogador; vencem o que a tabela inferiu.'),
};

type RowArgs = z.infer<typeof rowSchema>;
type TierArgs = z.infer<typeof tierSchema>;

interface MeasureArgs {
  readonly source: MeasureSource;
  readonly text?: string | undefined;
  readonly origin?: MeasuredRowsOrigin | undefined;
  readonly rows?: readonly RowArgs[] | undefined;
  readonly json?: unknown;
  readonly huntType?: HuntType | undefined;
  readonly vocation?: VocationId | undefined;
  readonly assume?: MeasuredAssumptions | undefined;
}

/** Rows ready for mapping plus what was learned while reading them. */
interface ImportedRows {
  readonly rows: readonly MeasuredRow[];
  readonly ignoredCount: number;
  readonly hasGravSanAdjustedColumn: boolean;
  readonly coverage?: number;
  readonly totalTurns?: number;
}

/** Credit block of a measurement (PLANO §12.6). */
export interface MeasurementProvenance {
  readonly source: string;
  readonly url: string;
  readonly importFormat: MeasureSource;
  readonly origin: MeasuredRowsOrigin;
  /** The table does not show the engine version; only a future JSON export would. */
  readonly engineVersion: string | null;
}

/** Data returned by `tibia_measure_creatures_hit`. */
export interface MeasureCreaturesHitResult extends MeasuredMappingResult {
  readonly measurement: MeasurementProvenance;
  readonly totalTurns?: number;
}

/** Registers `tibia_measure_creatures_hit`: imports measured creatures hit (no engine call). */
export function registerMeasureCreaturesHitTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    MEASURE_CREATURES_HIT_TOOL_NAME,
    { title: 'Importar medição de criaturas atingidas (Classificador)', description: DESCRIPTION, inputSchema },
    async (args) => handleMeasure({ args, deps }),
  );
}

async function handleMeasure(params: { readonly args: MeasureArgs; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  const { args, deps } = params;
  const input = validateInput(args);
  if (typeof input === 'string') {
    return buildToolError({ message: input });
  }

  try {
    const imported = importRows(input);
    const catalog = await deps.meta.getCatalog();
    const mapping = mapMeasuredRows({
      rows: imported.rows,
      catalog,
      ...(args.vocation ? { vocation: args.vocation } : {}),
      ...(args.huntType ? { huntType: args.huntType } : {}),
      ...(args.assume ? { assume: args.assume } : {}),
      ...(imported.coverage === undefined ? {} : { coverage: imported.coverage }),
      hasGravSanAdjustedColumn: imported.hasGravSanAdjustedColumn,
    });
    const origin = input.source === MeasureSource.Rows ? input.origin : MeasuredRowsOrigin.Classificador;
    const data: MeasureCreaturesHitResult = {
      ...mapping,
      measurement: {
        source: origin === MeasuredRowsOrigin.Manual ? 'Informado pelo jogador' : CLASSIFICADOR_SOURCE_NAME,
        url: CLASSIFICADOR_URL,
        importFormat: input.source,
        origin,
        engineVersion: null,
      },
      ...(imported.totalTurns === undefined ? {} : { totalTurns: imported.totalTurns }),
    };

    return buildToolResult({
      summary: buildSummary(data),
      payload: {
        data,
        warnings: [...buildImportWarnings({ origin, imported }), ...mapping.warnings],
        provenance: buildProvenance({
          engineUrl: deps.config.tibiatoolsApiUrl,
          catalog,
          isClassificadorUsed: origin !== MeasuredRowsOrigin.Manual,
        }),
      },
    });
  } catch (error) {
    if (error instanceof ClassificadorParseError) {
      return buildToolError({ message: error.message, details: { kind: error.kind } });
    }

    return buildToolErrorFromException(error);
  }
}

/** Arguments after the per-source checks that a flat MCP input schema cannot express. */
type ValidatedInput =
  | { readonly source: MeasureSource.ClassificadorText; readonly text: string }
  | { readonly source: MeasureSource.Rows; readonly rows: readonly RowArgs[]; readonly origin: MeasuredRowsOrigin };

/** Returns the validated input, or a pt-BR error message. */
function validateInput(args: MeasureArgs): ValidatedInput | string {
  if (args.source === MeasureSource.ClassificadorJson) {
    return 'O export JSON do Classificador ainda não é suportado. Cole a tabela de resultados (source "classificador_text") ou envie as linhas (source "rows").';
  }

  if (args.source === MeasureSource.ClassificadorText) {
    return validateText(args.text);
  }

  if (!args.rows || args.rows.length === 0) {
    return 'Para source "rows", envie pelo menos uma linha em rows (label, turns, hitsMean).';
  }

  if (!args.origin) {
    return 'Para source "rows", informe origin: "classificador", "manual" ou "screenshot".';
  }

  return { source: MeasureSource.Rows, rows: args.rows, origin: args.origin };
}

function validateText(text: string | undefined): ValidatedInput | string {
  if (!text || text.trim() === '') {
    return 'Para source "classificador_text", envie em text a tabela copiada do Classificador.';
  }

  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
    return TOO_LARGE_MESSAGE;
  }

  return { source: MeasureSource.ClassificadorText, text };
}

function importRows(input: ValidatedInput): ImportedRows {
  return input.source === MeasureSource.ClassificadorText ? importText(input.text) : importArgRows(input.rows);
}

function importText(text: string): ImportedRows {
  const parsed = parseClassificadorTable(text);
  const coverage = parsed.excludedTurns ? toCoverage(parsed.excludedTurns) : undefined;

  return {
    rows: parsed.rows,
    ignoredCount: parsed.ignoredLineCount,
    hasGravSanAdjustedColumn: parsed.hasGravSanAdjustedColumn,
    ...(coverage === undefined ? {} : { coverage }),
    ...(parsed.totalTurns === undefined ? {} : { totalTurns: parsed.totalTurns }),
  };
}

function toCoverage(excludedTurns: ExcludedTurns): number | undefined {
  if (excludedTurns.total <= 0) {
    return undefined;
  }

  const aligned = 1 - excludedTurns.excluded / excludedTurns.total;
  return Math.round(aligned * COVERAGE_ROUNDING_FACTOR) / COVERAGE_ROUNDING_FACTOR;
}

function importArgRows(rows: readonly RowArgs[]): ImportedRows {
  assertNotRawLog(rows.map((row) => `${row.label}\n${row.incantation ?? ''}\n${(row.tiers ?? []).map((tier) => tier.label).join('\n')}`).join('\n'));

  let ignoredCount = 0;
  const measuredRows = rows.map((row): MeasuredRow => {
    const tiers = (row.tiers ?? []).flatMap((tier): MeasuredTier[] => {
      const classified = classifyTierLabel(tier.label);
      ignoredCount += classified ? 0 : 1;
      return classified ? [buildTier({ classified, tier })] : [];
    });

    return {
      label: row.label.trim(),
      ...(row.incantation === undefined ? {} : { incantation: row.incantation }),
      kind: inferRowKind(row.label),
      turns: row.turns,
      ...(row.turnsPct === undefined ? {} : { turnsPct: row.turnsPct }),
      hitsMean: row.hitsMean,
      tiers,
    };
  });

  return {
    rows: measuredRows,
    ignoredCount,
    hasGravSanAdjustedColumn: rows.some((row) => row.gravSanAdjustedHits !== undefined),
  };
}

function buildTier(params: { readonly classified: ClassifiedTierLabel; readonly tier: TierArgs }): MeasuredTier {
  const { classified, tier } = params;
  const multiplier = tier.multiplier ?? classified.multiplier;
  const stage: BundleStage | undefined = tier.stage ?? classified.stage;

  return {
    kind: classified.kind,
    label: classified.label,
    hitsMean: tier.hitsMean,
    ...(multiplier === undefined ? {} : { multiplier }),
    ...(stage === undefined ? {} : { stage }),
  };
}

function buildImportWarnings(params: { readonly origin: MeasuredRowsOrigin; readonly imported: ImportedRows }): ToolWarning[] {
  const warnings: ToolWarning[] = [];
  if (params.origin === MeasuredRowsOrigin.Screenshot) {
    warnings.push({
      code: WarningCode.TranscribedByAi,
      message: 'Os números foram transcritos de um print pela IA; confira com a tabela original antes de confiar no resultado.',
    });
  }

  if (params.imported.ignoredCount > 0) {
    warnings.push({
      code: WarningCode.ExtraContentIgnored,
      message: `${params.imported.ignoredCount} linha(s) fora da tabela foram ignoradas; o conteúdo delas não foi usado nem devolvido (ex.: cabeçalho com o nome do personagem).`,
    });
  }

  return warnings;
}

function buildSummary(data: MeasureCreaturesHitResult): string {
  const parts = [
    `Medição importada (${data.measurement.source}): ${data.rotation.length} parte(s) de rotação`,
    data.autoAttack ? `auto-ataque ${data.autoAttack.creaturesHit} alvo(s)` : null,
    data.unmodeled.length > 0 ? `${data.unmodeled.length} fora do TibiaTools` : null,
    data.questions.length > 0 ? `${data.questions.length} pergunta(s) para o jogador antes de calcular` : null,
  ];

  return `${parts.filter((part) => part !== null).join('; ')}.`;
}
