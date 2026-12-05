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
 * packages in the Worker build only (plan 07); the browser app is not touched.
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
          if (typeof to === 'string' && from.startsWith('./')) m.set(path.join(dir, from), path.join(dir, to));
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

// One build for both halves: the React app (index.html -> web/) becomes the
// static assets in dist/client, and the Worker (wrangler.jsonc main) is built
// into dist/odds-network with a generated wrangler.json that `wrangler deploy`
// picks up through .wrangler/deploy/config.json.
export default defineConfig({
  plugins: [react(), hederaWebBuild(), cloudflare()],
  // Privy is loaded lazily; pre-bundle it at start so the dev server never
  // re-optimizes mid-session (which loads a second copy of React).
  optimizeDeps: { include: ['@privy-io/react-auth', 'viem', 'viem/chains'] },
  define: {
    __COMMIT_SHA__: JSON.stringify(commitSha()),
  },
});
