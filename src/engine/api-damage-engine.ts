import { ResultCache, toCanonicalJson } from '../cache/result-cache.js';
import type { AppConfig } from '../config.js';
import { ONE_SECOND_IN_MS } from '../constants/app.constants.js';
import type { DamageApiIssue, DamageRequest, DamageResponse } from '../models/damage-api.models.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { type DamageEngine, DamageEngineError, DamageEngineErrorKind } from './damage-engine.js';
import { damageApiErrorBodySchema, damageResponseSchema } from './damage-response.schema.js';
import { TokenBucket } from './token-bucket.js';

/** Longest wait for a local rate-limit token before giving up with `RateLimited`. */
export const TOKEN_WAIT_LIMIT_MS = 5 * ONE_SECOND_IN_MS;
/** Waits before each retry of a 5xx or network failure (two retries). */
export const SERVER_RETRY_DELAYS_MS: readonly number[] = [250, 750];
/** Wait before retrying a 429 that has no usable `Retry-After` header. */
export const DEFAULT_RATE_LIMIT_RETRY_MS = 1_100;
/** A 429 asking to wait longer than this fails at once instead of blocking the player. */
export const RATE_LIMIT_RETRY_MAX_WAIT_MS = 5 * ONE_SECOND_IN_MS;
/** Consecutive `Unavailable`/`Timeout` failures that open the circuit breaker. */
export const CIRCUIT_FAILURE_THRESHOLD = 5;
/** How long the open circuit rejects calls before a half-open trial. */
export const CIRCUIT_OPEN_DURATION_MS = 30 * ONE_SECOND_IN_MS;

const HTTP_SUCCESS_MIN = 200;
const HTTP_SUCCESS_MAX_EXCLUSIVE = 300;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR_MIN = 500;
const ROOT_FIELD = '(root)';
const DETAIL_MAX_LENGTH = 200;

/** Dependencies of `ApiDamageEngine`; everything but `config` has a production default. */
export interface ApiDamageEngineOptions {
  readonly config: AppConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

enum AttemptOutcomeType {
  Success = 'success',
  RateLimited = 'rate-limited',
  ServerFailure = 'server-failure',
}

type AttemptOutcome =
  | { readonly type: AttemptOutcomeType.Success; readonly response: DamageResponse }
  | { readonly type: AttemptOutcomeType.RateLimited; readonly retryAfterMs: number }
  | { readonly type: AttemptOutcomeType.ServerFailure; readonly status: number | null; readonly detail: string };

interface RawHttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function isTimeoutError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'TimeoutError';
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseJson(text: string): { readonly isParsed: true; readonly value: unknown } | { readonly isParsed: false } {
  try {
    const value: unknown = JSON.parse(text);
    return { isParsed: true, value };
  } catch {
    return { isParsed: false };
  }
}

/** Maps a 400 body (`{ error: { message, issues? } }`) to issues; the message alone becomes a root issue. */
function parseValidationIssues(text: string): readonly DamageApiIssue[] {
  const json = parseJson(text);
  if (!json.isParsed) {
    return [];
  }
  const body = damageApiErrorBodySchema.safeParse(json.value);
  if (!body.success) {
    return [];
  }

  const issues = body.data.error.issues ?? [];
  return issues.length > 0 ? issues : [{ field: ROOT_FIELD, message: body.data.error.message }];
}

function parseRetryAfterMs(params: { readonly header: string | null; readonly now: number }): number {
  if (params.header === null || params.header.trim() === '') {
    return DEFAULT_RATE_LIMIT_RETRY_MS;
  }
  const seconds = Number(params.header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * ONE_SECOND_IN_MS;
  }
  const date = Date.parse(params.header);
  if (Number.isNaN(date)) {
    return DEFAULT_RATE_LIMIT_RETRY_MS;
  }
  return Math.max(0, date - params.now);
}

/**
 * `DamageEngine` that calls the TibiaTools `POST /damage` endpoint (public API or a self-hosted fork).
 *
 * Protects the engine and the player:
 * - LRU result cache and coalescing of identical in-flight requests;
 * - client-side token bucket (waits up to 5 s for a token);
 * - retries 5xx/network errors twice and a 429 once;
 * - circuit breaker that fails fast after 5 consecutive outages.
 */
export class ApiDamageEngine implements DamageEngine {
  private readonly config: AppConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly tokenBucket: TokenBucket;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly resultCache: ResultCache<DamageResponse>;
  private readonly inFlight = new Map<string, Promise<DamageResponse>>();

