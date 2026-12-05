import { execSync } from 'node:child_process';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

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

// One build for both halves: the React app (index.html -> web/) becomes the
// static assets in dist/client, and the Worker (wrangler.jsonc main) is built
// into dist/odds-network with a generated wrangler.json that `wrangler deploy`
// picks up through .wrangler/deploy/config.json.
export default defineConfig({
  plugins: [react(), cloudflare()],
  // Privy is loaded lazily; pre-bundle it at start so the dev server never
  // re-optimizes mid-session (which loads a second copy of React).
  optimizeDeps: { include: ['@privy-io/react-auth', 'viem', 'viem/chains'] },
  define: {
    __COMMIT_SHA__: JSON.stringify(commitSha()),
  },
});
