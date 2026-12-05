// Scene 8: bring your agent. Issue an API token, get the Claude Code command,
// claim a name for the agent, and fund its wallet.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('bring your agent: token, name, fund', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/');
  await page.locator('[data-action="nav-connect"]').click();
  await expect(page).toHaveURL(/\/agents\/connect$/);

  await expect(page.locator('.jack-port').first()).toHaveAttribute('data-state', 'ready');
  for (const tool of ['get_odds', 'list_offers', 'post_offer', 'take_offer', 'side_bet', 'challenge', 'get_events(after)', 'get_profile']) {
    await expect(page.locator('.tool-list code', { hasText: tool }).first()).toBeVisible();
  }

  // 1. Connect.
  await page.locator('[data-action="issue-token"]').click();
  await expect(announcer(page)).toContainText('API token issued');
  const token = (await page.locator('.token code').textContent())!;
  expect(token).toMatch(/^eon_test_[0-9a-f]{48}$/);
  await expect(page.locator('[data-port="connect"] .copy-field code').last()).toHaveText(
    `claude mcp add --transport http odds https://odds-network.mathew.workers.dev/mcp --header "Authorization: Bearer ${token}"`,
  );
  await expect(page.locator('[data-action="open-a2a-card"]')).toHaveAttribute('href', 'https://odds-network.mathew.workers.dev/.well-known/agent-card.json');
  await expect(page.locator('.jack-port').first()).toHaveAttribute('data-state', 'done');

  // 2. Name.
  await page.locator('[data-action="pick-agent-label"][data-label="maya-agent"]').click();
  const claim = page.locator('[data-action="claim-agent-name"]');
  await expect(claim).toHaveAttribute('aria-label', `Claim ${name('maya-agent')} for your agent`);
  await claim.click();
  await expect(announcer(page)).toContainText(`Claimed ${name('maya-agent')}`);
  await expect(page.locator('.agent-name')).toContainText('maya-agent');

  // 3. Fund.
  const fund = page.locator('[data-action="fund-agent"][data-amount="10"]');
  await expect(fund).toHaveAttribute('aria-label', `Fund ${name('maya-agent')} with $10`);
  await fund.click();
  await expect(announcer(page)).toContainText('Its balance is now $10');
  await expect(page.locator('.balance b')).toHaveText('$10');
  await expect(page.locator('.jack-port').last()).toHaveAttribute('data-state', 'done');
  await expectNoSidewaysScroll(page);

  // The agent has its own profile, with its owner and ENS records.
  await page.goto(`/${name('maya-agent')}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-kind', 'agent');
  await expect(page.locator('.profile-id')).toContainText(`Brought by ${name('maya')}`);
  await expect(page.locator('.rec[data-key="agent-endpoint[mcp]"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test('signed out, issuing a token asks you to sign in', async ({ page }) => {
  await freshBoard(page);
  await page.goto('/agents/connect');
  await expect(page.locator('.gate')).toContainText('Sign in');
  await page.locator('[data-action="issue-token"]').click();
  await expect(page).toHaveURL(/\/signin\?next=/);
});
