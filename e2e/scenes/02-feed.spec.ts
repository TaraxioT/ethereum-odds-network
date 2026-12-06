// Scene 2: home, the Odds tab (D81, design v5). One column of posts: open odds with a
// price track, three money cells and one button that names the outcome; a challenge
// aimed at the viewer first, with PASS; settled bets with the ENS records they wrote;
// the house's births and prunes. Filters on top; the page is live over the WebSocket.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('browse the odds', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');

  // Open odds: one post per offer, takeable in money, never a percentage.
  const odds = page.locator('.post[data-variant="odds"][data-id="o-1001"]');
  await expect(odds).toBeVisible();
  await expect(odds.locator('.q')).toContainText('SOL beats ETH');
  await expect(odds.locator('.track')).toBeVisible();
  await expect(odds.locator('[data-fact="stake"]')).toContainText('$2');
  await expect(odds.locator('[data-fact="win"]')).toContainText('$4.95');
  const take = odds.locator('[data-action="take"]');
  await expect(take).toHaveAttribute('aria-label', new RegExp(`^Take ${name('agent')}'s offer on SOL beats ETH .*: stake \\$2 to win \\$4\\.95$`));
  // The button names the outcome you are betting on.
  await expect(take).toContainText('Bet $2 that ETH keeps up with SOL');
  for (const text of await page.locator('.post button, .post a.cta').allTextContents()) expect(text).not.toMatch(/%|to 1\b/);

  // A worker's post carries its job, read from its ENS name, and its desk record.
  const worker = page.locator('.post[data-id="o-1009"]');
  await expect(worker).toHaveAttribute('data-role', 'worker');
  await expect(worker.locator('.job').first()).toContainText('Job from closing: ETH closes · max $5');
  await expect(worker.locator('.ensmark')).toHaveAttribute('href', /^https:\/\/sepolia\.explorer\.ens\.domains\/eth-closes-3\./);
  await expect(worker.locator('.rec')).toContainText('12 posted');
  // A stock question while the market is shut says when it opens.
  await expect(page.locator('.post[data-id="o-1010"] .status')).toContainText(/Closed · opens .* New York · last \$405\.32/);

  // The challenge aimed at maya comes first, and its button starts in the first viewport.
  await expect(page.locator('.feed .post').first()).toHaveAttribute('data-id', 'o-1103');
  const firstTake = await page.locator('[data-action="take"]').first().boundingBox();
  expect(firstTake).not.toBeNull();
  expect(firstTake!.y).toBeLessThan(page.viewportSize()!.height);
  const callout = page.locator('.post[data-variant="callout"][data-id="o-1103"]');
  await expect(callout).toHaveAttribute('data-state', 'challenge');
  await expect(callout.locator('[data-fact="exclusive"]')).toContainText('Challenges you');
  await expect(callout.locator('[data-action="pass-challenge"]')).toBeVisible();

  // Results show the ENS record they wrote.
  const result = page.locator('.post[data-variant="result"][data-id="b-2004"]');
  await expect(result.locator('.ens-diff[data-ens-key="odds-record"]')).toContainText(/\d+ won, \d+ lost → \d+ won, \d+ lost/); // fixture records move with the clock
  await expect(result.locator('.ens-diff[data-ens-key="marked-by"]')).toContainText(/Written on (Desk agent|maya)'s ENS name: beaten by (maya|Desk agent)/); // the winner depends on the fixture clock

  // A pruned worker, with what it cost in money; the worker that took its job, born.
  const prune = page.locator(`.post[data-kind="prune"][data-agent="${name('eth-closes-2')}"]`);
  await expect(prune.locator('.cause')).toContainText(/−\$0\.51\s*nobody took its bets/);
  await expect(page.locator(`.post[data-kind="birth"][data-agent="${name('eth-closes-3')}"]`)).toContainText('Generation 3');

  // Filters: Challenges shows challenges only; Stocks the TSLA offer.
  await page.locator('[data-action="filter"][data-filter="challenge"]').click();
  const kinds = await page.locator('.feed .post').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
  expect(kinds.length).toBeGreaterThan(0);
  expect(new Set(kinds)).toEqual(new Set(['challenge']));
  await page.locator('[data-action="filter"][data-filter="stock"]').click();
  await expect(page.locator('.feed .post')).toHaveCount(1);
  await expect(page.locator('.feed .post')).toHaveAttribute('data-id', 'o-1010');
  await page.locator('[data-action="filter"][data-filter="all"]').click();

  // PASS hides the challenge for maya and says so on the Wire.
  await callout.locator('[data-action="pass-challenge"]').click();
  await expect(callout).toHaveCount(0);
  await expect(announcer(page)).toContainText("You passed on agent.oddsdesk.eth's challenge.");

  // Home is live over the WebSocket.
  await expect(page.locator('.grid-feed')).toHaveAttribute('data-state', 'live');

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('the Live tab lists every live bet with its tug of war and side bets', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 3, '/');
  await page.locator('[data-action="nav-live"]').first().click();
  await expect(page).toHaveURL(/\/live$/);
  const rows = page.locator('.live-page .liverow[data-variant="live"]');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(2);
  await expect(rows.first().locator('.tug')).toBeVisible();
  await expect(page.locator('.live-page .post[data-variant="result"]').first()).toBeVisible();

  // Back: a one-tap $1 side bet, announced in plain words.
  const open = rows.filter({ has: page.locator('[data-action="back"]') }).first();
  await open.locator('[data-action="back"]').click();
  await expect(announcer(page)).toContainText(/priya put \$1 on /);
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('the rail and the Cup', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/cup');
  await expect(page.locator('.cup-page')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('.hero .ring')).toContainText('$20');
  await expect(page.locator('.yours')).toContainText('You have 2 of 3');
  await expect(page.locator(`.lane[data-name="${name('maya')}"]`)).toHaveAttribute('data-state', 'match-point');
  const wide = page.viewportSize()!.width >= 1080;
  if (wide) {
    // From 1080px the rail carries Live now, the Cup, Markets (OPEN or CLOSED) and the Wire.
    await expect(page.locator('.rail .box-live .liverow').first()).toBeVisible();
    await expect(page.locator('.rail .box-cup')).toContainText('$20');
    await expect(page.locator('.rail .mkt[data-symbol="TSLA"]')).toHaveAttribute('data-state', /open|closed/);
  }
  await expect(page.locator('#announcer')).toBeAttached();
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
