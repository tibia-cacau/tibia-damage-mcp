import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { BUNDLE_SPLIT_RULES, type BundleSplitRule } from '../constants/bundle-split.constants.js';
import {
  CREATURES_HIT_DEFAULT_ROWS,
  HIGH_CONFIDENCE_MIN_CASTS,
  MEDIUM_CONFIDENCE_MIN_CASTS,
  MIN_SPAWN_CASTS,
  selectServableRows,
  type CreaturesHitDefaultTableRow,
} from '../domain/creatures-hit.js';
import type { MetaSpell } from '../models/meta.models.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';

/** Registered name of the creatures-hit defaults resource. */
export const CREATURES_HIT_DEFAULTS_RESOURCE_NAME = 'creatures-hit-defaults';
/** URI of the creatures-hit defaults resource (PLANO §5.2). */
export const CREATURES_HIT_DEFAULTS_RESOURCE_URI = 'tibia://creatures-hit/defaults';

const JSON_MIME_TYPE = 'application/json';

/** A default row as served, with the spell name when the game data is available. */
export interface CreaturesHitDefaultView extends CreaturesHitDefaultTableRow {
  readonly spellName: string | null;
}

/** Content of `tibia://creatures-hit/defaults`. */
export interface CreaturesHitDefaultsDocument {
  readonly description: string;
  readonly precedence: readonly string[];
  readonly selectionRule: string;
  readonly rangeRule: string;
  readonly confidenceRule: string;
  readonly permissionRule: string;
  readonly bundleSplitRules: readonly BundleSplitRule[];
  readonly rows: readonly CreaturesHitDefaultView[];
}

/**
 * Builds the defaults document: the servable rows (never rows still waiting for permission),
 * the rules the estimator applies and the measured bundle split fractions. Never throws.
 */
export async function buildCreaturesHitDefaultsDocument(params: {
  readonly deps: ToolDependencies;
  readonly rows?: readonly CreaturesHitDefaultTableRow[];
}): Promise<CreaturesHitDefaultsDocument> {
  const spellsById = await loadSpellsById(params.deps);
  const rows = selectServableRows(params.rows ?? CREATURES_HIT_DEFAULT_ROWS).map((row) => ({
    ...row,
    spellName: spellsById.get(row.spellId)?.name ?? null,
  }));

  return {
    description:
      'Médias padrão de criaturas atingidas por cast (creaturesHit), com fonte, data e permissão por linha. Usadas por tibia_estimate_creatures_hit quando o jogador não informou nem mediu o valor.',
    precedence: [
      'user: valor dito pelo jogador',
      'measured: valor medido em logs (ex.: Classificador do Porfz)',
      'default: esta tabela',
      'fallback-1: 1 alvo (padrão da API), confiança baixa',
    ],
    selectionRule:
      'O default vem do nível mais específico com dados: spawn (se o jogador disser onde caça) → vocação × solo/party → vocação. Em boss sem adds, 1 alvo para todas as spells.',
    rangeRule: `Faixa = menor e maior média por spawn da spell, no mesmo regime (solo ou party). Spawns com menos de ${MIN_SPAWN_CASTS} casts ficam fora. Com menos de 2 spawns válidos não há faixa ("sem dados de variação entre hunts"); nenhuma faixa é inventada.`,
    confidenceRule: `Confiança pelo número de casts: menos de ${MEDIUM_CONFIDENCE_MIN_CASTS} = baixa, menos de ${HIGH_CONFIDENCE_MIN_CASTS} = média, a partir disso = alta; casts desconhecidos = baixa.`,
    permissionRule:
      'Só entram valores publicados pelo próprio TibiaTools (public-tibiatools) ou com permissão do autor (granted). Linhas pendentes de permissão nunca são servidas.',
    bundleSplitRules: BUNDLE_SPLIT_RULES,
    rows,
  };
}

/** Registers `tibia://creatures-hit/defaults`: the default table with source, date and permission per row. */
export function registerCreaturesHitDefaultsResource(server: McpServer, deps: ToolDependencies): void {
  server.registerResource(
    CREATURES_HIT_DEFAULTS_RESOURCE_NAME,
    CREATURES_HIT_DEFAULTS_RESOURCE_URI,
    {
      title: 'Criaturas atingidas por cast: valores padrão',
      description:
        'Tabela de médias padrão de criaturas atingidas por cast, com fonte, data e permissão de cada linha, mais as regras de escolha, faixa e divisão de spells agrupadas.',
      mimeType: JSON_MIME_TYPE,
    },
    async (uri: URL): Promise<ReadResourceResult> => {
      const document = await buildCreaturesHitDefaultsDocument({ deps });
      return { contents: [{ uri: uri.href, mimeType: JSON_MIME_TYPE, text: JSON.stringify(document) }] };
    },
  );
}

/** Spell names are a convenience: when the game data is unavailable the rows are still served. */
async function loadSpellsById(deps: ToolDependencies): Promise<ReadonlyMap<number, MetaSpell>> {
  try {
    const catalog = await deps.meta.getCatalog();
    return new Map(catalog.spells.map((spell) => [spell.id, spell]));
  } catch {
    return new Map();
  }
}
