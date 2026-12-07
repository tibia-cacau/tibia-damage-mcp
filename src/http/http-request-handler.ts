import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import type { IpRateLimiter } from './ip-rate-limiter.js';

/** Path of the MCP endpoint (Streamable HTTP, stateless, JSON responses only). */
export const MCP_PATH = '/mcp';
/** Liveness probe for PM2 / the reverse proxy. */
export const HEALTH_PATH = '/healthz';
/** Largest accepted POST body: PLANO §11.4 allows pasted logs/tables of about 2 MB, plus JSON overhead. */
export const MAX_REQUEST_BODY_BYTES = 3 * 1024 * 1024;

/** HTTP status codes used by the entry point. */
export enum HttpStatus {
  Ok = 200,
  NotFound = 404,
  MethodNotAllowed = 405,
  PayloadTooLarge = 413,
  TooManyRequests = 429,
  InternalServerError = 500,
}

/** JSON-RPC error codes used outside the MCP SDK (`-32000` is the SDK's generic transport error). */
export enum JsonRpcErrorCode {
  TransportError = -32000,
  InternalError = -32603,
}

const UNKNOWN_CLIENT_KEY = 'unknown';
const FORWARDED_FOR_HEADER = 'x-forwarded-for';
const URL_PARSE_BASE = 'http://localhost';
const JSON_CONTENT_TYPE = 'application/json';
const ROOT_PATH = '/';

/**
 * Maps the request path to a route, whatever way the reverse proxy mounts the app:
 * - full path kept: `/mcp`, `/mcp/healthz`;
 * - mount prefix stripped (KingHost panel apps mounted on /mcp): `/` and `/healthz`;
 * - a trailing slash is ignored.
 */
export function normalizeRoutePath(pathname: string): string {
  const withoutTrailingSlash = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (withoutTrailingSlash === ROOT_PATH) return MCP_PATH;
  if (withoutTrailingSlash === `${MCP_PATH}${HEALTH_PATH}`) return HEALTH_PATH;
  return withoutTrailingSlash;
}

/** What the HTTP request listener needs; everything is injected so tests can use fakes. */
export interface HttpRequestHandlerOptions {
  readonly dependencies: ToolDependencies;
  readonly rateLimiter: IpRateLimiter;
  /** Builds a fresh MCP server per request (stateless mode). */
  readonly createMcpServer: (dependencies: ToolDependencies) => McpServer;
  /** When true, the client IP comes from the last `X-Forwarded-For` entry (the one our proxy appended). */
  readonly isProxyTrusted: boolean;
  readonly maxBodyBytes?: number;
  /** Diagnostics sink; never receives request bodies. */
  readonly logError?: (message: string) => void;
}

/** Shape of `GET /healthz`. */
export interface HealthResponse {
  readonly ok: boolean;
  readonly fingerprint?: string;
}

/**
 * Picks the key used for per-client rate limiting.
 *
 * Only the LAST `X-Forwarded-For` entry is trusted: earlier entries are written by the client and can be forged.
 */
export function resolveClientKey(params: { readonly request: IncomingMessage; readonly isProxyTrusted: boolean }): string {
  const socketAddress = params.request.socket.remoteAddress ?? UNKNOWN_CLIENT_KEY;
  if (!params.isProxyTrusted) {
    return socketAddress;
  }

  const header = params.request.headers[FORWARDED_FOR_HEADER];
  const joined = Array.isArray(header) ? header.join(',') : (header ?? '');
  const entries = joined
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.at(-1) ?? socketAddress;
}

function sendJson(params: {
  readonly response: ServerResponse;
  readonly status: HttpStatus;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}): void {
  params.response.writeHead(params.status, { 'Content-Type': JSON_CONTENT_TYPE, ...params.headers });
  params.response.end(JSON.stringify(params.body));
}

