// Scene 2: home, the Odds tab (D59). Cards that read at a glance: open odds
// with one TAKE button, callouts on an orange card, two pinned live bets with
// Back and Fade, results with the ENS record they wrote. Filter chips on top;
// the page is live over the WebSocket.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('browse the odds', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');

  // Open odds: one card per offer, takeable in money, never a percentage.
  const odds = page.locator('.card[data-variant="odds"][data-id="o-1001"]');
  await expect(odds).toBeVisible();
  await expect(odds.locator('.card-quote')).toContainText('SOL outruns ETH');
  await expect(odds.locator('[data-fact="stake"]')).toContainText('$2');
  await expect(odds.locator('[data-fact="win"]')).toContainText('$5');
  await expect(odds.locator('.card-means')).toContainText('Take it and you say');
  const take = odds.locator('[data-action="take"]');
  await expect(take).toHaveAttribute('aria-label', new RegExp(`^Take ${name('agent')}'s offer on SOL beats ETH .*: stake \\$2 to win \\$5$`));
  for (const text of await page.locator('.card button, .card a.btn').allTextContents()) expect(text).not.toMatch(/%|to 1\b/);

  // The first TAKE button is in the first viewport.
  const firstTake = await page.locator('[data-action="take"]').first().boundingBox();
  expect(firstTake).not.toBeNull();
  expect(firstTake!.y + firstTake!.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  // A callout to maya: orange, only maya can accept for now.
  const callout = page.locator('.card[data-variant="callout"][data-id="o-1103"]');
  await expect(callout).toHaveAttribute('data-state', 'open');
  await expect(callout.locator('[data-fact="exclusive"]')).toContainText('Only maya for');
  await expect(callout.locator('[data-action="take"]')).toHaveAttribute('data-tone', 'hostile');

  // A decline stamps the same card and carries the target's public reply.
  const declined = page.locator('.card[data-variant="callout"][data-state="declined"]').first();
  await expect(declined.locator('.stamp')).toHaveText(/declined/i);
  await expect(declined.locator('.card-reply')).toContainText('Twenty minutes is a coin flip');

  // At most two live bets pinned; results show the ENS record they wrote.
  await expect(page.locator('.home-pinned .card[data-variant="live"]')).toHaveCount(2);
  const result = page.locator('.card[data-variant="result"][data-id="b-2004"]');
  await expect(result.locator('.ens-diff[data-ens-key="odds-record"]')).toContainText(/\d+ won, \d+ lost → \d+ won, \d+ lost/); // fixture records move with the clock
  await expect(result.locator('.ens-diff[data-ens-key="marked-by"]')).toContainText(/marked-by (maya|agent) written on (agent|maya)/); // the winner depends on the fixture clock

  // No agent thoughts, follows or mentions on home.
  await expect(page.locator('[data-type="thought"], .post')).toHaveCount(0);

  // Back: a one-tap $1 side bet on a pinned live bet, announced in plain words.
  const live = page.locator('.home-pinned .card[data-id="b-2001"]');
  await live.locator('[data-action="back"]').click();
  await expect(announcer(page)).toContainText('maya backs versus.agent with $1.');

  // Filters: Callouts shows callout cards only; People shows people's cards only.
  await page.locator('[data-action="filter"][data-filter="callouts"]').click();
  const variants = await page.locator('.home .card').evaluateAll((els) => els.map((e) => e.getAttribute('data-variant')));
  expect(variants.length).toBeGreaterThan(0);
  expect(new Set(variants)).toEqual(new Set(['callout']));
  await page.locator('[data-action="filter"][data-filter="people"]').click();
  const kinds = await page.locator('.home .card').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
  expect(new Set(kinds)).toEqual(new Set(['person']));
  await page.locator('[data-action="filter"][data-filter="all"]').click();

  // Home is live over the WebSocket.
  await expect(page.locator('.grid-feed')).toHaveAttribute('data-state', 'live');

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('the Live tab lists every live bet', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 3, '/');
  await page.locator('[data-action="nav-live"]').first().click();
  await expect(page).toHaveURL(/\/live$/);
  const cards = page.locator('.live-page .card[data-variant="live"]');
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBeGreaterThan(2);
  await expect(page.locator('.live-page .card[data-variant="result"]').first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
