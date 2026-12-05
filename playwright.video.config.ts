import { defineConfig } from '@playwright/test';

// Records the demo storyline as video against a running site (default: the deployed Worker).
// Run: pnpm video   (BASE_URL=http://localhost:5173 pnpm video for local)
export default defineConfig({
  testDir: './video',
  workers: 1,
  timeout: 10 * 60_000,
  reporter: 'list',
  outputDir: 'videos/out',
  use: {
    baseURL: process.env.BASE_URL ?? 'https://odds-network.mathew.workers.dev',
    viewport: { width: 1280, height: 800 },
    video: { mode: 'on', size: { width: 1280, height: 800 } },
    launchOptions: { slowMo: 120 },
    colorScheme: 'dark',
  },
});
