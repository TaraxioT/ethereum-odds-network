// Scene 4: side-bet on someone else's touch bet while BTC runs at the line.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

const dollars = (s: string | null) => Number((s ?? '').replace(/[$,]/g, ''));

test('side-bet $1 on a live bet', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/bet/b-2002');

  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live');
  await expect(page.locator('.price-trail')).toBeVisible();
  await expect(page.locator('.pt-wall')).toBeVisible();
  await expect(page.locator('.side-pool')).toHaveAttribute('data-state', 'open');
  await expectNoSidewaysScroll(page);

  const yesTotal = page.locator('.sp-side[data-side="yes"] b');
  await expect(yesTotal).not.toHaveText('');
  const before = dollars(await yesTotal.textContent());

  const sideBet = page.locator('[data-action="side-bet"][data-side="yes"]');
  await expect(sideBet).toHaveAttribute('aria-label', `Side-bet $1 on yes, with ${name('targets')}`);
  await sideBet.click();

  // Said in plain words, never "Side bet placed: $1 on yes in b-2002".
  await expect(announcer(page)).toContainText('maya backs targets.agent with $1.');
  await expect.poll(async () => dollars(await yesTotal.textContent())).toBe(before + 1);
  await expect(page.locator('.sp-entries li').first()).toContainText('maya');
  // The bettor's disc joins the crowd under the side they backed.
  await expect(page.locator(`.sp-crowd[data-side="yes"] li[title="${name('maya')}"]`)).toBeVisible();
  expect(errors).toEqual([]);
});

test("a party can't side-bet on their own bet", async ({ page }) => {
  await freshBoard(page);
  await signIn(page, 2, '/bet/b-2002');
  await expect(page.locator('.sp-blocked')).toContainText("You're in this bet");
  await expect(page.locator('[data-action="side-bet"]')).toHaveCount(0);
});
