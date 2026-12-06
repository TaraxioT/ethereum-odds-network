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
    baseURL: process.env.BASE_URL ?? 'https://oddsdesk.mathew.workers.dev',
    // 1080p: a 1440x810 layout drawn at 4/3 device pixels, so the frame is 1920x1080 and the three columns fill it.
    viewport: { width: 1440, height: 810 },
    deviceScaleFactor: 4 / 3,
    video: { mode: 'on', size: { width: 1920, height: 1080 } },
    launchOptions: { slowMo: 120 },
    colorScheme: 'dark',
  },
});
