// Scene 9: the family. The Desk agent's review spawns a specialist for a
// family with demand, prunes the one below the bar, then copies the best.
// Family is a segment of the Titles tab; its button carries data-action="nav-fleet".
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

const tile = (page: import('@playwright/test').Page, label: string) => page.locator(`.fleet-tile[data-agent="${name(label)}"]`);

test('family: spawn, prune, copy the best', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');
  await page.locator('[data-action="nav-titles"]').click();
  await expect(page).toHaveURL(/\/titles$/);
  const family = page.locator('[data-action="nav-fleet"]');
  await family.click();
  await expect(page).toHaveURL(/\/titles\?seg=family$/);
  await expect(family).toHaveAttribute('aria-pressed', 'true');

  await expect(page.locator('.fleet-rule')).toContainText('A specialist is spawned when a template family has enough demand.');
  await expect(tile(page, 'agent')).toHaveAttribute('data-state', 'active');
  await expect(tile(page, 'versus')).toHaveAttribute('data-state', 'active');
  await expect(tile(page, 'long-shots')).toHaveAttribute('data-state', 'probation');
  // Children hang under their parent with a hairline.
  await expect(page.locator(`.tree-node[data-agent="${name('targets')}"] .tree-node[data-agent="${name('eth-wicks')}"]`)).toBeVisible();
  await expect(page.locator('.fleet-line').first()).toBeAttached();
  // Settings are in plain words, never raw strings.
  await expect(tile(page, 'versus')).toContainText('keeps $4 of every $100 matched');
  await expect(page.locator('.family')).not.toContainText('margin=');

  // Pruned agents are folded away until asked for.
  await expect(tile(page, 'momentum')).toHaveCount(0);
  await page.locator('[data-action="show-pruned"]').click();
  await expect(tile(page, 'momentum')).toHaveAttribute('data-state', 'pruned');
  await expect(tile(page, 'momentum')).toContainText('Name not renewed');
  await expectNoSidewaysScroll(page);

  const review = page.locator('[data-action="fleet-tick"]');

  // Spawn: a new child rezzes in under the Desk agent.
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('range')}`);
  await expect(tile(page, 'range')).toHaveAttribute('data-state', 'spawning');
  await expect(tile(page, 'range')).toHaveAttribute('data-anim', 'rez');
  await expect(page.locator(`.tree-node[data-agent="${name('agent')}"] .tree-node[data-agent="${name('range')}"]`)).toBeVisible();

  // Prune: the loser derezzes in place; its name is not renewed.
  await review.click();
  await expect(announcer(page)).toContainText(`Pruned ${name('long-shots')}`);
  await expect(tile(page, 'long-shots')).toHaveAttribute('data-state', 'pruned');
  await expect(tile(page, 'long-shots')).toHaveAttribute('data-anim', 'derez');
  await expect(tile(page, 'long-shots')).toContainText('Name not renewed');

  // Regrow: the best one is copied with one setting changed, nested under it.
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('versus-2')}`);
  await expect(tile(page, 'versus-2')).toContainText('keeps $3 of every $100 matched');
  await expect(page.locator(`.tree-node[data-agent="${name('versus')}"] .tree-node[data-agent="${name('versus-2')}"]`)).toBeVisible();
  await expectNoSidewaysScroll(page);

  // /fleet still opens the family.
  await page.goto('/fleet');
  await expect(page.locator('[data-action="nav-fleet"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, 'agent')).toBeVisible();

  // The pruned agent's profile says so.
  await page.goto(`/${name('long-shots')}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-state', 'pruned');
  await expect(page.locator('.pruned-note')).toContainText('not renewed');
  expect(errors).toEqual([]);
});
