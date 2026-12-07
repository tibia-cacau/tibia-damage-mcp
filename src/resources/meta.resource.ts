import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError, type ListResourcesResult, type ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import type { Variables } from '@modelcontextprotocol/sdk/shared/uriTemplate.js';
import { TIBIATOOLS_CREDIT, TIBIAWIKI_CREDIT } from '../constants/app.constants.js';
import { MetaResourceName, type MetaCatalog } from '../models/meta.models.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';

/** Name under which the `tibia://meta/{resource}` template is registered. */
export const META_RESOURCE_TEMPLATE_NAME = 'tibia-meta';
export const META_RESOURCE_URI_TEMPLATE = 'tibia://meta/{resource}';
export const META_RESOURCE_URI_PREFIX = 'tibia://meta/';

const JSON_MIME_TYPE = 'application/json';

/** Short pt-BR description of each `/meta` resource, shown in resource listings. */
const META_RESOURCE_DESCRIPTIONS: Readonly<Record<MetaResourceName, string>> = {
  [MetaResourceName.Vocations]: 'Vocações aceitas pelo motor do TibiaTools.',
  [MetaResourceName.Stances]: 'Stances (só as "selectable" alteram o dano).',
  [MetaResourceName.Weapons]: 'Armas: o motor usa só o ataque da arma (perks de skill/crit da arma não entram sozinhos).',
  [MetaResourceName.Ammo]: 'Munições de paladin; o tipo precisa bater com o ammoType da arma.',
  [MetaResourceName.Shields]: 'Escudos (só com arma de uma mão).',
  [MetaResourceName.Perks]: 'Perks de equipamento e da Wheel; o valueType diz o formato do valor.',
  [MetaResourceName.Spells]: 'Spells, runas e auto-attack, com bundles (bundledSpellIds, isExtra, targetsLabel).',
  [MetaResourceName.Creatures]: 'Criaturas com HP, armadura, mitigação e modificadores por elemento (arquivo grande, ~400 KB).',
  [MetaResourceName.Charms]: 'Charms de dano aceitos no mix de criaturas.',
};

const META_RESOURCE_NAMES: readonly MetaResourceName[] = Object.values(MetaResourceName);

/** JSON document served for one `/meta` resource. */
export interface MetaResourceDocument {
  readonly resource: MetaResourceName;
  readonly description: string;
  readonly count: number;
  readonly metaFingerprint: string;
  readonly fetchedAt: string;
  readonly isStale: boolean;
  /** Attribution required for this data (TibiaTools permission; TibiaWiki CC BY-SA). */
  readonly credits: readonly string[];
  readonly items: readonly unknown[];
}

function isMetaResourceName(value: string): value is MetaResourceName {
  return META_RESOURCE_NAMES.some((name) => name === value);
}

function readVariable(variables: Variables): string {
  const value = variables['resource'];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function selectItems(params: { readonly catalog: MetaCatalog; readonly resource: MetaResourceName }): readonly unknown[] {
  return params.catalog[params.resource];
}

/** Builds the JSON document for one resource from the cached catalog. */
export function buildMetaResourceDocument(params: {
  readonly catalog: MetaCatalog;
  readonly resource: MetaResourceName;
}): MetaResourceDocument {
  const items = selectItems(params);

  return {
    resource: params.resource,
    description: META_RESOURCE_DESCRIPTIONS[params.resource],
    count: items.length,
    metaFingerprint: params.catalog.fingerprint,
    fetchedAt: params.catalog.fetchedAt,
    isStale: params.catalog.isStale,
    credits: [TIBIATOOLS_CREDIT, TIBIAWIKI_CREDIT],
    items,
  };
}

/** Lists the 9 concrete `tibia://meta/*` resources (no engine call needed). */
export function listMetaResources(): ListResourcesResult {
  return {
    resources: META_RESOURCE_NAMES.map((resource) => ({
      uri: `${META_RESOURCE_URI_PREFIX}${resource}`,
      name: `meta-${resource}`,
      title: `Dados do jogo: ${resource}`,
      description: META_RESOURCE_DESCRIPTIONS[resource],
      mimeType: JSON_MIME_TYPE,
    })),
  };
}

/** Suggests resource names for the `{resource}` variable (autocomplete). */
export function completeMetaResourceName(value: string): string[] {
  const prefix = value.toLowerCase();
  return META_RESOURCE_NAMES.filter((name) => name.startsWith(prefix));
}

/** Registers the `tibia://meta/{resource}` template, backed by the cached meta catalog. */
export function registerMetaResource(server: McpServer, deps: ToolDependencies): void {
  const template = new ResourceTemplate(META_RESOURCE_URI_TEMPLATE, {
    list: listMetaResources,
    complete: { resource: completeMetaResourceName },
  });

  server.registerResource(
    META_RESOURCE_TEMPLATE_NAME,
    template,
    {
      title: 'Dados do jogo (TibiaTools /meta)',
      description:
        'Dados do jogo usados pelo motor do TibiaTools, em JSON: vocations, stances, weapons, ammo, shields, perks, spells, creatures, charms. ' +
        'Para buscar por nome, prefira a tool tibia_search_game_data (bem menor).',
      mimeType: JSON_MIME_TYPE,
    },
    async (uri: URL, variables: Variables): Promise<ReadResourceResult> => {
      const resource = readVariable(variables);
      if (!isMetaResourceName(resource)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Recurso de dados desconhecido: "${resource}". Use um destes: ${META_RESOURCE_NAMES.join(', ')}.`,
        );
      }

      const catalog = await deps.meta.getCatalog();
      const document = buildMetaResourceDocument({ catalog, resource });

      return { contents: [{ uri: uri.href, mimeType: JSON_MIME_TYPE, text: JSON.stringify(document) }] };
    },
  );
}
