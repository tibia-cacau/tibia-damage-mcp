import { describe, expect, it, vi } from 'vitest';
import { TokenBucket } from './token-bucket.js';

function createBucket(params: { readonly ratePerSecond: number; readonly burst: number }) {
  let time = 1_000;
  const now = (): number => time;
  const sleep = vi.fn(async (milliseconds: number): Promise<void> => {
    time += milliseconds;
  });
  const bucket = new TokenBucket({ ...params, now, sleep });
  const advance = (milliseconds: number): void => {
    time += milliseconds;
  };
  return { bucket, sleep, advance };
}

describe('TokenBucket', () => {
  describe('acquire', () => {
    it('grants the initial burst without waiting', async () => {
      const { bucket, sleep } = createBucket({ ratePerSecond: 1, burst: 3 });

      const results = [await bucket.acquire(0), await bucket.acquire(0), await bucket.acquire(0)];

      expect(results).toEqual([true, true, true]);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('waits for the next token when the burst is spent', async () => {
      const { bucket, sleep } = createBucket({ ratePerSecond: 2, burst: 1 });
      await bucket.acquire(0);

      const isAcquired = await bucket.acquire(5_000);

      expect(isAcquired).toBe(true);
      expect(sleep).toHaveBeenCalledWith(500);
    });

    it('refuses without taking a token when the wait exceeds the limit', async () => {
      const { bucket, sleep } = createBucket({ ratePerSecond: 1, burst: 1 });
      await bucket.acquire(0);

      const isRefused = await bucket.acquire(999);
      const isAcquiredLater = await bucket.acquire(1_000);

      expect(isRefused).toBe(false);
      expect(isAcquiredLater).toBe(true);
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenCalledWith(1_000);
    });

    it('queues concurrent callers by reserving tokens before sleeping', async () => {
      const sleep = vi.fn(async (_milliseconds: number): Promise<void> => undefined);
      const bucket = new TokenBucket({ ratePerSecond: 1, burst: 1, now: () => 0, sleep });
      await bucket.acquire(0);

      await Promise.all([bucket.acquire(5_000), bucket.acquire(5_000)]);

      expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([1_000, 2_000]);
    });

    it('refills over time up to the burst size', async () => {
      const { bucket, sleep, advance } = createBucket({ ratePerSecond: 1, burst: 2 });
      await bucket.acquire(0);
      await bucket.acquire(0);

      advance(60_000);
      const results = [await bucket.acquire(0), await bucket.acquire(0), await bucket.acquire(0)];

      expect(results).toEqual([true, true, false]);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('ignores a clock that moves backwards', async () => {
      const { bucket, advance } = createBucket({ ratePerSecond: 1, burst: 1 });
      await bucket.acquire(0);

      advance(-10_000);
      const isAcquired = await bucket.acquire(0);

      expect(isAcquired).toBe(false);
    });
  });
});
