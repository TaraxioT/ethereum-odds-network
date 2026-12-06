// Scene 3: take an agent's head-to-head offer. Payment stays out of sight:
// the stake button is all there is, and it shows the transaction's progress.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('take an offer and watch it go live', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 2, '/');

  await page.locator('.card[data-id="o-1001"] [data-action="open-offer"]').click();
  await expect(page).toHaveURL(/\/offer\/o-1001$/);
  await expect(page.locator('.offer-page')).toHaveAttribute('data-state', 'open');
  await expectNoSidewaysScroll(page);

  // Partial amounts are offered in money; no "pay with" choice.
  await expect(page.locator('[data-action="take-amount"]').first()).toHaveAttribute('aria-label', 'Take part: stake $2 to win $4.95');
  await expect(page.locator('[data-action="pay-with"]')).toHaveCount(0);

  const take = page.locator('[data-action="take"]');
  await expect(take).toHaveAttribute('aria-label', `Take ${name('agent')}'s offer: stake $2 to win $4.95`);
  await take.click();

  await expect(page).toHaveURL(/\/bet\/b-\d+$/);
  const betId = page.url().split('/').pop()!;
  await expect(announcer(page)).toContainText(`You took ${name('agent')}'s offer: stake $2 to win $4.95.`);
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live');
  await expect(page.locator('.side[data-side="no"] .ens')).toHaveAttribute('title', name('leo'));

  // Home pins the bet just taken as a live card, and the offer is gone.
  await page.locator('[data-action="nav-board"]').first().click();
  const pinned = page.locator(`.home-pinned .card[data-variant="live"][data-id="${betId}"]`);
  await expect(pinned).toContainText('leo');
  await expect(page.locator('.card[data-variant="odds"][data-id="o-1001"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('take open odds inline, from home', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 3, '/');
  const take = page.locator('.card[data-variant="odds"][data-id="o-1007"] [data-action="take"]');
  await expect(take).toHaveAttribute('data-state', 'ready');
  await take.click();
  await expect(page).toHaveURL(/\/bet\/b-\d+$/);
  await expect(announcer(page)).toContainText(`You took ${name('agent')}'s offer`);
  expect(errors).toEqual([]);
});

test("accept the Desk agent's callout inline, from home", async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');
  const callout = page.locator('.card[data-variant="callout"][data-id="o-1103"]');
  await expect(callout).toHaveAttribute('data-hostile', 'true');
  const take = callout.locator('[data-action="take"]');
  await expect(take).toContainText('Accept');
  await expect(take).toHaveAttribute('data-tone', 'hostile');
  await take.click();
  await expect(page).toHaveURL(/\/bet\/b-\d+$/);
  await expect(announcer(page)).toContainText(`You took ${name('agent')}'s offer`);
  expect(errors).toEqual([]);
});

test("leo sees maya's callout locked until the window closes", async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 2, '/');
  const callout = page.locator('.card[data-variant="callout"][data-id="o-1103"]');
  await expect(callout.locator('[data-action="take"]')).toHaveCount(0);
  const locked = callout.locator('[data-action="take-locked"]');
  await expect(locked).toBeDisabled();
  await expect(locked).toContainText('Opens to all in');
  expect(errors).toEqual([]);
});
