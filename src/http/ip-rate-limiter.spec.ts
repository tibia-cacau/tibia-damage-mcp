import { describe, expect, it } from 'vitest';
import { IpRateLimiter } from './ip-rate-limiter.js';

const WINDOW_MS = 60_000;

function createLimiter(params: { readonly clock: { now: number }; readonly maxTrackedClients?: number }): IpRateLimiter {
  return new IpRateLimiter({
    limit: 3,
    windowMs: WINDOW_MS,
    maxTrackedClients: params.maxTrackedClients ?? 100,
    now: () => params.clock.now,
  });
}

describe('IpRateLimiter', () => {
  describe('take', () => {
    it('allows up to the limit and then refuses with a retry delay', () => {
      const clock = { now: 0 };
      const limiter = createLimiter({ clock });

      const decisions = [1, 2, 3, 4].map(() => limiter.take('1.1.1.1'));

      expect(decisions.map((decision) => decision.isAllowed)).toEqual([true, true, true, false]);
      expect(decisions[3]?.retryAfterSeconds).toBe(20);
    });

    it('refills continuously over the window', () => {
      const clock = { now: 0 };
      const limiter = createLimiter({ clock });
      [1, 2, 3].forEach(() => limiter.take('1.1.1.1'));

      clock.now = 20_000;
      const decision = limiter.take('1.1.1.1');

      expect(decision).toEqual({ isAllowed: true, retryAfterSeconds: 0 });
    });

    it('keeps separate buckets per client', () => {
      const clock = { now: 0 };
      const limiter = createLimiter({ clock });
      [1, 2, 3].forEach(() => limiter.take('1.1.1.1'));

      const decision = limiter.take('2.2.2.2');

      expect(decision.isAllowed).toBe(true);
      expect(limiter.trackedClients).toBe(2);
    });

    it('reports at least one second to wait', () => {
      const clock = { now: 0 };
      const limiter = new IpRateLimiter({ limit: 1, windowMs: 100, maxTrackedClients: 10, now: () => clock.now });
      limiter.take('a');

      const decision = limiter.take('a');

      expect(decision).toEqual({ isAllowed: false, retryAfterSeconds: 1 });
    });
  });

  describe('memory bound', () => {
    it('forgets clients idle for a full window when the table is full', () => {
      const clock = { now: 0 };
      const limiter = createLimiter({ clock, maxTrackedClients: 2 });
      limiter.take('a');
      limiter.take('b');

      clock.now = WINDOW_MS;
      limiter.take('c');

      expect(limiter.trackedClients).toBe(1);
    });

    it('drops the oldest client when every tracked client is still active', () => {
      const clock = { now: 0 };
      const limiter = createLimiter({ clock, maxTrackedClients: 2 });
      [1, 2, 3].forEach(() => limiter.take('a'));
      limiter.take('b');

      limiter.take('c');
      const decision = limiter.take('a');

      expect(decision.isAllowed).toBe(true);
      expect(limiter.trackedClients).toBe(2);
    });
  });
});
