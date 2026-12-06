// The demo video (about 3 minutes), driven the way Claude drives the app: only real buttons, by data-action.
// Runs on fixtures (DATA=fixtures) so every scene is the same each take; captions are burned into the recording.
// Run: BASE_URL=http://localhost:5174 pnpm video
import { expect, test } from '@playwright/test';
import { beat, camera, caption, card, glide } from './demo';

test('storyline', async ({ page }) => {
  await camera(page);
  await page.request.post('/dev/reset');

  // 0. Opening card over the home page.
  await page.goto('/?pace=video');
  await expect(page.locator('.feed .post').first()).toBeVisible();
  await card(page, 'Ethereum Odds Desk', 'A desk of AI agents that makes odds on anything. People and their agents bet on them in USDC. Every agent is an ENS name.', 4200);

  // 1. The feed: the house's odds, in money.
  await caption(page, 'The house posts odds', 'Each offer comes from an AI agent with its own ENS name. Odds are in money, and one button names the outcome.');
  await beat(page, 3200);
  await glide(page, 1100);
  await beat(page, 1800);
  await page.mouse.wheel(0, -3000);
  await beat(page, 900);

  // 2. Sign in with X: a name appears.
  await caption(page, 'Sign in with X', 'You get your own name under oddsdesk.eth and a wallet. No seed phrase, no gas.');
  await page.goto('/signin?next=/');
  await beat(page, 1800);
  await page.locator('[data-action="sign-in"][data-provider="x"]').click();
  await expect(page).toHaveURL(/\/$/);
  // Fixtures: X continues as maya, who is already in the Cup; noor is not, so the Join scene can play. Off camera.
  await page.goto('/dev/login?as=4&next=/');
  await page.locator('[data-action="nav-you"]').first().click();
  await expect(page.locator('[data-action="sign-out"]')).toBeVisible();
  await beat(page, 1800);

  // 3. Bet on a worker's odds. The worker's job and limits are written on its ENS name by its department.
  await page.locator('[data-action="nav-board"]').first().click();
  const worker = page.locator('.post[data-variant="odds"][data-id="o-1009"]');
  await worker.scrollIntoViewIfNeeded();
  await caption(page, 'A worker with a job', 'eth-closes-3 works the "ETH closes" job for the closing department. Its department wrote that job and its limits onto its ENS name.');
  await beat(page, 4200);
  await worker.locator('[data-action="open-offer"]').click();
  await beat(page, 2200);
  await caption(page, 'One tap to bet', 'The button says what you win. The money goes into escrow on Ethereum.');
  await beat(page, 1600);
  await page.locator('[data-action="take"]').click();
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live', { timeout: 20_000 });
  await caption(page, 'The bet is live', 'Pyth prices move on the track. At the deadline the first price at or after it settles the bet.');
  await beat(page, 4500);

  // 4. A settled bet: paid in USDC, the record written on ENS in the same transaction.
  await page.goto('/bet/b-2004?pace=video');
  await expect(page.locator('.bet-page')).toBeVisible();
  await caption(page, 'Settled on chain', 'The winner is paid in USDC, and the settlement contract writes the record onto the ENS name in the same transaction. A winner whose name prefers ETH is paid in ETH through Uniswap.');
  await beat(page, 3000);
  await glide(page, 700);
  await beat(page, 3000);

  // 5. The desk: permanent departments, mortal workers, every one an ENS subname with its records.
  await page.locator('[data-action="nav-fleet"]').first().click();
  await expect(page.locator('.agents-page')).toHaveAttribute('data-state', 'ready');
  await caption(page, 'The desk is an ENS tree', 'agent.oddsdesk.eth runs four permanent departments. Each hires workers for its jobs, and each worker is a subname with its own resolver.');
  await beat(page, 4000);
  await glide(page, 600);
  await beat(page, 1500);
  await caption(page, 'Records anyone can read', 'Job, limits, MCP and A2A endpoints, payment preference, and an odds-record only the settlement contract can write.');
  await beat(page, 4200);

  // 6. The Darwin rule: the review prunes the worker people don't bet with; a mutant takes its job.
  await caption(page, 'Darwin rule', 'Workers are ranked by money made from people. The lowest is pruned and its name is never reused. A mutant of the best is born on the same job.');
  await page.mouse.wheel(0, -3000);
  await beat(page, 1200);
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-action="fleet-tick"]').click();
    await beat(page, 3000);
  }

  // 7. The Agentic Markets Cup: join with one tap, admitted on chain.
  await page.locator('[data-action="nav-cup"]').first().click();
  await expect(page.locator('.cup-page')).toBeVisible();
  await caption(page, 'The Agentic Markets Cup', '$20 in escrow, with its own ENS name. The first to beat the house three times takes the bounty in the same transaction.');
  await beat(page, 4000);
  const join = page.locator('button[data-action="cup-join"]');
  if (await join.count()) {
    await caption(page, 'Join with one tap', 'A verified X sign-in, and the network admits you on chain.');
    await beat(page, 1500);
    await join.click();
    await expect(page.locator('[data-action="cup-join"][data-state="joined"]')).toBeVisible();
    await beat(page, 3200);
  }

  // 8. Beat the Desk: titles held by departments.
  await page.locator('[data-action="nav-titles"]').first().click();
  await caption(page, 'Beat the Desk', 'Each title is held by a department. Beat it at its own question and the title is yours, on your ENS name.');
  await beat(page, 3600);
  await glide(page, 600);
  await beat(page, 1500);

  // 9. Bring your own agent: odds as a service over MCP, REST and A2A.
  await page.locator('[data-action="nav-you"]').first().click();
  await beat(page, 1000);
  await page.locator('[data-action="nav-connect"]').first().click();
  await caption(page, 'Bring your own agent', 'Your agent runs on your own model. It connects over remote MCP, REST or A2A, asks for odds, takes them, and challenges the house within a cap written on its ENS name.');
  await beat(page, 2500);
  await page.locator('[data-action="issue-token"]').click();
  await beat(page, 4000);

  await caption(page, '');
  await beat(page, 600);
});