function sendJsonRpcError(params: {
  readonly response: ServerResponse;
  readonly status: HttpStatus;
  readonly code: JsonRpcErrorCode;
  readonly message: string;
  readonly headers?: Readonly<Record<string, string>>;
}): void {
  sendJson({
    response: params.response,
    status: params.status,
    headers: params.headers,
    body: { jsonrpc: '2.0', error: { code: params.code, message: params.message }, id: null },
  });
}

function declaredBodyBytes(request: IncomingMessage): number {
  const parsed = Number(request.headers['content-length']);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Answers `GET /healthz`; reports the meta fingerprint when the game data is available. */
export async function buildHealthResponse(dependencies: ToolDependencies): Promise<HealthResponse> {
  try {
    const catalog = await dependencies.meta.getCatalog();
    return { ok: true, fingerprint: catalog.fingerprint };
  } catch {
    // The process is alive even when TibiaTools is down; tools report that on their own.
    return { ok: true };
  }
}

/**
 * Creates the `node:http` request listener: `POST /mcp` (stateless Streamable HTTP, JSON responses),
 * `GET /healthz`, 405 for other methods on those paths and 404 elsewhere.
 */
export function createHttpRequestHandler(
  options: HttpRequestHandlerOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_REQUEST_BODY_BYTES;
  const logError = options.logError ?? ((message: string): void => void process.stderr.write(`${message}\n`));

  const handleMcp = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const decision = options.rateLimiter.take(resolveClientKey({ request, isProxyTrusted: options.isProxyTrusted }));
    if (!decision.isAllowed) {
      sendJsonRpcError({
        response,
        status: HttpStatus.TooManyRequests,
        code: JsonRpcErrorCode.TransportError,
        message: `Muitas requisições; tente de novo em ${decision.retryAfterSeconds} s.`,
        headers: { 'Retry-After': String(decision.retryAfterSeconds) },
      });
      return;
    }

    if (declaredBodyBytes(request) > maxBodyBytes) {
      sendJsonRpcError({
        response,
        status: HttpStatus.PayloadTooLarge,
        code: JsonRpcErrorCode.TransportError,
        message: `Requisição grande demais (máximo de ${maxBodyBytes} bytes).`,
      });
      return;
    }

    const server = options.createMcpServer(options.dependencies);
    // Chunked bodies have no Content-Length; the transport enforces the same limit while reading.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: maxBodyBytes,
    });
    response.on('close', () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(request, response);
  };

  const route = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = normalizeRoutePath(new URL(request.url ?? '/', URL_PARSE_BASE).pathname);

    if (path === HEALTH_PATH && request.method === 'GET') {
      sendJson({ response, status: HttpStatus.Ok, body: await buildHealthResponse(options.dependencies) });
      return;
    }

    if (path === MCP_PATH && request.method === 'POST') {
      await handleMcp(request, response);
      return;
    }

    if (path === MCP_PATH || path === HEALTH_PATH) {
      sendJsonRpcError({
        response,
        status: HttpStatus.MethodNotAllowed,
        code: JsonRpcErrorCode.TransportError,
        message: 'Método não permitido. Este servidor é stateless: use apenas POST /mcp.',
        headers: { Allow: path === MCP_PATH ? 'POST' : 'GET' },
      });
      return;
    }

    sendJson({ response, status: HttpStatus.NotFound, body: { error: 'Não encontrado.' } });
  };

  return async (request, response) => {
    try {
      await route(request, response);
    } catch (error: unknown) {
      // Only the error message is logged: request bodies may hold pasted logs or character names.
      logError(`tibia-damage-mcp http error: ${error instanceof Error ? error.message : String(error)}`);
      sendFallbackError(response);
    }
  };
}

/** Last-resort answer after a failure; never throws, because nothing above it would catch. */
function sendFallbackError(response: ServerResponse): void {
  try {
    if (response.headersSent) {
      response.end();
      return;
    }
    sendJsonRpcError({
      response,
      status: HttpStatus.InternalServerError,
      code: JsonRpcErrorCode.InternalError,
      message: 'Erro interno do servidor.',
    });
  } catch {
    response.destroy();
  }
}
