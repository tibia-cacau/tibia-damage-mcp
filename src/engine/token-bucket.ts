import { ONE_SECOND_IN_MS } from '../constants/app.constants.js';

const ONE_TOKEN = 1;

/** Options of a `TokenBucket`; the clock and sleep are injected so tests never wait. */
export interface TokenBucketOptions {
  /** Tokens added per second. */
  readonly ratePerSecond: number;
  /** Maximum tokens stored (initial burst). */
  readonly burst: number;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
}

/**
 * Client-side rate limiter that keeps the server below the API limit.
 *
 * Tokens are reserved before sleeping (the balance may go negative), so concurrent callers
 * queue fairly instead of all waking up for the same token.
 */
export class TokenBucket {
  private readonly ratePerSecond: number;
  private readonly burst: number;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private tokens: number;
  private lastRefillAt: number;

  public constructor(options: TokenBucketOptions) {
    this.ratePerSecond = options.ratePerSecond;
    this.burst = options.burst;
    this.now = options.now;
    this.sleep = options.sleep;
    this.tokens = options.burst;
    this.lastRefillAt = options.now();
  }

  /**
   * Takes one token, waiting for it when needed.
   *
   * @returns `false` without taking a token when the wait would exceed `maxWaitMs`.
   */
  public async acquire(maxWaitMs: number): Promise<boolean> {
    this.refill();
    const waitMs = this.computeWaitMs();
    if (waitMs > maxWaitMs) {
      return false;
    }

    this.tokens -= ONE_TOKEN;
    if (waitMs > 0) {
      await this.sleep(waitMs);
    }
    return true;
  }

  private computeWaitMs(): number {
    if (this.tokens >= ONE_TOKEN) {
      return 0;
    }
    return ((ONE_TOKEN - this.tokens) / this.ratePerSecond) * ONE_SECOND_IN_MS;
  }

  private refill(): void {
    const currentTime = this.now();
    const elapsedMs = Math.max(0, currentTime - this.lastRefillAt);
    this.tokens = Math.min(this.burst, this.tokens + (elapsedMs * this.ratePerSecond) / ONE_SECOND_IN_MS);
    this.lastRefillAt = currentTime;
  }
}
