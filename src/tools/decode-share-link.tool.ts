import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import { ShareLinkError, decodeShareLink, type DecodedShareLink } from '../domain/link-codec.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import type { MetaCatalog } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the share-link decoding tool. */
export const DECODE_SHARE_LINK_TOOL_NAME = 'tibia_decode_share_link';

/** Default of `rotation[].targets` / `rotation[].ratio` / `targets[].ratio` in the API. */
const API_DEFAULT_VALUE = 1;

const DESCRIPTION = `Decodifica um link de compartilhamento da calculadora do TibiaTools (https://tibiatools.io/tools/calculator?s=...) sem chamar o motor.
Aceita o link inteiro ou só o valor de "s"; corrige "%2B" e espaços que deveriam ser "+"; aceita links antigos (v1).
Devolve as duas builds (A e B) no formato exato do POST /damage ("request") e uma versão legível com nomes ("readable").
Semântica dos campos:
- rotation[].targets / readable.rotation[].creaturesHit = média de criaturas atingidas POR CAST daquela spell (1 = alvo único).
- rotation[].ratio = frequência relativa de casts no ciclo; ignorado para o auto-attack (spell id 1).
- targets (topo) / readable.creatureMix = mix de criaturas da hunt (quais monstros e proporção de kills), NÃO é número de alvos.
- skills, magic level e crit são os valores FINAIS que o jogador digitou na calculadora.
Build B só é relevante quando showSecondBuild = true (comparação).
Se isDefaultEmptyState = true, o link é a calculadora vazia (knight nível 8, sem arma e sem rotação): peça o link com a build preenchida.`;

/** A game-data reference with its resolved name (`null` when the id is not in the current game data). */
export interface NamedReference {
  readonly id: number;
  readonly name: string | null;
}

/** A perk of the build with its name. */
export interface ReadablePerk extends NamedReference {
  readonly value: number;
}

/** A rotation row of the build with names and the API defaults applied. */
export interface ReadableRotationRow {
  readonly spellId: number;
  readonly spellName: string | null;
  /** Target group of a bundle part (e.g. "Red HP", "No bonus", "Central", "Sides"); null for plain spells. */
  readonly targetsLabel: string | null;
  /** Average creatures hit per cast (`rotation[].targets` in the API). */
  readonly creaturesHit: number;
  /** Relative cast frequency; ignored by the engine for auto-attack. */
  readonly ratio: number;
}

/** A creature of the hunt mix with its name and charm. */
export interface ReadableCreature {
  readonly creatureId: number;
  readonly creatureName: string | null;
  /** Relative kill frequency in the hunt. */
  readonly ratio: number;
  readonly charm: (NamedReference & { readonly tier: number }) | null;
}

/** Player-readable view of one build of the link. */
export interface ReadableBuild {
  readonly vocation: string;
  readonly level: number | null;
  readonly weapon: NamedReference | null;
  readonly ammo: NamedReference | null;
  readonly shield: NamedReference | null;
  readonly stances: readonly NamedReference[];
  readonly perks: readonly ReadablePerk[];
  readonly rotation: readonly ReadableRotationRow[];
  readonly creatureMix: readonly ReadableCreature[];
}

/** One build of the link: the exact API request plus its readable view. */
export interface DecodedBuildView {
  readonly request: DamageRequest;
  readonly readable: ReadableBuild;
}

/** `data` of the `tibia_decode_share_link` result. */
export interface DecodeShareLinkData {
  readonly version: number;
  readonly sourceVersion: number;
  readonly isDefaultEmptyState: boolean;
  readonly showSecondBuild: boolean;
  readonly buildName: string;
  readonly buildA: DecodedBuildView;
  readonly buildB: DecodedBuildView;
}

const EMPTY_SHARE_LINK_WARNING: ToolWarning = {
  code: WarningCode.EmptyShareLink,
  message:
    'Este link é a calculadora vazia do TibiaTools (knight nível 8, sem arma, sem perks e sem rotação). ' +
    'Peça ao jogador para montar a build na calculadora e enviar o link do botão "Share" com a build preenchida.',
};

const STALE_GAME_DATA_WARNING: ToolWarning = {
  code: WarningCode.StaleGameData,
  message: 'Os dados do jogo vieram de um cache vencido porque o TibiaTools não respondeu; nomes podem estar desatualizados.',
};

function findName(params: { readonly items: readonly NamedReference[]; readonly id: number }): string | null {
  return params.items.find((item) => item.id === params.id)?.name ?? null;
}

function toReference(params: { readonly items: readonly NamedReference[]; readonly id: number | undefined }): NamedReference | null {
  if (params.id === undefined) {
    return null;
  }
  return { id: params.id, name: findName({ items: params.items, id: params.id }) };
}

