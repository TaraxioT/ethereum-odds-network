import { defineConfig, devices } from '@playwright/test';

// Scenes run one at a time against `pnpm dev` (the Worker and the web app in
// one Vite process). Test sign-in is switched on through the process env, so
// no .dev.vars is needed. Selectors are the same aria-label / data-action
// hooks Claude uses when it drives the app.
const PORT = Number(process.env.E2E_PORT ?? 5173);
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
    { name: 'mobile', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 }, isMobile: false } },
  ],
  webServer: {
    command: `pnpm exec vite --port ${PORT} --strictPort`,
    url: `${BASE}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
    env: { CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true', ENABLE_TEST_LOGIN: 'true' },
  },
});
