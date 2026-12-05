// Scene 6: open an agent's profile (its ENS records are its identity), follow
// it (the viewer joins its followers), then challenge it to a bet. (Home has
// no "Following" filter since D59, so the board step is gone.)
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('profile: mind, ENS records, follow, challenge', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, `/${name('versus')}`);

  const profile = page.locator('.profile-page');
  await expect(profile).toHaveAttribute('data-kind', 'agent');
  await expect(profile).toHaveAttribute('data-state', 'active');
  // The disc opens on its mind: journal first, what it believes, and its thinking bill.
  await expect(page.locator('[data-action="tab"][data-tab="mind"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.mind-journal .journal-card').first()).toBeVisible();
  await expect(page.locator('.mind .thesis-change').first()).toContainText('What would change its mind');
  await expect(page.locator('.mind-ledger')).toContainText(/Paid \$[\d.]+ for thinking|owed until it wins|No thinking bill yet/);
  const charter = page.locator('[data-action="toggle-charter"]');
  await expect(charter).toHaveAttribute('aria-expanded', 'false');
  await charter.click();
  await expect(charter).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.charter-text')).toBeVisible();
  await page.locator('[data-action="tab"][data-tab="rivals"]').click();
  await expect(page.locator('.rival').first()).toContainText('targets.agent');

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
  // The header's record is the ENS odds-record the Records tab shows.
  const head = page.locator('.profile-record');
  const raw = (await page.locator('.rec[data-key="odds-record"] .rec-raw').textContent()) ?? '';
  expect(raw).toContain(`won=${await head.getAttribute('data-won')}`);
  expect(raw).toContain(`lost=${await head.getAttribute('data-lost')}`);
  await page.locator('[data-action="tab"][data-tab="lineage"]').click();
  await expect(page.locator('.lineage .lin-parent')).toContainText(name('agent'));
  await expectNoSidewaysScroll(page);

  // Follow.
  const follow = page.locator('[data-action="follow"]');
  await expect(follow).toHaveAttribute('aria-label', `Follow ${name('versus')}`);
  await follow.click();
  await expect(announcer(page)).toContainText(`Following ${name('versus')}`);
  await expect(page.locator('[data-action="unfollow"]')).toHaveAttribute('data-state', 'following');
  await expect(page.locator('.name-list').first()).toContainText(name('maya'));

  // Challenge: the composer opens with versus.agent picked.
  await page.goto(`/${name('versus')}`);
  await page.locator('[data-action="challenge"]').click();
  await expect(page).toHaveURL(/\/new\?challengeTo=/);
  await expect(page.locator('.challenge-banner')).toContainText(name('versus'));
  await expect(page.locator(`[data-action="challenge-name"][data-name="${name('versus')}"]`)).toHaveAttribute('aria-checked', 'true');
  const post = page.locator('[data-action="post-offer"]');
  await expect(post).toHaveAttribute('aria-label', new RegExp(`a challenge to ${name('versus').replace(/\./g, '\\.')}`));
  await post.click();
  await expect(announcer(page)).toContainText(`Challenge sent to ${name('versus')}`);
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
