import { describe, expect, it } from 'vitest';
import { CircuitBreaker, CircuitState } from './circuit-breaker.js';

const THRESHOLD = 3;
const OPEN_DURATION_MS = 30_000;

function createBreaker() {
  let time = 0;
  const breaker = new CircuitBreaker({ failureThreshold: THRESHOLD, openDurationMs: OPEN_DURATION_MS, now: () => time });
  const advance = (milliseconds: number): void => {
    time += milliseconds;
  };
  const fail = (times: number): void => {
    for (let index = 0; index < times; index += 1) {
      breaker.recordFailure();
    }
  };
  return { breaker, advance, fail };
}

describe('CircuitBreaker', () => {
  describe('closed', () => {
    it('allows requests', () => {
      const { breaker } = createBreaker();

      const isAllowed = breaker.tryAcquire();

      expect(isAllowed).toBe(true);
      expect(breaker.currentState).toBe(CircuitState.Closed);
    });

    it('stays closed below the failure threshold', () => {
      const { breaker, fail } = createBreaker();

      fail(THRESHOLD - 1);

      expect(breaker.currentState).toBe(CircuitState.Closed);
    });

    it('resets the failure count on success', () => {
      const { breaker, fail } = createBreaker();
      fail(THRESHOLD - 1);

      breaker.recordSuccess();
      fail(THRESHOLD - 1);

      expect(breaker.currentState).toBe(CircuitState.Closed);
    });

    it('opens after consecutive failures reach the threshold', () => {
      const { breaker, fail } = createBreaker();

      fail(THRESHOLD);

      expect(breaker.currentState).toBe(CircuitState.Open);
      expect(breaker.tryAcquire()).toBe(false);
    });
  });

  describe('open', () => {
    it('rejects requests until the cool-down ends', () => {
      const { breaker, advance, fail } = createBreaker();
      fail(THRESHOLD);

      advance(OPEN_DURATION_MS - 1);

      expect(breaker.tryAcquire()).toBe(false);
    });

    it('does not extend the cool-down on late failures', () => {
      const { breaker, advance, fail } = createBreaker();
      fail(THRESHOLD);
      advance(OPEN_DURATION_MS - 1);

      breaker.recordFailure();
      advance(1);

      expect(breaker.tryAcquire()).toBe(true);
    });

    it('lets a single trial through after the cool-down', () => {
      const { breaker, advance, fail } = createBreaker();
      fail(THRESHOLD);
      advance(OPEN_DURATION_MS);

      const results = [breaker.tryAcquire(), breaker.tryAcquire()];

      expect(results).toEqual([true, false]);
      expect(breaker.currentState).toBe(CircuitState.HalfOpen);
    });
  });

  describe('half-open', () => {
    function halfOpen() {
      const context = createBreaker();
      context.fail(THRESHOLD);
      context.advance(OPEN_DURATION_MS);
      context.breaker.tryAcquire();
      return context;
    }

    it('closes when the trial succeeds', () => {
      const { breaker } = halfOpen();

      breaker.recordSuccess();

      expect(breaker.currentState).toBe(CircuitState.Closed);
      expect(breaker.tryAcquire()).toBe(true);
    });

    it('reopens for a new cool-down when the trial fails', () => {
      const { breaker, advance } = halfOpen();

      breaker.recordFailure();
      advance(OPEN_DURATION_MS - 1);

      expect(breaker.currentState).toBe(CircuitState.Open);
      expect(breaker.tryAcquire()).toBe(false);
    });

    it('allows another trial after a neutral outcome', () => {
      const { breaker } = halfOpen();

      breaker.recordNeutral();

      expect(breaker.currentState).toBe(CircuitState.HalfOpen);
      expect(breaker.tryAcquire()).toBe(true);
    });
  });
});
