import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { DamageEngineError, DamageEngineErrorKind } from '../engine/damage-engine.js';
import {
  CLASSIFICADOR_CREDIT,
  PACKAGE_LICENCE,
  TIBIAPAL_TARGETS_CREDIT,
  TIBIATOOLS_CREDIT,
  TIBIAWIKI_CREDIT,
} from '../constants/app.constants.js';
import type { MetaCatalog } from '../models/meta.models.js';
import type { Provenance, ToolPayload, ToolWarning } from '../models/tool-result.models.js';

/**
 * Builds the provenance block attached to every tool output.
 *
 * - Always credits TibiaTools/Kikaro (condition of the author's permission).
 * - Credits the Classificador only when a measured value (or a value from Porfz's study) was used.
 * - Credits TibiaPal when a value of the default creatures-hit table was used.
 */
export function buildProvenance(params: {
  readonly engineUrl: string;
  readonly catalog: MetaCatalog | null;
  readonly isClassificadorUsed?: boolean;
  readonly isTibiaPalDefaultUsed?: boolean;
}): Provenance {
  const credits = [TIBIATOOLS_CREDIT, TIBIAWIKI_CREDIT];
  if (params.isClassificadorUsed) {
    credits.push(CLASSIFICADOR_CREDIT);
  }

  if (params.isTibiaPalDefaultUsed) {
    credits.push(TIBIAPAL_TARGETS_CREDIT);
  }

  return {
    engine: 'TibiaTools damage engine',
    engineUrl: params.engineUrl,
    licence: PACKAGE_LICENCE,
    metaFingerprint: params.catalog?.fingerprint ?? null,
    fetchedAt: params.catalog?.fetchedAt ?? null,
    isFromCache: params.catalog?.isFromCache ?? false,
    credits,
  };
}

/**
 * Wraps a payload as an MCP tool result: `structuredContent` for clients that read it,
 * plus a short pt-BR summary and the JSON in `content` for clients that only read text.
 */
export function buildToolResult<TData>(params: {
  readonly summary: string;
  readonly payload: ToolPayload<TData>;
}): CallToolResult {
  const structuredContent: Record<string, unknown> = {
    data: params.payload.data,
    warnings: params.payload.warnings,
    provenance: params.payload.provenance,
  };

  return {
    content: [
      { type: 'text', text: params.summary },
      { type: 'text', text: JSON.stringify(params.payload) },
    ],
    structuredContent,
  };
}

/** Builds an `isError` tool result with a pt-BR message the assistant can relay. */
export function buildToolError(params: {
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly warnings?: readonly ToolWarning[];
}): CallToolResult {
  const body = {
    error: params.message,
    details: params.details ?? {},
    warnings: params.warnings ?? [],
    credits: [TIBIATOOLS_CREDIT],
  };

  return {
    isError: true,
    content: [{ type: 'text', text: `${params.message}\n${JSON.stringify(body)}` }],
  };
}

const ENGINE_ERROR_MESSAGES: Readonly<Record<DamageEngineErrorKind, string>> = {
  [DamageEngineErrorKind.Validation]: 'A build tem campos inválidos para o motor do TibiaTools.',
  [DamageEngineErrorKind.RateLimited]: 'O motor do TibiaTools está limitando requisições; tente de novo em alguns segundos.',
  [DamageEngineErrorKind.Unavailable]: 'O motor do TibiaTools está indisponível no momento.',
  [DamageEngineErrorKind.Timeout]: 'O motor do TibiaTools demorou demais para responder.',
  [DamageEngineErrorKind.InvalidResponse]: 'O motor do TibiaTools respondeu num formato inesperado.',
};

/** Maps any error thrown while running a tool to an `isError` result (never throws). */
export function buildToolErrorFromException(error: unknown): CallToolResult {
  if (error instanceof DamageEngineError) {
    return buildToolError({
      message: ENGINE_ERROR_MESSAGES[error.kind],
      details: { kind: error.kind, status: error.status, issues: error.issues },
    });
  }

  const message = error instanceof Error ? error.message : String(error);
  return buildToolError({ message: `Erro inesperado: ${message}` });
}
