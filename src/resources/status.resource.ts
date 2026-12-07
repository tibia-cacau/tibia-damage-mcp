import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CLASSIFICADOR_CREDIT,
  PACKAGE_LICENCE,
  PACKAGE_NAME,
  PACKAGE_SOURCE_URL,
  PACKAGE_VERSION,
  TIBIATOOLS_CREDIT,
  TIBIAWIKI_CREDIT,
} from '../constants/app.constants.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';

export const STATUS_RESOURCE_NAME = 'tibia-status';
export const STATUS_RESOURCE_URI = 'tibia://status';

const JSON_MIME_TYPE = 'application/json';
const ONE_MINUTE_IN_MS = 60_000;

/** Health snapshot of the server and its game data, served at `tibia://status`. */
export interface ServerStatus {
  readonly server: string;
  readonly version: string;
  readonly licence: string;
  readonly sourceUrl: string;
  readonly engineUrl: string;
  readonly checkedAt: string;
  /** False when the game data could not be loaded (engine down and no cache). */
  readonly isMetaAvailable: boolean;
  readonly metaFingerprint: string | null;
  readonly fetchedAt: string | null;
  /** Whole minutes since the game data was fetched; `null` when unknown. */
  readonly metaAgeMinutes: number | null;
  readonly isFromCache: boolean;
  /** True when the cache expired but the engine was unreachable (stale-while-error). */
  readonly isStale: boolean;
  /** pt-BR explanation of the problem, when there is one. */
  readonly message: string | null;
  readonly credits: readonly string[];
}

function computeAgeMinutes(params: { readonly fetchedAt: string; readonly now: Date }): number | null {
  const fetchedAtMs = Date.parse(params.fetchedAt);
  if (Number.isNaN(fetchedAtMs)) {
    return null;
  }

  return Math.max(0, Math.floor((params.now.getTime() - fetchedAtMs) / ONE_MINUTE_IN_MS));
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads the catalog and summarizes its health. Never throws: failures become a status. */
export async function buildServerStatus(deps: ToolDependencies, now: Date = new Date()): Promise<ServerStatus> {
  const base = {
    server: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    licence: PACKAGE_LICENCE,
    sourceUrl: PACKAGE_SOURCE_URL,
    engineUrl: deps.config.tibiatoolsApiUrl,
    checkedAt: now.toISOString(),
    credits: [TIBIATOOLS_CREDIT, TIBIAWIKI_CREDIT, CLASSIFICADOR_CREDIT],
  };

  try {
    const catalog = await deps.meta.getCatalog();
    const message = catalog.isStale
      ? 'Os dados do jogo estão vencidos: o motor do TibiaTools não respondeu e o cache antigo está sendo usado.'
      : null;

    return {
      ...base,
      isMetaAvailable: true,
      metaFingerprint: catalog.fingerprint,
      fetchedAt: catalog.fetchedAt,
      metaAgeMinutes: computeAgeMinutes({ fetchedAt: catalog.fetchedAt, now }),
      isFromCache: catalog.isFromCache,
      isStale: catalog.isStale,
      message,
    };
  } catch (error: unknown) {
    return {
      ...base,
      isMetaAvailable: false,
      metaFingerprint: null,
      fetchedAt: null,
      metaAgeMinutes: null,
      isFromCache: false,
      isStale: false,
      message: `Não foi possível carregar os dados do jogo do motor do TibiaTools: ${describeError(error)}`,
    };
  }
}

/** Registers `tibia://status`: engine URL, game-data fingerprint, age and staleness. */
export function registerStatusResource(server: McpServer, deps: ToolDependencies): void {
  server.registerResource(
    STATUS_RESOURCE_NAME,
    STATUS_RESOURCE_URI,
    {
      title: 'Status do servidor',
      description:
        'Saúde do servidor: URL do motor do TibiaTools, fingerprint e idade dos dados do jogo, se vieram do cache e se estão vencidos. Nunca falha.',
      mimeType: JSON_MIME_TYPE,
    },
    async (uri: URL): Promise<ReadResourceResult> => {
      const status = await buildServerStatus(deps);
      return { contents: [{ uri: uri.href, mimeType: JSON_MIME_TYPE, text: JSON.stringify(status) }] };
    },
  );
}
