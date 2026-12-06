import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Workers Builds sets WORKERS_CI_COMMIT_SHA; locally fall back to git. */
function commitSha(): string {
  const fromCi = process.env.WORKERS_CI_COMMIT_SHA;
  if (fromCi) return fromCi.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'unknown';
  }
}

/**
 * The Hedera SDK ships a web build (gRPC-web over fetch) next to its Node build (gRPC over http2). A
 * Worker can run only the web one, but the SDK names its web files in the old `browser` field of its
 * package.json, which the Worker build doesn't read. This applies that field to the `@hashgraph/*`
 * packages in the Worker build only (plan 07), except for web files that need `window.crypto`; the
 * browser app is not touched.
 */
function hederaWebBuild(): Plugin {
  const scope = '/node_modules/@hashgraph/';
  const maps = new Map<string, Map<string, string>>(); // package folder -> file -> its web replacement
  const webFileOf = (file: string): string | null => {
    const i = file.lastIndexOf(scope);
    if (i < 0) return null;
    const dir = file.slice(0, i + scope.length) + file.slice(i + scope.length).split('/')[0];
    let m = maps.get(dir);
    if (!m) {
      m = new Map();
      const browser: unknown = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).browser;
      if (browser && typeof browser === 'object') {
        for (const [from, to] of Object.entries(browser)) {
          if (typeof to !== 'string' || !from.startsWith('./')) continue;
          const web = path.join(dir, to);
          // The web crypto helpers (hmac, sha256, sha384, pbkdf2, aes) call `window.crypto`, and a Worker has
          // no `window`; their Node versions use node:crypto, which Workers support. Keep those.
          let text = '';
          try {
            text = readFileSync(web, 'utf8');
          } catch {
            continue; // no such web file: keep the Node one
          }
          if (text.includes('window.crypto')) continue;
          m.set(path.join(dir, from), web);
        }
      }
      maps.set(dir, m);
    }
    return m.get(file) ?? null;
  };
  return {
    name: 'hedera-web-build',
    enforce: 'pre',
    applyToEnvironment: (env) => env.name !== 'client',
    async resolveId(source, importer, options) {
      const ours = source.startsWith('@hashgraph/') || (source.startsWith('.') && importer?.includes(scope));
      if (!ours) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!r || r.external) return r;
      const web = webFileOf(r.id.split('?')[0]!);
      return web ? { ...r, id: web } : r;
    },
  };
}

/** The chain this build serves: mainnet only when asked for by name. */
const ODDS_NETWORK = (process.env.ODDS_NETWORK ?? process.env.CLOUDFLARE_ENV) === 'mainnet' ? 'mainnet' : 'sepolia';

// One build for both halves: the React app (index.html -> web/) becomes the
// static assets in dist/client, and the Worker (wrangler.jsonc main) is built
// into dist/oddsdesk with a generated wrangler.json that `wrangler deploy`
// picks up through .wrangler/deploy/config.json.
export default defineConfig(({ command }) => ({
  // VITE_PERSIST / VITE_CACHE_DIR let several local dev servers (one per port)
  // run side by side without sharing Durable Object state or the deps cache.
  // ENABLE_TEST_LOGIN=true in the process env (e2e) switches test sign-in on even
  // when a local .dev.vars exists (which stops process env reaching the Worker).
  plugins: [
    react(),
    hederaWebBuild(),
    cloudflare({
      ...(process.env.VITE_PERSIST ? { persistState: { path: process.env.VITE_PERSIST } } : {}),
      // Dev server only: a build (and so a deploy) never inherits test sign-in from the shell.
      ...(command === 'serve' && process.env.ENABLE_TEST_LOGIN === 'true' ? { config: (c: { vars?: Record<string, unknown> }) => ({ vars: { ...c.vars, ENABLE_TEST_LOGIN: 'true' } }) } : {}),
    }),
  ],
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  // Privy is loaded lazily; pre-bundle it at start so the dev server never
  // re-optimizes mid-session (which loads a second copy of React).
  optimizeDeps: { include: ['@privy-io/react-auth', 'viem', 'viem/chains'] },
  define: {
    __COMMIT_SHA__: JSON.stringify(commitSha()),
    // D92: which chain this build serves (core/deployment.ts). `CLOUDFLARE_ENV=mainnet pnpm build` builds the
    // oddsdesk-mainnet Worker (wrangler env "mainnet") against deployments/mainnet.json; anything else is Sepolia.
    __ODDS_NETWORK__: JSON.stringify(ODDS_NETWORK),
  },
}));
