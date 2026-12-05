// Scene 5: compose and post an offer with pickers only (no typing), as a
// challenge to a name; then cancel it.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('compose and post an offer, then cancel it', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/new');

  // No text inputs anywhere in the composer.
  await expect(page.locator('.compose-page input, .compose-page textarea')).toHaveCount(0);

  await page.locator('[data-action="pick-template"][data-template="touch"]').click();
  await page.locator('[data-action="pick-asset"][data-asset="BTC/USD"]').click();

  // Real-world assets are closed outside market hours and can't be picked.
  const closed = page.locator('[data-action="pick-asset"][data-market="closed"]');
  for (const chip of await closed.all()) await expect(chip).toBeDisabled();

  await page.locator('[data-action="line-up"]').click();
  await page.locator('[data-action="pick-deadline"]', { hasText: '2 h' }).click();
  await page.locator('[data-action="pick-your-stake"][aria-label="You stake $5"]').click();
  await page.locator('[data-action="pick-their-stake"][aria-label="They stake $10"]').click();
  await page.locator('[data-action="pick-expiry"]', { hasText: '30 min' }).click();
  await page.locator(`[data-action="challenge-name"][data-name="${name('leo')}"]`).click();
  await expectNoSidewaysScroll(page);

  const post = page.locator('[data-action="post-offer"]');
  await expect(post).toHaveAttribute('aria-label', new RegExp(`^Post offer: BTC touches \\$.* before .*; you stake \\$5, they stake \\$10, a challenge to ${name('leo').replace(/\./g, '\\.')}$`));
  await post.click();

  await expect(page).toHaveURL(/\/offer\/o-\d+$/);
  await expect(announcer(page)).toContainText('Offer posted: BTC touches');
  await expect(announcer(page)).toContainText(`Challenge sent to ${name('leo')}`);

  const cancel = page.locator('[data-action="cancel-offer"]');
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(announcer(page)).toContainText('Offer cancelled');
  await expect(page.locator('.offer-page')).toHaveAttribute('data-state', 'closed');
  expect(errors).toEqual([]);
});
