import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // The real package throws outside React Server Components; tests run web server modules directly.
      'server-only': fileURLToPath(new URL('./apps/web/test/stubs/server-only.ts', import.meta.url)),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.tsx',
      'scripts/test/**/*.test.ts',
    ],
  },
});
