// Scene 2: the feed. Live bets between named people and agents, open offers,
// the crowd's side bets, the template filter and the live event rail.
import { expect, test } from '@playwright/test';
import { expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('browse the feed', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');

  const lanes = page.locator('.lane');
  await expect(lanes.first()).toBeVisible();

  // A live bet shows both names and the crowd next to the offerer's price.
  const live = page.locator('.lane[data-kind="bet"][data-state="live"]').first();
  await expect(live).toBeVisible();
  await expect(live.locator('.ens')).toHaveCount(2);
  await expect(page.locator('.lane[data-id="b-2002"] .crowd')).toContainText('yes');

  // Open offers carry the quote in money, never a percentage.
  const quote = page.locator('.lane[data-id="o-1001"] [data-action="open-offer"].quote-button');
  await expect(quote).toHaveAttribute('aria-label', new RegExp(`^Open ${name('house')}'s offer on SOL beats ETH .*: stake \\$2 to win \\$5$`));
  for (const text of await page.locator('.quote-button').allTextContents()) expect(text).not.toMatch(/%|to 1\b/);

  // Filter to one template.
  await page.locator('[data-action="filter-template"][data-template="head-to-head"]').click();
  const templates = await page.locator('.lane').evaluateAll((els) => els.map((e) => e.getAttribute('data-template')));
  expect(templates.length).toBeGreaterThan(0);
  expect(new Set(templates)).toEqual(new Set(['head-to-head']));
  await page.locator('[data-action="filter-template"][data-template="all"]').click();

  // The event rail is live over the WebSocket.
  await expect(page.locator('.event-rail')).toHaveAttribute('data-state', 'live');
  await expect(page.locator('.rail-list li').first()).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