function describeRotation(params: { readonly request: DamageRequest; readonly catalog: MetaCatalog }): ReadableRotationRow[] {
  return (params.request.rotation ?? []).map((entry) => {
    const spell = params.catalog.spells.find((candidate) => candidate.id === entry.id);
    return {
      spellId: entry.id,
      spellName: spell?.name ?? null,
      targetsLabel: spell?.targetsLabel ?? null,
      creaturesHit: entry.targets ?? API_DEFAULT_VALUE,
      ratio: entry.ratio ?? API_DEFAULT_VALUE,
    };
  });
}

function describeCreatureMix(params: { readonly request: DamageRequest; readonly catalog: MetaCatalog }): ReadableCreature[] {
  return (params.request.targets ?? []).map((target) => {
    const { charmId, charmTier } = target;
    return {
      creatureId: target.id,
      creatureName: findName({ items: params.catalog.creatures, id: target.id }),
      ratio: target.ratio ?? API_DEFAULT_VALUE,
      charm:
        charmId !== undefined && charmTier !== undefined
          ? { id: charmId, name: findName({ items: params.catalog.charms, id: charmId }), tier: charmTier }
          : null,
    };
  });
}

/** Resolves the names of every id of a build against the game data. */
export function describeBuild(params: { readonly request: DamageRequest; readonly catalog: MetaCatalog }): ReadableBuild {
  const { request, catalog } = params;
  const vocation = catalog.vocations.find((candidate) => candidate.id === request.stats.vocation);
  return {
    vocation: vocation?.name ?? request.stats.vocation,
    level: request.stats.level ?? null,
    weapon: toReference({ items: catalog.weapons, id: request.weapon?.id }),
    ammo: toReference({ items: catalog.ammo, id: request.weapon?.ammoId }),
    shield: toReference({ items: catalog.shields, id: request.weapon?.shieldId }),
    stances: (request.stats.stanceIds ?? []).map((id) => ({ id, name: findName({ items: catalog.stances, id }) })),
    perks: (request.perks ?? []).map((perk) => ({
      id: perk.id,
      name: findName({ items: catalog.perks, id: perk.id }),
      value: perk.value,
    })),
    rotation: describeRotation({ request, catalog }),
    creatureMix: describeCreatureMix({ request, catalog }),
  };
}

function describeBuildForSummary(build: ReadableBuild): string {
  const level = build.level === null ? 'nível não informado' : `nível ${build.level}`;
  const spellCount = build.rotation.filter((row) => row.spellId !== AUTO_ATTACK_SPELL_ID).length;
  return `${build.vocation} ${level}, ${build.weapon?.name ?? 'arma não identificada'}, ${spellCount} spell(s) na rotação`;
}

function buildSummary(params: { readonly decoded: DecodedShareLink; readonly data: DecodeShareLinkData }): string {
  if (params.decoded.isDefaultEmptyState) {
    return 'O link é a calculadora vazia do TibiaTools (estado padrão): peça o link com a build preenchida.';
  }
  const name = params.decoded.buildName ? ` "${params.decoded.buildName}"` : '';
  const buildA = `Build A: ${describeBuildForSummary(params.data.buildA.readable)}.`;
  const buildB = params.decoded.showSecondBuild ? ` Build B: ${describeBuildForSummary(params.data.buildB.readable)}.` : '';
  return `Link${name} decodificado. ${buildA}${buildB}`;
}

function buildErrorResult(error: unknown): CallToolResult {
  if (error instanceof ShareLinkError) {
    return buildToolError({ message: error.message });
  }
  return buildToolErrorFromException(error);
}

async function handleDecodeShareLink(params: { readonly url: string; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  try {
    const decoded = decodeShareLink(params.url);
    const catalog = await params.deps.meta.getCatalog();
    const data: DecodeShareLinkData = {
      version: decoded.version,
      sourceVersion: decoded.sourceVersion,
      isDefaultEmptyState: decoded.isDefaultEmptyState,
      showSecondBuild: decoded.showSecondBuild,
      buildName: decoded.buildName,
      buildA: { request: decoded.buildA, readable: describeBuild({ request: decoded.buildA, catalog }) },
      buildB: { request: decoded.buildB, readable: describeBuild({ request: decoded.buildB, catalog }) },
    };
    const warnings = [
      ...(decoded.isDefaultEmptyState ? [EMPTY_SHARE_LINK_WARNING] : []),
      ...(catalog.isStale ? [STALE_GAME_DATA_WARNING] : []),
    ];

    return buildToolResult({
      summary: buildSummary({ decoded, data }),
      payload: {
        data,
        warnings,
        provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog }),
      },
    });
  } catch (error) {
    return buildErrorResult(error);
  }
}

/** Registers `tibia_decode_share_link`: reads a TibiaTools calculator link into API requests and names. */
export function registerDecodeShareLinkTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    DECODE_SHARE_LINK_TOOL_NAME,
    {
      title: 'Ler link da calculadora do TibiaTools',
      description: DESCRIPTION,
      inputSchema: {
        url: z
          .string()
          .min(1)
          .describe('Link completo da calculadora do TibiaTools (…/tools/calculator?s=…) ou só o valor do parâmetro "s".'),
      },
    },
    async ({ url }) => handleDecodeShareLink({ url, deps }),
  );
}
