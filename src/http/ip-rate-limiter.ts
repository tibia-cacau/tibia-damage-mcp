import { ONE_SECOND_IN_MS } from '../constants/app.constants.js';

const ONE_TOKEN = 1;

/** Options of an `IpRateLimiter`; the clock is injected so tests never wait. */
export interface IpRateLimiterOptions {
  /** Requests allowed per window (also the burst). */
  readonly limit: number;
  readonly windowMs: number;
  /** Above this many tracked clients, idle ones are forgotten (bounds memory on a public server). */
  readonly maxTrackedClients: number;
  readonly now: () => number;
}

/** Outcome of `IpRateLimiter.take`. */
export interface RateLimitDecision {
  readonly isAllowed: boolean;
  /** Whole seconds until one more request is allowed; 0 when allowed. */
  readonly retryAfterSeconds: number;
}

interface ClientBucket {
  tokens: number;
  lastRefillAt: number;
}

/**
 * Per-client token bucket for the public HTTP endpoint: `limit` requests per `windowMs`, refilled continuously.
 *
 * Synchronous on purpose: a request over the limit is refused at once (429), never queued.
 */
export class IpRateLimiter {
  private readonly limit: number;
  private readonly tokensPerMs: number;
  private readonly fullRefillMs: number;
  private readonly maxTrackedClients: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, ClientBucket>();

  public constructor(options: IpRateLimiterOptions) {
    this.limit = options.limit;
    this.tokensPerMs = options.limit / options.windowMs;
    this.fullRefillMs = options.windowMs;
    this.maxTrackedClients = options.maxTrackedClients;
    this.now = options.now;
  }

  /** Number of clients currently tracked (for tests and diagnostics). */
  public get trackedClients(): number {
    return this.buckets.size;
  }

  /** Spends one token of `clientKey`, or reports how long it must wait. */
  public take(clientKey: string): RateLimitDecision {
    const now = this.now();
    const bucket = this.getBucket({ clientKey, now });
    bucket.tokens = Math.min(this.limit, bucket.tokens + (now - bucket.lastRefillAt) * this.tokensPerMs);
    bucket.lastRefillAt = now;

    if (bucket.tokens < ONE_TOKEN) {
      const waitMs = (ONE_TOKEN - bucket.tokens) / this.tokensPerMs;
      return { isAllowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / ONE_SECOND_IN_MS)) };
    }

    bucket.tokens -= ONE_TOKEN;
    return { isAllowed: true, retryAfterSeconds: 0 };
  }

  private getBucket(params: { readonly clientKey: string; readonly now: number }): ClientBucket {
    const existing = this.buckets.get(params.clientKey);
    if (existing) {
      return existing;
    }

    this.evictIfFull(params.now);
    const created: ClientBucket = { tokens: this.limit, lastRefillAt: params.now };
    this.buckets.set(params.clientKey, created);
    return created;
  }

  private evictIfFull(now: number): void {
    if (this.buckets.size < this.maxTrackedClients) {
      return;
    }

    // A client idle for a full window has a full bucket again, so forgetting it loses nothing.
    for (const [clientKey, bucket] of this.buckets) {
      if (now - bucket.lastRefillAt >= this.fullRefillMs) {
        this.buckets.delete(clientKey);
      }
    }

    // Still full: drop the oldest entry (Map keeps insertion order) so memory stays bounded.
    const oldestKey = this.buckets.size >= this.maxTrackedClients ? this.buckets.keys().next().value : undefined;
    if (oldestKey !== undefined) {
      this.buckets.delete(oldestKey);
    }
  }
}
