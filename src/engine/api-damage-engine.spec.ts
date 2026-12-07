import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import type { AppConfig } from '../config.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import {
  ApiDamageEngine,
  CIRCUIT_FAILURE_THRESHOLD,
  CIRCUIT_OPEN_DURATION_MS,
  DEFAULT_RATE_LIMIT_RETRY_MS,
  SERVER_RETRY_DELAYS_MS,
} from './api-damage-engine.js';
import { DamageEngineError, DamageEngineErrorKind } from './damage-engine.js';

const API_URL = 'https://engine.test/api/v1';
const TTL_MS = 60_000;

const BASE_CONFIG: AppConfig = {
  tibiatoolsApiUrl: API_URL,
  userAgent: 'tibia-damage-mcp/test',
  requestTimeoutMs: 10_000,
  rateLimitPerSecond: 1,
  rateLimitBurst: 100,
  metaTtlMs: TTL_MS,
  resultCacheSize: 10,
  cacheDirectory: null,
};

const GOLDEN = loadGoldenCalls();
const FIRST_CALL = GOLDEN[0]!;
const SECOND_CALL = GOLDEN[1]!;

function jsonResponse(body: unknown, init: { readonly status?: number; readonly headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

function statusResponse(status: number): Response {
  return jsonResponse({ error: { status, message: `HTTP ${status}` } }, { status });
}

function createEngine(params: { readonly config?: Partial<AppConfig> } = {}) {
  let time = Date.parse('2026-12-05T12:00:00.000Z');
  const now = (): number => time;
  const advance = (milliseconds: number): void => {
    time += milliseconds;
  };
  const sleep = vi.fn(async (milliseconds: number): Promise<void> => {
    advance(milliseconds);
  });
  const fetchImpl = vi.fn<typeof fetch>();
  const engine = new ApiDamageEngine({ config: { ...BASE_CONFIG, ...params.config }, fetchImpl, now, sleep });
  return { engine, fetchImpl, sleep, advance };
}

async function captureError(promise: Promise<unknown>): Promise<DamageEngineError> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof DamageEngineError)) {
    throw new Error(`Expected a DamageEngineError, got ${String(error)}`);
  }
  return error;
}

function reorderKeys(request: DamageRequest): DamageRequest {
  const { stats, ...rest } = request;
  const reversedStats = Object.fromEntries(Object.entries(stats).reverse());
  return { ...rest, stats: { vocation: stats.vocation, ...reversedStats } };
}

