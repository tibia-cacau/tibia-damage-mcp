import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { loadIncantations, loadResolverAliases, searchByName } from '../domain/name-resolver.js';
import { MetaResourceName, type MetaCatalog, type VocationId } from '../models/meta.models.js';
import type { NamedItem } from '../models/name-resolver.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import { MAX_NAME_LENGTH } from './build-input.schema.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the game-data search tool. */
export const SEARCH_GAME_DATA_TOOL_NAME = 'tibia_search_game_data';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const VOCATION_IDS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const satisfies readonly VocationId[];

const DESCRIPTION = `Busca dados do jogo usados pelo motor do TibiaTools (ids, nomes e atributos). Use para achar o id certo antes de montar uma build.
Recursos (resource):
- vocations: as 5 vocações (id é texto: knight, paladin, sorcerer, druid, monk).
- stances: posturas/buffs de vocação (Blood Rage, Master of Flames, Virtue of Justice…); campo vocation.
- weapons: armas (attack, skill, hands, ammoType, damage/damageType de wands e rods); campo vocations.
- ammo: munições de paladin (attack, hitChance, aoe = munição que acerta em área).
- shields: escudos e spellbooks (defense).
- perks: bônus de equipamento, Wheel of Destiny e gems (bonusType, valueType, valueDescription explica a unidade); campo vocations.
- spells: magias, runas e auto-ataque (id 1). Bundles: partes com isExtra=true não são selecionáveis sozinhas; escolha a parte base (ex.: Executioner's Throw = 6) e informe o estágio. Pode buscar pelo encantamento ("exori gran", "exevo max mort") ou apelidos ("gfb", "sd", "exec"); o campo incantation mostra o encantamento conhecido.
- creatures: criaturas (hitpoints, armor, mitigation e damageMods = multiplicador de dano recebido por elemento: 1 = normal, 1.1 = fraqueza de 10%, 0 = imune).
- charms: charms do bestiário (Low Blow, Overpower, Enflame…).
Filtros: query (nome, sem diferenciar maiúsculas/acentos; aceita erros de digitação; resultados trazem score 0–1, 1 = exato), vocation (mantém só itens daquela vocação quando o item tem vocation/vocations), ids (só esses ids numéricos). Sem query, lista na ordem da API. total = itens que passaram nos filtros (antes do limit).`;

const inputSchema = {
  resource: z.enum(MetaResourceName).describe('Tipo de dado do jogo a buscar.'),
  query: z.string().max(MAX_NAME_LENGTH).optional().describe('Nome, encantamento ou apelido a procurar (opcional).'),
  vocation: z.enum(VOCATION_IDS).optional().describe('Filtra itens da vocação (só afeta recursos com vocation/vocations).'),
  ids: z.array(z.number().int()).optional().describe('Restringe aos ids numéricos informados.'),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Máximo de itens retornados (1–${MAX_LIMIT}).`),
};

interface SearchGameDataArgs {
  readonly resource: MetaResourceName;
  readonly query?: string | undefined;
  readonly vocation?: VocationId | undefined;
  readonly ids?: readonly number[] | undefined;
  readonly limit: number;
}

/** One search result: the API item plus the match score and, for spells, the incantation. */
export type SearchGameDataItem = NamedItem & {
  readonly score?: number;
  readonly incantation?: string;
} & Readonly<Record<string, unknown>>;

/** Data returned by `tibia_search_game_data`. */
export interface SearchGameDataResult {
  readonly resource: MetaResourceName;
  readonly items: readonly SearchGameDataItem[];
  readonly total: number;
}

/** Registers `tibia_search_game_data`: searches the cached `/meta` catalog (no engine call). */
export function registerSearchGameDataTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    SEARCH_GAME_DATA_TOOL_NAME,
    { title: 'Buscar dados do jogo (TibiaTools)', description: DESCRIPTION, inputSchema },
    async (args) => handleSearch({ args, deps }),
  );
}

async function handleSearch(params: {
  readonly args: SearchGameDataArgs;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  try {
    const catalog = await params.deps.meta.getCatalog();
    const data = searchCatalog({ catalog, args: params.args });

    return buildToolResult({
      summary: buildSummary({ args: params.args, data }),
      payload: {
        data,
        warnings: buildWarnings(catalog),
        provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog }),
      },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}

/** Applies the id, vocation and query filters of `tibia_search_game_data` to the catalog. */
export function searchCatalog(params: {
  readonly catalog: MetaCatalog;
  readonly args: SearchGameDataArgs;
}): SearchGameDataResult {
  const { args } = params;
  const resourceItems: readonly NamedItem[] = params.catalog[args.resource];
  const filtered = resourceItems
    .filter((item) => isIdAllowed(item, args.ids))
    .filter((item) => isVocationAllowed(item, args.vocation));
  const incantationsById = args.resource === MetaResourceName.Spells ? groupIncantationsById() : new Map<number | string, string>();

  const query = args.query?.trim() ?? '';
  if (query === '') {
    const items = filtered.slice(0, args.limit).map((item) => withIncantation(item, incantationsById));
    return { resource: args.resource, items, total: filtered.length };
  }

  const scored = searchByName({
    items: filtered,
    query,
    limit: filtered.length,
    aliases: loadResolverAliases(args.resource),
  });
  const items = scored
    .slice(0, args.limit)
    .map(({ item, score }) => ({ ...withIncantation(item, incantationsById), score }));

  return { resource: args.resource, items, total: scored.length };
}

function isIdAllowed(item: NamedItem, ids: readonly number[] | undefined): boolean {
  if (!ids) {
    return true;
  }

  return ids.some((id) => id === item.id);
}

/** Items without vocation information (ammo, creatures, charms…) are never filtered out. */
function isVocationAllowed(item: NamedItem, vocation: VocationId | undefined): boolean {
  if (!vocation) {
    return true;
  }

  if ('vocations' in item && Array.isArray(item.vocations)) {
    return item.vocations.some((entry: unknown) => entry === vocation);
  }

  if ('vocation' in item && typeof item.vocation === 'string') {
    return item.vocation === vocation;
  }

  return true;
}

function groupIncantationsById(): ReadonlyMap<number | string, string> {
  const incantationsById = new Map<number | string, string>();
  for (const [incantation, id] of Object.entries(loadIncantations())) {
    incantationsById.set(id, incantation);
  }

  return incantationsById;
}

function withIncantation(item: NamedItem, incantationsById: ReadonlyMap<number | string, string>): SearchGameDataItem {
  const incantation = incantationsById.get(item.id);
  return incantation ? { ...item, incantation } : { ...item };
}

function buildWarnings(catalog: MetaCatalog): readonly ToolWarning[] {
  if (!catalog.isStale) {
    return [];
  }

  return [
    {
      code: WarningCode.StaleGameData,
      message: `Os dados do jogo são de ${catalog.fetchedAt} e não puderam ser atualizados agora (TibiaTools fora do ar); podem estar desatualizados.`,
    },
  ];
}

function buildSummary(params: { readonly args: SearchGameDataArgs; readonly data: SearchGameDataResult }): string {
  const { args, data } = params;
  const query = args.query?.trim();
  const queryText = query ? ` para "${query}"` : '';
  if (data.total === 0) {
    return `Nenhum item de "${args.resource}" encontrado${queryText}.`;
  }

  return `${data.items.length} de ${data.total} itens de "${args.resource}"${queryText}.`;
}
