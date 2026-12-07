import { createServer as createHttpServer } from 'node:http';
import { ApiMetaRepository } from './cache/meta-repository.js';
import { loadConfig } from './config.js';
import { ONE_SECOND_IN_MS } from './constants/app.constants.js';
import { ApiDamageEngine } from './engine/api-damage-engine.js';
import { createHttpRequestHandler, HEALTH_PATH, MCP_PATH } from './http/http-request-handler.js';
import { IpRateLimiter } from './http/ip-rate-limiter.js';
import { isProxyTrusted, resolveListenOptions } from './http/listen-options.js';
import { resolveStopFilePath, watchStopFile } from './http/stop-file.js';
import { createServer } from './server.js';

/** PLANO §11.4: 30 requests per minute per client IP. */
const REQUESTS_PER_WINDOW = 30;
const RATE_LIMIT_WINDOW_MS = 60 * ONE_SECOND_IN_MS;
const MAX_TRACKED_CLIENTS = 10_000;
/** Slow clients cannot hold a socket open forever. */
const HEADERS_TIMEOUT_MS = 10 * ONE_SECOND_IN_MS;
const REQUEST_TIMEOUT_MS = 60 * ONE_SECOND_IN_MS;
const FORCED_EXIT_DELAY_MS = 10 * ONE_SECOND_IN_MS;

/** Entry point for public use (fansite): stateless Streamable HTTP behind a reverse proxy. */
function main(): void {
  const config = loadConfig();
  const dependencies = {
    engine: new ApiDamageEngine({ config }),
    meta: new ApiMetaRepository({ config }),
    config,
  };
  const rateLimiter = new IpRateLimiter({
    limit: REQUESTS_PER_WINDOW,
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxTrackedClients: MAX_TRACKED_CLIENTS,
    now: () => Date.now(),
  });
  const handler = createHttpRequestHandler({
    dependencies,
    rateLimiter,
    createMcpServer: createServer,
    isProxyTrusted: isProxyTrusted(process.env),
  });

  const httpServer = createHttpServer((request, response) => void handler(request, response));
  httpServer.headersTimeout = HEADERS_TIMEOUT_MS;
  httpServer.requestTimeout = REQUEST_TIMEOUT_MS;

  const { port, host } = resolveListenOptions(process.env);
  httpServer.listen(port, host, () => {
    process.stderr.write(
      `tibia-damage-mcp http ready on http://${host}:${port}${MCP_PATH} (health: ${HEALTH_PATH}, engine: ${config.tibiatoolsApiUrl})\n`,
    );
  });

  const shutdown = (): void => {
    httpServer.close(() => process.exit(0));
    // Open keep-alive sockets must not hold the exit forever.
    setTimeout(() => process.exit(0), FORCED_EXIT_DELAY_MS).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  const stopFilePath = resolveStopFilePath(process.env);
  if (stopFilePath) {
    watchStopFile({
      path: stopFilePath,
      onStop: () => {
        process.stderr.write(`tibia-damage-mcp: stop file ${stopFilePath} found, shutting down\n`);
        shutdown();
      },
    });
  }
}

main();
