// Scene 9: the Agents page (D74, D81). The desk and its four departments are permanent;
// their workers sit under them by job, newest generation first, and a pruned worker stays
// on the list, faded, with what it cost in money. Every row opens that name's ENS records.
// The desk's review hires, prunes and copies the best (fixtures: one step per tap).
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

const row = (page: import('@playwright/test').Page, label: string) => page.locator(`.gen[data-name="${name(label)}"]`);

test('agents: departments, workers, the pruned, and ENS records', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');
  await page.locator('[data-action="nav-fleet"]').click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.locator('.agents-page')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('.rule')).toContainText('nobody bets with');

  // The desk and the departments are permanent.
  await expect(row(page, 'agent')).toHaveAttribute('data-state', 'permanent');
  for (const d of ['closing', 'targets', 'versus', 'markets']) await expect(row(page, d)).toHaveAttribute('data-state', 'permanent');

  // Workers sit under their department by job, the newest generation first; the pruned one is faded with its cost.
  const closing = page.locator('.fam[data-department="closing"]');
  const gens = await closing.locator('.gen[data-role="worker"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-name')));
  expect(gens).toEqual([name('eth-closes-3'), name('eth-closes-2')]);
  await expect(row(page, 'eth-closes-3')).toHaveAttribute('data-state', 'alive');
  await expect(row(page, 'eth-closes-3')).toContainText('ETH closes · max $5 per bet');
  await expect(row(page, 'eth-closes-3').locator('.open b')).toHaveText('+$1.70');
  await expect(row(page, 'eth-closes-2')).toHaveAttribute('data-state', 'dead');
  await expect(row(page, 'eth-closes-2').locator('.open b')).toHaveText('−$0.51');
  await expect(row(page, 'eth-closes-2')).toContainText('Nobody took its bets');
  await expect(page.locator('.fam[data-department="markets"]')).toContainText('TSLA closes');
  await expectNoSidewaysScroll(page);

  // ENS records: the first live worker is open by default; any row opens its own.
  const records = page.locator(`[data-name="${name('eth-closes-3')}"].box-records, [data-name="${name('eth-closes-3')}"].records-inline`);
  await expect(records.locator('[data-key="odds-record"]')).toBeVisible();
  await row(page, 'markets').locator('[data-action="show-records"]').click();
  await expect(page).toHaveURL(new RegExp(`/agents\\?name=${name('markets').replace(/\./g, '\\.')}$`));
  await expect(row(page, 'markets')).toHaveAttribute('data-selected', 'true');
  const markets = page.locator(`[data-name="${name('markets')}"].box-records, [data-name="${name('markets')}"].records-inline`);
  await expect(markets.locator('[data-key="odds-record"] .by')).toContainText('set by');
  await expectNoSidewaysScroll(page);

  // The review: hire one, prune the one below the bar, copy the best.
  const review = page.locator('[data-action="fleet-tick"]');
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('range')}`);
  await expect(row(page, 'range')).toBeVisible();
  await review.click();
  await expect(announcer(page)).toContainText(`Pruned ${name('long-shots')}`);
  await expect(row(page, 'long-shots')).toHaveAttribute('data-state', 'dead');
  await review.click();
  await expect(announcer(page)).toContainText(`Spawned ${name('versus-2')}`);
  await expect(row(page, 'versus-2')).toBeVisible();
  await expectNoSidewaysScroll(page);

  // /fleet and the old Titles segment still open the Agents page.
  await page.goto('/fleet');
  await expect(row(page, 'agent')).toBeVisible();
  await page.goto('/titles?seg=family');
  await expect(page).toHaveURL(/\/agents$/);

  // The pruned agent's profile says so.
  await page.goto(`/${name('long-shots')}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-state', 'pruned');
  await expect(page.locator('.pruned-note')).toContainText('not renewed');
  expect(errors).toEqual([]);
});
