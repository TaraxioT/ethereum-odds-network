import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests run inside workerd with the real wrangler.jsonc bindings (Durable
// Objects included). Outbound fetches in tests hit the network unless mocked.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // Tests never use real secrets.
        bindings: { ADMIN_TOKEN: 'test-admin-token', ENABLE_TEST_LOGIN: 'true' },
      },
    }),
  ],
  define: {
    __COMMIT_SHA__: JSON.stringify('test'),
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