  public constructor(options: ApiDamageEngineOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.tokenBucket = new TokenBucket({
      ratePerSecond: this.config.rateLimitPerSecond,
      burst: this.config.rateLimitBurst,
      now: this.now,
      sleep: this.sleep,
    });
    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: CIRCUIT_FAILURE_THRESHOLD,
      openDurationMs: CIRCUIT_OPEN_DURATION_MS,
      now: this.now,
    });
    this.resultCache = new ResultCache({
      maxEntries: this.config.resultCacheSize,
      ttlMs: this.config.metaTtlMs,
      now: this.now,
    });
  }

  /** Calculates damage; throws `DamageEngineError` on any failure. */
  public async calculate(request: DamageRequest): Promise<DamageResponse> {
    const key = toCanonicalJson(request);
    const cached = this.resultCache.get(key);
    if (cached) {
      return cached;
    }
    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }

    const execution = this.execute({ key, body: JSON.stringify(request) }).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, execution);
    return execution;
  }

  private async execute(params: { readonly key: string; readonly body: string }): Promise<DamageResponse> {
    if (!this.circuitBreaker.tryAcquire()) {
      throw new DamageEngineError({
        kind: DamageEngineErrorKind.Unavailable,
        message: 'Circuit breaker open: the damage engine failed repeatedly; skipping the call.',
      });
    }

    try {
      const response = await this.executeWithRetries(params.body);
      this.circuitBreaker.recordSuccess();
      this.resultCache.set(params.key, response);
      return response;
    } catch (error) {
      this.recordFailureOutcome(error);
      throw error;
    }
  }

  private recordFailureOutcome(error: unknown): void {
    const kind = error instanceof DamageEngineError ? error.kind : DamageEngineErrorKind.Unavailable;
    if (kind === DamageEngineErrorKind.Unavailable || kind === DamageEngineErrorKind.Timeout) {
      this.circuitBreaker.recordFailure();
      return;
    }
    if (kind === DamageEngineErrorKind.RateLimited) {
      this.circuitBreaker.recordNeutral();
      return;
    }
    // Validation and invalid responses prove the engine is up and answering.
    this.circuitBreaker.recordSuccess();
  }

  private async executeWithRetries(body: string): Promise<DamageResponse> {
    let serverRetryIndex = 0;
    let hasRetriedRateLimit = false;

    for (;;) {
      await this.acquireToken();
      const outcome = await this.attempt(body);

      if (outcome.type === AttemptOutcomeType.Success) {
        return outcome.response;
      }

      if (outcome.type === AttemptOutcomeType.RateLimited) {
        const isRetryAllowed = !hasRetriedRateLimit && outcome.retryAfterMs <= RATE_LIMIT_RETRY_MAX_WAIT_MS;
        if (!isRetryAllowed) {
          throw new DamageEngineError({
            kind: DamageEngineErrorKind.RateLimited,
            message: `The damage engine answered HTTP 429 (retry after ${outcome.retryAfterMs} ms).`,
            status: HTTP_TOO_MANY_REQUESTS,
          });
        }
        hasRetriedRateLimit = true;
        await this.sleep(outcome.retryAfterMs);
        continue;
      }

      const retryDelayMs = SERVER_RETRY_DELAYS_MS[serverRetryIndex];
      if (retryDelayMs === undefined) {
        throw new DamageEngineError({
          kind: DamageEngineErrorKind.Unavailable,
          message: `The damage engine is unavailable: ${outcome.detail}`,
          status: outcome.status,
        });
      }
      serverRetryIndex += 1;
      await this.sleep(retryDelayMs);
    }
  }

  private async acquireToken(): Promise<void> {
    const isAcquired = await this.tokenBucket.acquire(TOKEN_WAIT_LIMIT_MS);
    if (isAcquired) {
      return;
    }
    throw new DamageEngineError({
      kind: DamageEngineErrorKind.RateLimited,
      message: `Local rate limit: no request slot within ${TOKEN_WAIT_LIMIT_MS} ms.`,
    });
  }

  private async attempt(body: string): Promise<AttemptOutcome> {
    let raw: RawHttpResponse;
    try {
      raw = await this.send(body);
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new DamageEngineError({
          kind: DamageEngineErrorKind.Timeout,
          message: `The damage engine did not answer within ${this.config.requestTimeoutMs} ms.`,
        });
      }
      return { type: AttemptOutcomeType.ServerFailure, status: null, detail: describeError(error) };
    }
    return this.classify(raw);
  }

  private async send(body: string): Promise<RawHttpResponse> {
    const response = await this.fetchImpl(`${this.config.tibiatoolsApiUrl}/damage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': this.config.userAgent },
      body,
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    });
    // The body is read inside the same timeout/network guard as the request itself.
    const text = await response.text();
    return { status: response.status, headers: response.headers, text };
  }

  private classify(raw: RawHttpResponse): AttemptOutcome {
    if (raw.status >= HTTP_SERVER_ERROR_MIN) {
      return { type: AttemptOutcomeType.ServerFailure, status: raw.status, detail: `HTTP ${raw.status}` };
    }
    if (raw.status === HTTP_TOO_MANY_REQUESTS) {
      const retryAfterMs = parseRetryAfterMs({ header: raw.headers.get('retry-after'), now: this.now() });
      return { type: AttemptOutcomeType.RateLimited, retryAfterMs };
    }
    if (raw.status === HTTP_BAD_REQUEST) {
      throw new DamageEngineError({
        kind: DamageEngineErrorKind.Validation,
        message: 'The damage engine rejected the build (HTTP 400).',
        issues: parseValidationIssues(raw.text),
        status: raw.status,
      });
    }
    if (raw.status < HTTP_SUCCESS_MIN || raw.status >= HTTP_SUCCESS_MAX_EXCLUSIVE) {
      throw new DamageEngineError({
        kind: DamageEngineErrorKind.InvalidResponse,
        message: `Unexpected HTTP ${raw.status} from the damage engine.`,
        status: raw.status,
      });
    }

    return { type: AttemptOutcomeType.Success, response: this.parseSuccessBody(raw) };
  }

  private parseSuccessBody(raw: RawHttpResponse): DamageResponse {
    const json = parseJson(raw.text);
    const parsed = json.isParsed ? damageResponseSchema.safeParse(json.value) : null;
    if (parsed?.success) {
      return parsed.data;
    }

    const detail = parsed ? parsed.error.message : 'body is not JSON';
    throw new DamageEngineError({
      kind: DamageEngineErrorKind.InvalidResponse,
      message: `The damage engine response did not match the expected schema: ${detail.slice(0, DETAIL_MAX_LENGTH)}`,
      status: raw.status,
    });
  }
}
