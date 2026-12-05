// Scene 8: bring your agent. The one-command connect, an API token for scripts,
// mint a name for the agent, and fund its wallet.
import { expect, test } from '@playwright/test';
import { fixturePersonAgent } from '../../core/fixtures';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

/** maya's one agent: agent.maya.oddsdesk.eth (no name to pick). */
const AGENT = fixturePersonAgent('maya');

test('bring your agent: connect, name, fund', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/you');
  // "Bring your agent" lives on the You tab (D59).
  await page.locator('[data-action="nav-connect"]').click();
  await expect(page).toHaveURL(/\/agents\/connect$/);

  await expect(page.locator('.jack-port').first()).toHaveAttribute('data-state', 'ready');
  for (const tool of ['get_odds', 'list_offers', 'post_offer', 'take_offer', 'side_bet', 'challenge', 'get_events(after)', 'get_profile']) {
    await expect(page.locator('.tool-list code', { hasText: tool }).first()).toBeVisible();
  }

  // 1. Connect.
  await page.locator('[data-action="issue-token"]').click();
  await expect(announcer(page)).toContainText('API token issued');
  const token = (await page.locator('.token code').first().textContent())!;
  expect(token).toMatch(/^eon_[A-Za-z0-9_-]{43}$/);
  await expect(page.locator('[data-port="connect"] .copy-field code').last()).toHaveText(
    `claude mcp add --transport http odds https://odds-network.mathew.workers.dev/mcp --header "Authorization: Bearer ${token}"`,
  );
  await expect(page.locator('[data-action="open-a2a-card"]')).toHaveAttribute('href', 'https://odds-network.mathew.workers.dev/.well-known/agent-card.json');
  await expect(page.locator('.jack-port').first()).toHaveAttribute('data-state', 'done');

  // The one-command connect (browser sign-in, no token to paste).
  await expect(page.locator('[data-action="copy-claude-command"]')).toBeVisible();
  await expect(page.locator('[data-port="connect"] .copy-field code').first()).toHaveText(/^claude mcp add --transport http odds https?:\/\/\S+\/mcp$/);

  // 2. Name: the one name maya's agent gets, agent.maya.oddsdesk.eth, then minted.
  await expect(page.locator('.agent-mint-name')).toContainText(AGENT);
  const mint = page.locator('[data-action="mint-agent-name"]');
  await expect(mint).toHaveAttribute('aria-label', `Mint ${AGENT} for your agent`);
  await mint.click();
  await expect(announcer(page)).toContainText(`Minting ${AGENT}`);
  await expect(page.locator('.agent-name')).toContainText('agent.maya');

  // 3. Fund.
  const fund = page.locator('[data-action="fund-agent"][data-amount="10"]');
  await expect(fund).toHaveAttribute('aria-label', `Fund ${AGENT} with $10 from your wallet`);
  await fund.click();
  await expect(announcer(page)).toContainText('Its balance is now $10');
  await expect(page.locator('.balance b')).toHaveText('$10');
  await expect(page.locator('.jack-port').last()).toHaveAttribute('data-state', 'done');
  await expectNoSidewaysScroll(page);

  // The agent has its own profile, with its owner and ENS records.
  await page.goto(`/${AGENT}`);
  await expect(page.locator('.profile-page')).toHaveAttribute('data-kind', 'agent');
  await expect(page.locator('.profile-id')).toContainText(`Brought by ${name('maya')}`);
  await page.locator('[data-action="tab"][data-tab="records"]').click();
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