describe('ApiDamageEngine', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('successful calls', () => {
    it('posts the request as JSON to /damage and returns the validated response', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));

      const result = await engine.calculate(FIRST_CALL.request);

      expect(result).toEqual(FIRST_CALL.response);
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe(`${API_URL}/damage`);
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({ 'content-type': 'application/json', 'user-agent': 'tibia-damage-mcp/test' });
      expect(JSON.parse(String(init?.body))).toEqual(FIRST_CALL.request);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('uses the global fetch and timers when none are injected', async () => {
      vi.useFakeTimers();
      const globalFetch = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(statusResponse(503))
        .mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));
      vi.stubGlobal('fetch', globalFetch);
      const engine = new ApiDamageEngine({ config: BASE_CONFIG });

      const pending = engine.calculate(FIRST_CALL.request);
      await vi.advanceTimersByTimeAsync(SERVER_RETRY_DELAYS_MS[0]!);

      await expect(pending).resolves.toEqual(FIRST_CALL.response);
      expect(globalFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('result cache', () => {
    it('serves an identical request from the cache regardless of key order', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));
      await engine.calculate(FIRST_CALL.request);

      const result = await engine.calculate(reorderKeys(FIRST_CALL.request));

      expect(result).toEqual(FIRST_CALL.response);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('calls the engine again once the entry expires', async () => {
      const { engine, fetchImpl, advance } = createEngine();
      fetchImpl.mockImplementation(async () => jsonResponse(FIRST_CALL.response));
      await engine.calculate(FIRST_CALL.request);

      advance(TTL_MS);
      await engine.calculate(FIRST_CALL.request);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('does not cache failures', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(statusResponse(404)).mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));
      await captureError(engine.calculate(FIRST_CALL.request));

      const result = await engine.calculate(FIRST_CALL.request);

      expect(result).toEqual(FIRST_CALL.response);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });

  describe('coalescing', () => {
    it('shares one call between identical concurrent requests', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockImplementation(async () => jsonResponse(FIRST_CALL.response));

      const results = await Promise.all([engine.calculate(FIRST_CALL.request), engine.calculate(reorderKeys(FIRST_CALL.request))]);

      expect(results[0]).toBe(results[1]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('sends different concurrent requests separately', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(FIRST_CALL.response))
        .mockResolvedValueOnce(jsonResponse(SECOND_CALL.response));

      const results = await Promise.all([engine.calculate(FIRST_CALL.request), engine.calculate(SECOND_CALL.request)]);

      expect(results).toEqual([FIRST_CALL.response, SECOND_CALL.response]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });

  describe('invalid responses', () => {
    it('rejects a 200 body that does not match the schema', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(jsonResponse({ spells: [] }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.InvalidResponse);
      expect(error.status).toBe(200);
      expect(error.message).toContain('expected schema');
    });

    it('rejects a 200 body that is not JSON', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 200 }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.InvalidResponse);
      expect(error.message).toContain('body is not JSON');
    });

    it.each([301, 403, 404, 409])('maps HTTP %i to an invalid response without retrying', async (status) => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(new Response(null, { status }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.InvalidResponse);
      expect(error.status).toBe(status);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  describe('validation errors (HTTP 400)', () => {
    it('maps the API issues', async () => {
      const { engine, fetchImpl } = createEngine();
      const issues = [
        { field: 'stats.vocation', message: 'Required. One of: knight, paladin.' },
        { field: 'rotation[0].id', message: 'Unknown spell id 999.' },
      ];
      fetchImpl.mockResolvedValueOnce(jsonResponse({ error: { status: 400, message: 'Invalid build.', issues } }, { status: 400 }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Validation);
      expect(error.status).toBe(400);
      expect(error.issues).toEqual(issues);
    });

    it('turns a message without issues into a root issue', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(
        jsonResponse({ error: { status: 400, message: 'Request body is empty. Send a JSON object.' } }, { status: 400 }),
      );

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.issues).toEqual([{ field: '(root)', message: 'Request body is empty. Send a JSON object.' }]);
    });

    it('turns an empty issue list into a root issue', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(jsonResponse({ error: { message: 'Bad.', issues: [] } }, { status: 400 }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.issues).toEqual([{ field: '(root)', message: 'Bad.' }]);
    });

    it.each([
      ['a non-JSON body', 'Bad Request'],
      ['an unknown JSON shape', JSON.stringify({ message: 'Bad' })],
    ])('returns no issues for %s', async (_label, body) => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(new Response(body, { status: 400 }));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Validation);
      expect(error.issues).toEqual([]);
    });
  });

  describe('rate limiting by the API (HTTP 429)', () => {
    function tooManyRequests(retryAfter?: string): Response {
      const headers = retryAfter === undefined ? undefined : { 'retry-after': retryAfter };
      return jsonResponse({ error: { status: 429, message: 'Too many requests.' } }, { status: 429, ...(headers ? { headers } : {}) });
    }

    it.each([
      ['seconds', '2', 2_000],
      ['zero seconds', '0', 0],
      ['an HTTP date', 'Sat, 05 Dec 2026 12:00:03 GMT', 3_000],
      ['a past HTTP date', 'Sat, 05 Dec 2026 11:00:00 GMT', 0],
      ['a missing header', undefined, DEFAULT_RATE_LIMIT_RETRY_MS],
      ['a blank header', ' ', DEFAULT_RATE_LIMIT_RETRY_MS],
      ['a garbage header', 'soon', DEFAULT_RATE_LIMIT_RETRY_MS],
    ])('retries once after %s', async (_label, retryAfter, expectedWaitMs) => {
      const { engine, fetchImpl, sleep } = createEngine();
      fetchImpl.mockResolvedValueOnce(tooManyRequests(retryAfter)).mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));

      const result = await engine.calculate(FIRST_CALL.request);

      expect(result).toEqual(FIRST_CALL.response);
      expect(sleep).toHaveBeenCalledWith(expectedWaitMs);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('fails with RateLimited when the retry is also limited', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockImplementation(async () => tooManyRequests('1'));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.RateLimited);
      expect(error.status).toBe(429);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('fails at once when Retry-After asks for too long a wait', async () => {
      const { engine, fetchImpl, sleep } = createEngine();
      fetchImpl.mockResolvedValueOnce(tooManyRequests('60'));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.RateLimited);
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  describe('local rate limit', () => {
    it('fails with RateLimited when no token frees up within 5 seconds', async () => {
      const { engine, fetchImpl } = createEngine({ config: { rateLimitBurst: 1, rateLimitPerSecond: 0.1 } });
      fetchImpl.mockImplementation(async () => jsonResponse(FIRST_CALL.response));
      await engine.calculate(FIRST_CALL.request);

      const error = await captureError(engine.calculate(SECOND_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.RateLimited);
      expect(error.status).toBeNull();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('waits for a token when one frees up in time', async () => {
      const { engine, fetchImpl, sleep } = createEngine({ config: { rateLimitBurst: 1, rateLimitPerSecond: 1 } });
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(FIRST_CALL.response))
        .mockResolvedValueOnce(jsonResponse(SECOND_CALL.response));
      await engine.calculate(FIRST_CALL.request);

      const result = await engine.calculate(SECOND_CALL.request);

      expect(result).toEqual(SECOND_CALL.response);
      expect(sleep).toHaveBeenCalledWith(1_000);
    });
  });

  describe('server and network failures', () => {
    it('retries a 5xx twice with backoff, then fails with Unavailable', async () => {
      const { engine, fetchImpl, sleep } = createEngine();
      fetchImpl.mockImplementation(async () => statusResponse(503));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
      expect(error.status).toBe(503);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([...SERVER_RETRY_DELAYS_MS]);
    });

    it('recovers when a retry succeeds', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockResolvedValueOnce(statusResponse(500)).mockResolvedValueOnce(jsonResponse(FIRST_CALL.response));

      const result = await engine.calculate(FIRST_CALL.request);

      expect(result).toEqual(FIRST_CALL.response);
    });

    it('retries network errors and reports them as Unavailable without status', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockRejectedValue(new TypeError('fetch failed'));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
      expect(error.status).toBeNull();
      expect(error.message).toContain('fetch failed');
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('describes non-Error rejections', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockRejectedValue('socket hang up');

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.message).toContain('socket hang up');
    });

    it('fails with Timeout without retrying', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Timeout);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  describe('circuit breaker', () => {
    async function failTimes(params: { readonly engine: ApiDamageEngine; readonly times: number }): Promise<void> {
      for (let index = 0; index < params.times; index += 1) {
        await captureError(params.engine.calculate(FIRST_CALL.request));
      }
    }

    it('fails fast with Unavailable after consecutive outages', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
      await failTimes({ engine, times: CIRCUIT_FAILURE_THRESHOLD });

      const error = await captureError(engine.calculate(SECOND_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
      expect(error.message).toContain('Circuit breaker open');
      expect(fetchImpl).toHaveBeenCalledTimes(CIRCUIT_FAILURE_THRESHOLD);
    });

    it('lets a trial call through after the cool-down and closes on success', async () => {
      const { engine, fetchImpl, advance } = createEngine();
      fetchImpl.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
      await failTimes({ engine, times: CIRCUIT_FAILURE_THRESHOLD });
      fetchImpl.mockReset();
      fetchImpl.mockImplementation(async () => jsonResponse(FIRST_CALL.response));

      advance(CIRCUIT_OPEN_DURATION_MS);
      const result = await engine.calculate(FIRST_CALL.request);
      const next = await engine.calculate(SECOND_CALL.request);

      expect(result).toEqual(FIRST_CALL.response);
      expect(next).toEqual(FIRST_CALL.response);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('does not count validation errors as outages', async () => {
      const { engine, fetchImpl } = createEngine();
      fetchImpl.mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
      await failTimes({ engine, times: CIRCUIT_FAILURE_THRESHOLD - 1 });
      fetchImpl.mockResolvedValueOnce(jsonResponse({ error: { message: 'Bad.' } }, { status: 400 }));
      await failTimes({ engine, times: 1 });
      await failTimes({ engine, times: 1 });

      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(error.kind).toBe(DamageEngineErrorKind.Timeout);
    });

    it('counts unexpected errors as outages and rethrows them', async () => {
      const failure = new Error('sleep broke');
      const fetchImpl = vi.fn<typeof fetch>(async () => statusResponse(503));
      const sleep = vi.fn(async (_milliseconds: number): Promise<void> => {
        throw failure;
      });
      const engine = new ApiDamageEngine({ config: BASE_CONFIG, fetchImpl, now: () => 0, sleep });

      const rejections: unknown[] = [];
      for (let index = 0; index < CIRCUIT_FAILURE_THRESHOLD; index += 1) {
        rejections.push(await engine.calculate(FIRST_CALL.request).catch((reason: unknown) => reason));
      }
      const error = await captureError(engine.calculate(FIRST_CALL.request));

      expect(rejections.every((reason) => reason === failure)).toBe(true);
      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
    });
  });
});
