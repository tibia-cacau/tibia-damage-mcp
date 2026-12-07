import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    exclude: ['test/live/**', 'node_modules/**'],
    environment: 'node',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/stdio.ts', 'src/http.ts', 'src/models/**', 'src/constants/**', 'src/ui/**/main.ts', 'src/ui/generated/**'],
    },
  },
});
