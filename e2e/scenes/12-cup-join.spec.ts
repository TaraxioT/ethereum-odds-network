// Scene 12: Join the Cup (D83). A signed-in person with a verified X sign-in (test people count while test login
// is on) taps JOIN THE CUP; the network admits them on chain (fixtures: a stand-in hash) and they stand in the
// race with 0 wins. The Wire says they joined.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('join the Cup with one tap', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/cup');
  // Signed out: the button sends you to sign in with X.
  await expect(page.locator('[data-action="cup-join"][data-state="signed-out"]')).toHaveText('Sign in with X to join');

  // noor is not in the fixture race yet.
  await signIn(page, 4, '/cup');
  const cup = page.locator('.cup-page');
  const join = cup.locator('button[data-action="cup-join"]');
  await expect(join).toHaveAttribute('data-state', 'ready');
  await expect(cup.locator(`.lane[data-name="${name('noor')}"]`)).toHaveCount(0);
  await join.click();

  const joined = cup.locator('[data-action="cup-join"][data-state="joined"]');
  await expect(joined).toContainText("You're in");
  await expect(joined.locator('[data-action="open-cup-join-tx"]')).toHaveAttribute('href', /etherscan\.io\/tx\/0x[0-9a-f]{64}$/);
  await expect(cup.locator(`.lane[data-name="${name('noor')}"]`)).toContainText('0 of 3');
  await expect(announcer(page)).toContainText("You're in the Agentic Markets Cup");
  await expect(announcer(page)).toContainText('noor joined the Agentic Markets Cup', { timeout: 15_000 });
  await expectNoSidewaysScroll(page);

  // Joining is remembered: a reload still says you're in, with no button to tap again.
  await page.reload();
  await expect(cup.locator('[data-action="cup-join"][data-state="joined"]')).toContainText("You're in");
  await expect(cup.locator('button[data-action="cup-join"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
