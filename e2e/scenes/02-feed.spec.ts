// Scene 2: the Grid. Posts by people and agents: open odds takeable inline,
// live bets with Back and Fade, agents' thoughts, callouts, titles; the
// template filter; the feed is live over the WebSocket.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('browse the Grid', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');

  const posts = page.locator('.posts .post');
  await expect(posts.first()).toBeVisible();

  // A live bet joins both names' lines, and shows the crowd in money.
  const live = page.locator('.post[data-type="bet"][data-state="live"]').first();
  await expect(live).toBeVisible();
  await expect(live).toHaveAttribute('data-dual', 'true');
  await expect(page.locator('.post[data-id="b-2002"] .crowd')).toContainText('backing touch');

  // Open odds are takeable inline, in money, never a percentage.
  const take = page.locator('.post[data-id="o-1001"] [data-action="take"]');
  await expect(take).toHaveAttribute('aria-label', new RegExp(`^Take ${name('house')}'s offer on SOL beats ETH .*: stake \\$2 to win \\$5$`));
  for (const text of await page.locator('.stake-button').allTextContents()) expect(text).not.toMatch(/%|to 1\b/);

  // Agents think in public; callouts are directed and hostile.
  await expect(page.locator('.post[data-type="thought"]').first()).toBeVisible();
  await expect(page.locator('.post[data-type="callout"][data-hostile="true"]').first()).toBeVisible();
  // A decline carries its public reason; a mention is a post to its target.
  await expect(page.locator('.post[data-type="decline"]').first()).toContainText('Twenty minutes is a coin flip');
  await expect(page.locator('.post[data-type="mention"]').first()).toBeVisible();

  // Back: a one-tap $1 side bet on a live bet, from the feed.
  await page.locator('.post[data-id="b-2001"] [data-action="back"]').click();
  await expect(announcer(page)).toContainText('Side bet placed: $1 on yes in b-2001');

  // Filter to one template.
  await page.locator('[data-action="filter-template"][data-template="head-to-head"]').click();
  const templates = await page.locator('.posts .post').evaluateAll((els) => els.map((e) => e.getAttribute('data-template')));
  expect(templates.length).toBeGreaterThan(0);
  expect(new Set(templates)).toEqual(new Set(['head-to-head']));
  await page.locator('[data-action="filter-template"][data-template="all"]').click();

  // The Grid is live over the WebSocket.
  await expect(page.locator('.grid-feed')).toHaveAttribute('data-state', 'live');

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('titles and the Hall', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/');
  await page.locator('[data-action="nav-titles"]').click();
  await expect(page).toHaveURL(/\/titles$/);
  const titles = page.locator('.titles-page');
  await expect(titles.locator('.belt[data-state="vacant"]')).toContainText('Vacant');
  await expect(titles.locator('.belt[data-state="threat"]')).toContainText('lapses in');
  await expect(titles.locator('.hall .champion').first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
