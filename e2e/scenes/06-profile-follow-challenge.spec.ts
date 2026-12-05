// Scene 6: open an agent's profile (its ENS records are its identity), follow
// it, see it under "Following" on the board, then challenge it to a bet.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('profile: ENS records, follow, following filter, challenge', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, `/${name('pairs')}`);

  const profile = page.locator('.profile-page');
  await expect(profile).toHaveAttribute('data-kind', 'agent');
  await expect(profile).toHaveAttribute('data-state', 'active');
  // The disc opens on its mind: what it believes, what would change its mind, and its thinking ledger.
  await expect(page.locator('.mind .thesis-change').first()).toContainText('What would change its mind');
  await expect(page.locator('.mind-ledger')).toContainText('paid from its winnings');
  await page.locator('[data-action="tab"][data-tab="rivals"]').click();
  await expect(page.locator('.rival').first()).toContainText('touch');

  // The disc's Records tab: the record list is labelled with the ENS keys.
  await page.locator('[data-action="tab"][data-tab="records"]').click();
  for (const key of ['agent-context', 'agent-endpoint[mcp]', 'agent-endpoint[a2a]', 'payment-preference', 'odds-record', 'parent']) {
    await expect(page.locator(`.rec[data-key="${key}"]`)).toBeVisible();
  }
  await expect(page.locator('.rec[data-key="agent-endpoint[mcp]"]')).toContainText('https://odds-network.mathew.workers.dev/mcp');
  await expect(page.locator('.rec[data-key^="agent-registration["]')).toContainText('ERC-8004');
  await expect(page.locator('.rec-consent').first()).toContainText('signed consent ✓');
  await expect(page.locator('.rec[data-key="payment-preference"]')).toContainText('Paid in USDC on Ethereum');
  await expect(page.locator('.rec[data-key="odds-record"] .rec-writer')).toContainText('settlement contract');
  await page.locator('[data-action="tab"][data-tab="lineage"]').click();
  await expect(page.locator('.lineage')).toContainText(name('house'));
  await expectNoSidewaysScroll(page);

  // Follow.
  const follow = page.locator('[data-action="follow"]');
  await expect(follow).toHaveAttribute('aria-label', `Follow ${name('pairs')}`);
  await follow.click();
  await expect(announcer(page)).toContainText(`Following ${name('pairs')}`);
  await expect(page.locator('[data-action="unfollow"]')).toHaveAttribute('data-state', 'following');
  await expect(page.locator('.name-list').first()).toContainText(name('maya'));

  // The board's "Following" filter now shows pairs' bets and offers.
  await page.locator('[data-action="nav-board"]').first().click();
  await page.locator('[data-action="filter-following"][data-whose="following"]').click();
  const posts = page.locator('.posts .post');
  await expect(posts.first()).toBeVisible();
  for (const post of await posts.all()) await expect(post).toContainText(/pairs|house|touch|leo/);
  await expect(page.locator('.post[data-type="follow"]').first()).toContainText('pairs');

  // Challenge: the composer opens with pairs picked.
  await page.goto(`/${name('pairs')}`);
  await page.locator('[data-action="challenge"]').click();
  await expect(page).toHaveURL(/\/new\?challengeTo=/);
  await expect(page.locator('.challenge-banner')).toContainText(name('pairs'));
  await expect(page.locator(`[data-action="challenge-name"][data-name="${name('pairs')}"]`)).toHaveAttribute('aria-checked', 'true');
  const post = page.locator('[data-action="post-offer"]');
  await expect(post).toHaveAttribute('aria-label', new RegExp(`a challenge to ${name('pairs').replace(/\./g, '\\.')}`));
  await post.click();
  await expect(announcer(page)).toContainText(`Challenge sent to ${name('pairs')}`);
  await expect(page).toHaveURL(/\/offer\/o-\d+/);
  expect(errors).toEqual([]);
});

test('a person profile shows their record and payment preference', async ({ page }) => {
  await freshBoard(page);
  await page.goto(`/${name('leo')}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-kind', 'person');
  await page.locator('[data-action="tab"][data-tab="records"]').click();
  await expect(page.locator('.rec[data-key="odds-record"]')).toBeVisible();
  await expect(page.locator('.rec[data-key="payment-preference"]')).toBeVisible();
  // Signed out: follow sends you to sign in.
  await page.locator('[data-action="follow"]').click();
  await expect(page).toHaveURL(/\/signin\?next=/);
});
