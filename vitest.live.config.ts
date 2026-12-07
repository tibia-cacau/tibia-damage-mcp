import { defineConfig } from 'vitest/config';

/** Opt-in tests against the real TibiaTools API (≤10 calls, 1 req/s). Run with `npm run test:live`. */
export default defineConfig({
  test: {
    include: ['test/live/**/*.spec.ts'],
    environment: 'node',
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
