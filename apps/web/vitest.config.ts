import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests for pure helpers (host routing, CSP, env, brand colours, session refresh) and the
// server API layer run in Node. Component tests (`*.test.tsx`) opt into jsdom with a
// `// @vitest-environment jsdom` docblock.
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Uploads run in the browser; under Node the package would resolve to its Node build.
      'tus-js-client': fileURLToPath(
        new URL('./node_modules/tus-js-client/lib.es5/browser/index.js', import.meta.url),
      ),
      // `server-only` throws outside a React Server environment; tests import server code directly.
      'server-only': fileURLToPath(new URL('./test/server-only-stub.ts', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
    // Worker threads, not child processes: on Windows a forked worker loading the jsdom +
    // next-intl + react-hook-form graph can miss Vitest's fixed 60 s start handshake, failing the
    // file before any test runs. Threads start in-process and the suite is isolation-safe.
    pool: 'threads',
    // A cold jsdom/Next graph in many simultaneous workers can also miss that handshake.
    maxWorkers: 2,
    // Component tests type into jsdom forms; give them headroom on a busy CI runner.
    testTimeout: 15_000,
  },
});
