// Scene 10: titles and the Hall. A title is an ENS name that lapses unless its
// holder defends it: a belt's lease bar drains, turns orange under a minute,
// and powers down at the lapse. The Hall holds champions' permanent names.
import { expect, test } from '@playwright/test';
import type { TitlesResponse } from '../../core/api';
import { expectNoSidewaysScroll, freshBoard, watchConsole } from '../helpers';

test('titles and the Hall', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/');
  await page.locator('[data-action="nav-titles"]').click();
  await expect(page).toHaveURL(/\/titles$/);
  const titles = page.locator('.titles-page');
  await expect(titles.locator('[data-segment="titles"]').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(titles.locator('.belt[data-state="vacant"]')).toContainText('Vacant');
  await expect(titles.locator('.belt[data-state="held"]').first()).toContainText('lapses in');
  await expect(titles.locator('.belt[data-state="held"] [data-action="challenge-title"]').first()).toBeVisible();
  await expectNoSidewaysScroll(page);

  await titles.locator('[data-action="segment"][data-segment="hall"]').click();
  await expect(page).toHaveURL(/\/titles\?seg=hall$/);
  await expect(titles.locator('.hall .champion').first()).toBeVisible();
  await expect(titles.locator('.hall .champion').first()).toContainText('Permanent name');
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('a title under a minute turns orange, then lapses', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  // Bring the ten-minute title down to its last seconds (on the server's clock, which the page follows).
  const serverNow = ((await (await page.request.get('/api/fleet')).json()) as { now: number }).now;
  const lapseAt = serverNow + 8_000;
  await page.route('**/api/titles', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as TitlesResponse;
    const t = body.titles.find((x) => x.name.startsWith('sol-sprint.'))!;
    t.expiresAt = lapseAt;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto('/titles?seg=titles');
  const belt = page.locator('.belt[data-title^="sol-sprint."]');
  await expect(belt).toHaveAttribute('data-state', 'threat');
  await expect(belt).toContainText('lapses in');
  await expect(belt.locator('[data-action="challenge-title"]')).toHaveAttribute('aria-label', /^Call out .+: post odds only they can take first$/);
  await expect(belt).toHaveAttribute('data-state', 'vacant', { timeout: 15_000 });
  await expect(belt).toContainText('Vacant. Win a title match to take it.');
  expect(errors).toEqual([]);
});
