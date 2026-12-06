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
    // Playwright's video ignores the deviceScaleFactor option (it records CSS pixels and pads the rest grey), so the
    // scale is set on Chromium itself and the window, not an emulated viewport, gives the 1440x810 layout.
    viewport: null,
    video: { mode: 'on', size: { width: 1920, height: 1080 } },
    launchOptions: { slowMo: 120, args: ['--force-device-scale-factor=1.3333333', '--window-size=1440,810'] },
    colorScheme: 'dark',
  },
});
