import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ShareLinkError, encodeShareLink } from '../domain/link-codec.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import type { MetaCatalog } from '../models/meta.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the share-link encoding tool. */
export const ENCODE_SHARE_LINK_TOOL_NAME = 'tibia_encode_share_link';

/** Longest build name accepted; the calculator shows it in the tab title. */
const MAX_BUILD_NAME_LENGTH = 100;

const DESCRIPTION = `Gera o link da calculadora do TibiaTools (https://tibiatools.io/tools/calculator?s=...) para uma ou duas builds, sem chamar o motor.
As builds usam o formato exato do POST /damage do TibiaTools (ids numéricos; use tibia_search_game_data ou o "request" de tibia_decode_share_link para obtê-los).
Semântica dos campos:
- rotation[].targets = média de criaturas atingidas POR CAST daquela spell (padrão 1); rotation[].ratio = frequência relativa de casts (padrão 1).
- targets (topo) = mix de criaturas da hunt com ratio = proporção de kills (padrão 1), NÃO é número de alvos.
- stats são os valores FINAIS da ficha (skills, magic level, crit); imbuementValue só aceita 0.1, 0.25 ou 0.5 (tiers 1–3).
- Sem weapon, o link usa "Fists" (id 1).
Com buildB, o link abre em modo comparação (A vs B). Sem buildB, a build B do link é uma cópia da A (comparação desligada).`;

const nonNegativeNumber = z.number().nonnegative();
const id = z.number().int().nonnegative();

/** Zod shape of the API `DamageRequest` accepted by the tool. */
export const damageRequestSchema = z.object({
  stats: z.object({
    vocation: z.enum(['knight', 'paladin', 'sorcerer', 'druid', 'monk']),
    stanceIds: z.array(id).optional().describe('Ids de stances (ex.: wheel/gem stances selecionáveis).'),
    level: nonNegativeNumber.optional(),
    bonus: nonNegativeNumber.optional().describe('Bônus de dano em % (ex.: 45 para +45%).'),
    skill: nonNegativeNumber.optional().describe('Skill principal final da vocação.'),
    magicLevel: nonNegativeNumber.optional().describe('Magic level final.'),
    critChance: nonNegativeNumber.optional().describe('Chance de crítico em % (ex.: 10).'),
    critDamage: nonNegativeNumber.optional().describe('Dano extra do crítico em % (ex.: 64).'),
    fatalChance: nonNegativeNumber.optional(),
    transcendenceChance: nonNegativeNumber.optional(),
    hitPoints: nonNegativeNumber.optional(),
    manaPoints: nonNegativeNumber.optional(),
    baseMagicLevel: nonNegativeNumber.optional(),
    axe: nonNegativeNumber.optional(),
    club: nonNegativeNumber.optional(),
    sword: nonNegativeNumber.optional(),
    fist: nonNegativeNumber.optional(),
    distance: nonNegativeNumber.optional(),
    shielding: nonNegativeNumber.optional(),
    fishing: nonNegativeNumber.optional(),
    imbuementElement: z.enum(['death', 'earth', 'energy', 'fire', 'ice']).optional(),
    // Any number is accepted here so the codec can answer with a pt-BR message when it is not a tier value.
    imbuementValue: nonNegativeNumber.optional().describe('Imbuement elemental: 0.1, 0.25 ou 0.5 (tiers 1, 2 e 3).'),
  }),
  weapon: z
    .object({ id, ammoId: id.optional(), shieldId: id.optional() })
    .optional()
    .describe('Arma (id), munição (ammoId) e escudo/spellbook (shieldId).'),
  perks: z.array(z.object({ id, value: z.number() })).optional(),
  rotation: z
    .array(
      z.object({
        id,
        targets: nonNegativeNumber.optional().describe('Média de criaturas atingidas por cast (padrão 1).'),
        ratio: nonNegativeNumber.optional().describe('Frequência relativa de casts (padrão 1).'),
      }),
    )
    .optional(),
  targets: z
    .array(
      z.object({
        id,
        ratio: nonNegativeNumber.optional().describe('Proporção de kills desta criatura (padrão 1).'),
        charmId: id.optional(),
        charmTier: z.number().int().min(1).max(3).optional(),
      }),
    )
    .optional()
    .describe('Mix de criaturas da hunt (NÃO é o número de alvos).'),
});

/** `data` of the `tibia_encode_share_link` result. */
export interface EncodeShareLinkData {
  readonly url: string;
}

function buildErrorResult(error: unknown): CallToolResult {
  if (error instanceof ShareLinkError) {
    return buildToolError({ message: error.message });
  }
  return buildToolErrorFromException(error);
}

async function loadCatalogOrNull(deps: ToolDependencies): Promise<MetaCatalog | null> {
  try {
    return await deps.meta.getCatalog();
  } catch {
    // The link is still valid without game data; only the rotation display order falls back to raw ids.
    return null;
  }
}

async function handleEncodeShareLink(params: {
  readonly buildA: DamageRequest;
  readonly buildB: DamageRequest | undefined;
  readonly buildName: string | undefined;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  try {
    const catalog = await loadCatalogOrNull(params.deps);
    const url = encodeShareLink({
      buildA: params.buildA,
      buildB: params.buildB,
      buildName: params.buildName,
      spells: catalog?.spells,
    });
    const data: EncodeShareLinkData = { url };
    const comparison = params.buildB ? ' (comparação A vs B)' : '';

    return buildToolResult({
      summary: `Link da calculadora do TibiaTools gerado${comparison}: ${url}`,
      payload: {
        data,
        warnings: [],
        provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog }),
      },
    });
  } catch (error) {
    return buildErrorResult(error);
  }
}

/** Registers `tibia_encode_share_link`: builds a TibiaTools calculator link from API requests. */
export function registerEncodeShareLinkTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    ENCODE_SHARE_LINK_TOOL_NAME,
    {
      title: 'Gerar link da calculadora do TibiaTools',
      description: DESCRIPTION,
      inputSchema: {
        buildA: damageRequestSchema.describe('Build principal (formato do POST /damage).'),
        buildB: damageRequestSchema.optional().describe('Segunda build para comparar com a A (opcional).'),
        buildName: z.string().max(MAX_BUILD_NAME_LENGTH).optional().describe('Nome mostrado na calculadora (opcional).'),
      },
    },
    async ({ buildA, buildB, buildName }) => handleEncodeShareLink({ buildA, buildB, buildName, deps }),
  );
}
