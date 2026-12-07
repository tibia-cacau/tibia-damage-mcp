import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createNodeServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeDamageEngine } from '../../test/helpers/fake-damage-engine.js';
import { FixtureMetaRepository } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import { createServer } from '../server.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import {
  buildHealthResponse,
  createHttpRequestHandler,
  type HttpRequestHandlerOptions,
  HttpStatus,
  normalizeRoutePath,
  resolveClientKey,
} from './http-request-handler.js';
import { IpRateLimiter } from './ip-rate-limiter.js';

const MCP_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
const LIST_TOOLS_BODY = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

function createDependencies(): ToolDependencies {
  return {
    engine: new FakeDamageEngine(),
    meta: new FixtureMetaRepository(),
    config: loadConfig({ TIBIA_MCP_DISABLE_DISK_CACHE: '1' }),
  };
}

function createLimiter(limit = 30): IpRateLimiter {
  return new IpRateLimiter({ limit, windowMs: 60_000, maxTrackedClients: 100, now: () => 0 });
}

let runningServer: Server | null = null;

async function startServer(overrides: Partial<HttpRequestHandlerOptions> = {}): Promise<string> {
  const handler = createHttpRequestHandler({
    dependencies: createDependencies(),
    rateLimiter: createLimiter(),
    createMcpServer: createServer,
    isProxyTrusted: false,
    logError: () => undefined,
    ...overrides,
  });
  const server = createNodeServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  runningServer = server;
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  const server = runningServer;
  runningServer = null;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('http-request-handler', () => {
  describe('POST /mcp', () => {
    it('serves a full MCP session with the SDK client (stateless, JSON responses)', async () => {
      const baseUrl = await startServer();
      const client = new Client({ name: 'http-test', version: '0.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

      const { tools } = await client.listTools();
      const result = await client.callTool({ name: 'tibia_search_game_data', arguments: { resource: 'vocations', query: 'knight' } });

      await client.close();
      expect(tools).toHaveLength(11);
      expect(result.isError).toBeFalsy();
    });

    it('answers a raw tools/list with a JSON body and no session id', async () => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      expect(response.status).toBe(HttpStatus.Ok);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.headers.get('mcp-session-id')).toBeNull();
    });

    it('refuses with 429 and Retry-After over the per-client limit', async () => {
      const baseUrl = await startServer({ rateLimiter: createLimiter(1) });
      await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });
      const body = (await response.json()) as { error: { code: number } };

      expect(response.status).toBe(HttpStatus.TooManyRequests);
      expect(response.headers.get('retry-after')).toBe('60');
      expect(body.error.code).toBe(-32000);
    });

    it('refuses a declared body over the limit with 413 before building a server', async () => {
      const createMcpServer = vi.fn(createServer);
      const baseUrl = await startServer({ maxBodyBytes: 10, createMcpServer });

      const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      expect(response.status).toBe(HttpStatus.PayloadTooLarge);
      expect(createMcpServer).not.toHaveBeenCalled();
    });

    it('lets the transport refuse a chunked body over the limit with 413', async () => {
      const baseUrl = await startServer({ maxBodyBytes: 10 });
      const body = new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(new TextEncoder().encode(LIST_TOOLS_BODY));
          controller.close();
        },
      });

      const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body, duplex: 'half' });

      expect(response.status).toBe(HttpStatus.PayloadTooLarge);
    });

    it('answers 500 without the request body when the server cannot be built', async () => {
      const logError = vi.fn();
      const baseUrl = await startServer({
        logError,
        createMcpServer: () => {
          throw new Error('boom');
        },
      });

      const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      expect(response.status).toBe(HttpStatus.InternalServerError);
      expect(logError).toHaveBeenCalledWith('tibia-damage-mcp http error: boom');
      expect(JSON.stringify(logError.mock.calls)).not.toContain('tools/list');
    });

    it('logs non-Error failures too', async () => {
      const logError = vi.fn();
      const baseUrl = await startServer({
        logError,
        createMcpServer: () => {
          throw 'plain';
        },
      });

      await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      expect(logError).toHaveBeenCalledWith('tibia-damage-mcp http error: plain');
    });
  });

  describe('other routes', () => {
    it.each(['GET', 'DELETE'])('answers %s /mcp with a 405 JSON-RPC error', async (method) => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/mcp`, { method });
      const body = (await response.json()) as { jsonrpc: string; id: null };

      expect(response.status).toBe(HttpStatus.MethodNotAllowed);
      expect(response.headers.get('allow')).toBe('POST');
      expect(body).toMatchObject({ jsonrpc: '2.0', id: null });
    });

    it('answers GET /healthz with the meta fingerprint', async () => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/healthz?probe=1`);

      expect(response.status).toBe(HttpStatus.Ok);
      expect(await response.json()).toEqual({ ok: true, fingerprint: 'fixture-2026-12-05' });
    });

    it('answers POST /healthz with 405', async () => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/healthz`, { method: 'POST' });

      expect(response.status).toBe(HttpStatus.MethodNotAllowed);
      expect(response.headers.get('allow')).toBe('GET');
    });

    it('answers unknown paths with 404', async () => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/nao-existe`);

      expect(response.status).toBe(HttpStatus.NotFound);
    });
  });

  describe('mounted behind a path prefix (KingHost panel app on /mcp)', () => {
    it.each(['/', '/mcp/'])('serves MCP on %s', async (path) => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: MCP_HEADERS, body: LIST_TOOLS_BODY });

      expect(response.status).toBe(HttpStatus.Ok);
    });

    it('serves the health check on /mcp/healthz', async () => {
      const baseUrl = await startServer();

      const response = await fetch(`${baseUrl}/mcp/healthz`);

      expect(response.status).toBe(HttpStatus.Ok);
    });

    it.each([
      ['/', '/mcp'],
      ['/mcp', '/mcp'],
      ['/mcp/', '/mcp'],
      ['/mcp/healthz', '/healthz'],
      ['/healthz/', '/healthz'],
      ['/outra', '/outra'],
    ])('normalizes %s to %s', (path, expected) => {
      expect(normalizeRoutePath(path)).toBe(expected);
    });
  });

  describe('handler without a socket', () => {
    it('ends the response when an error happens after headers were sent', async () => {
      const handler = createHttpRequestHandler({
        dependencies: createDependencies(),
        rateLimiter: createLimiter(),
        createMcpServer: createServer,
        isProxyTrusted: false,
        logError: () => undefined,
      });
      const end = vi.fn();
      const response = fromPartial<ServerResponse>({
        headersSent: true,
        writeHead: () => {
          throw new Error('socket gone');
        },
        end,
      });

      await handler(fromPartial<IncomingMessage>({ url: '/healthz', method: 'GET' }), response);

      expect(end).toHaveBeenCalledOnce();
    });

    it('uses / without a url, logs to stderr by default and destroys a broken response', async () => {
      const stderrWrite = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const handler = createHttpRequestHandler({
        dependencies: createDependencies(),
        rateLimiter: createLimiter(),
        createMcpServer: createServer,
        isProxyTrusted: false,
      });
      const writeHead = vi.fn(() => {
        throw new Error('closed');
      });
      const destroy = vi.fn();
      const response = fromPartial<ServerResponse>({ headersSent: false, writeHead, destroy });

      await handler(fromPartial<IncomingMessage>({ method: 'GET' }), response);

      // No url means "/", which is the MCP path when mounted behind a prefix: GET is refused.
      expect(writeHead).toHaveBeenCalledWith(HttpStatus.MethodNotAllowed, expect.anything());
      expect(stderrWrite).toHaveBeenCalledWith('tibia-damage-mcp http error: closed\n');
      expect(destroy).toHaveBeenCalledOnce();
    });
  });

  describe('resolveClientKey', () => {
    function request(params: { readonly forwardedFor?: string | string[]; readonly remoteAddress?: string }): IncomingMessage {
      return fromPartial<IncomingMessage>({
        headers: params.forwardedFor === undefined ? {} : { 'x-forwarded-for': params.forwardedFor },
        socket: { remoteAddress: params.remoteAddress },
      });
    }

    it('ignores X-Forwarded-For unless the proxy is trusted', () => {
      const key = resolveClientKey({ request: request({ forwardedFor: '9.9.9.9', remoteAddress: '10.0.0.1' }), isProxyTrusted: false });

      expect(key).toBe('10.0.0.1');
    });

    it('takes the last X-Forwarded-For entry when the proxy is trusted', () => {
      const key = resolveClientKey({
        request: request({ forwardedFor: ['1.1.1.1, 2.2.2.2', ' 3.3.3.3 '], remoteAddress: '10.0.0.1' }),
        isProxyTrusted: true,
      });

      expect(key).toBe('3.3.3.3');
    });

    it('falls back to the socket address when the header is missing or blank', () => {
      const missing = resolveClientKey({ request: request({ remoteAddress: '10.0.0.1' }), isProxyTrusted: true });
      const blank = resolveClientKey({ request: request({ forwardedFor: ' , ', remoteAddress: '10.0.0.2' }), isProxyTrusted: true });

      expect([missing, blank]).toEqual(['10.0.0.1', '10.0.0.2']);
    });

    it('uses a shared key when the socket has no address', () => {
      const key = resolveClientKey({ request: request({}), isProxyTrusted: false });

      expect(key).toBe('unknown');
    });
  });

  describe('buildHealthResponse', () => {
    it('still reports ok when the game data is unavailable', async () => {
      const dependencies = { ...createDependencies(), meta: { getCatalog: () => Promise.reject(new Error('down')) } };

      const health = await buildHealthResponse(dependencies);

      expect(health).toEqual({ ok: true });
    });
  });
});
