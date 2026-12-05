// Scene 9: the fleet. The house agent's review spawns a specialist for a
// family with demand, prunes the one below the bar, then copies the best.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

const tile = (page: import('@playwright/test').Page, label: string) => page.locator(`.fleet-tile[data-agent="${name(label)}"]`);

test('fleet: spawn, prune, copy the best', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');
  await page.locator('[data-action="nav-fleet"]').click();
  await expect(page).toHaveURL(/\/fleet$/);

  await expect(page.locator('.fleet-rule')).toContainText('A specialist is spawned when a template family has enough demand.');
  await expect(tile(page, 'house')).toHaveAttribute('data-state', 'active');
  await expect(tile(page, 'pairs')).toHaveAttribute('data-state', 'active');
  await expect(tile(page, 'moonshot')).toHaveAttribute('data-state', 'probation');
  await expect(tile(page, 'momentum')).toHaveAttribute('data-state', 'pruned');
  await expect(page.locator('.fleet-line').first()).toBeAttached();
  await expectNoSidewaysScroll(page);

  const review = page.locator('[data-action="fleet-tick"]');

  // Spawn: a new tile rezzes up.
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('range')}`);
  await expect(tile(page, 'range')).toHaveAttribute('data-state', 'spawning');
  await expect(tile(page, 'range')).toHaveAttribute('data-anim', 'rez');

  // Prune: the loser de-rezzes; its name is not renewed.
  await review.click();
  await expect(announcer(page)).toContainText(`Pruned ${name('moonshot')}`);
  await expect(tile(page, 'moonshot')).toHaveAttribute('data-state', 'pruned');
  await expect(tile(page, 'moonshot')).toHaveAttribute('data-anim', 'derez');

  // Regrow: the best one is copied with one setting changed.
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('pairs-2')}`);
  await expect(tile(page, 'pairs-2')).toContainText('margin=3%');
  await expect(page.locator('.fleet-row')).toHaveCount(3);
  await expectNoSidewaysScroll(page);

  // The pruned agent's profile says so.
  await page.goto(`/${name('moonshot')}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-state', 'pruned');
  await expect(page.locator('.pruned-note')).toContainText('not renewed');
  expect(errors).toEqual([]);
});
