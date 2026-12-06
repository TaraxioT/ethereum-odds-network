import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside workerd with the real wrangler.jsonc bindings (Durable
// Objects included). Outbound fetches in tests hit the network unless mocked.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Tests never use real secrets. DATA is pinned so a local .dev.vars with DATA=live doesn't leak in.
        bindings: { ADMIN_TOKEN: 'test-admin-token', ENABLE_TEST_LOGIN: 'true', DATA: 'fixtures' },
      },
    }),
  ],
  // The Hedera SDK is too large to send into a workerd test isolate (see test/stubs/hashgraph-sdk.ts).
  resolve: {
    alias: { '@hashgraph/sdk': fileURLToPath(new URL('./test/stubs/hashgraph-sdk.ts', import.meta.url)) },
  },
  define: {
    __COMMIT_SHA__: JSON.stringify('test'),
  },
  test: {
    include: ['test/**/*.test.ts'],
    // The first test in a file also pays for starting workerd; with ~20 files starting at once a
    // beforeAll (e.g. /dev/reset) can take over 10 s on a laptop.
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
