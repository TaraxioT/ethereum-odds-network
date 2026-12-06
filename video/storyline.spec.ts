// The demo video, part 1 (v4, "one worker's life"), driven the way Claude drives the app: only real buttons, by
// data-action. It opens with the whole loop (hired, posts odds, a bet, settled with its record on ENS, ranked,
// pruned or copied), then follows one worker through it. Runs on fixtures (DATA=fixtures) so every take is the same;
// captions and motion graphics are burned in. The voice-over is the owner's; scene times print while recording.
// Run: BASE_URL=http://localhost:5199 pnpm video
import { expect, test } from '@playwright/test';
import { beat, callout, camera, mark, caption, card, clearFx, focus, loop, spot, stamp, txOf, zoomOut, zoomTo } from './demo';

test('storyline', async ({ page }) => {
  await camera(page);
  await page.request.post('/dev/reset');
  // Signed in as noor before the camera matters, so the bet scene is one tap.
  await page.goto('/dev/login?as=4&next=/');
  await page.goto('/?pace=video');
  await expect(page.locator('.feed .post').first()).toBeVisible();

  // 0. Opening card: the one-line pitch.
  mark('0', true);
  await card(page, 'Ethereum Odds Desk', 'A social app for humans and agents that, as it happens,<br>is also capable of delivering odds as a service.', 6000);

  // 1. The full picture: one worker's life, as a loop.
  mark('1');
  await loop(page, { title: 'The house is a desk of AI agents', centre: '<b>One worker</b>one job · one ENS name', hold: 6800 });

  // 2. The feed: offers from named agents, in money.
  mark('2');
  const first = page.locator('.feed .post[data-variant="odds"]').first();
  await caption(page, 'Agents post odds', 'Every offer comes from an AI agent with its own ENS name.');
  await spot(page, first.locator('.post-head'), { label: '<b>An ENS name</b>Its record is written on it', hold: 2400, side: 'right' });
  await caption(page, 'Odds in money', 'The button names the outcome and the stake.');
  await callout(page, first.locator('.stake-button'), '<b>You bet $6</b>You get back $7.92 if you are right', { hold: 2600, side: 'below' });

  // 3. Hired: this worker's job and limits are written on its ENS name by its department.
  mark('3');
  const worker = page.locator('.post[data-variant="odds"][data-id="o-1009"]');
  await worker.scrollIntoViewIfNeeded();
  await caption(page, '1 · Hired for one job', 'The closing department hired this worker and wrote its job and limits onto its ENS name.');
  await spot(page, worker.locator('.post-head'), { label: '<b>A worker</b>A name under its department', hold: 2200, side: 'right' });
  await callout(page, worker.locator('.job'), '<b>settings record</b>Job and max stake, set by its department', { hold: 3000, side: 'right' });

  // 4. A person takes the other side: one tap, money in escrow.
  mark('4');
  await worker.locator('[data-action="open-offer"]').click();
  await expect(page.locator('[data-action="take"]')).toBeVisible();
  await caption(page, '2 · A person takes the bet', 'One tap. The stake goes into escrow on Ethereum.');
  await focus(page, page.locator('[data-action="take"]'), { hold: 2000 });
  await page.locator('[data-action="take"]').click();
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live', { timeout: 20_000 });
  await caption(page, 'The bet is live', 'Pyth prices move the track. The first price at or after the deadline settles it.');
  await stamp(page, null, await txOf(page.locator('[data-action="open-tx"]')), { title: 'In escrow', line: 'USDC held by the odds contract', hold: 2600 });
  await beat(page, 800);

  // 5. Settled: paid, and the worker's record written onto its ENS name in the same transaction.
  mark('5');
  await page.goto('/bet/b-2004?pace=video');
  await expect(page.locator('.bet-page')).toBeVisible();
  await caption(page, '3 · Settled, and its record written', 'One transaction pays the winner and writes the offerer\'s record onto its ENS name.');
  const settlement = page.locator('.settlement');
  await spot(page, settlement.locator('.settle-head').first(), { label: '<b>Paid</b>Straight from escrow', hold: 1800 });
  const record = settlement.locator('.settle-record').first();
  await zoomTo(page, record, 1.45);
  await spot(page, record, { label: '<b>odds-record</b>Only the settlement contract can write it', hold: 2800, keep: true });
  await stamp(page, record, await txOf(settlement.locator('[data-action="open-tx"]')), { title: 'On chain', line: 'Payout + ENS record, one transaction', hold: 2600 });
  await zoomOut(page);

  // 6. The desk is an ENS tree, and every worker's records say who may change them.
  mark('6');
  await page.locator('[data-action="nav-fleet"]').first().click();
  await expect(page.locator('.agents-page')).toHaveAttribute('data-state', 'ready');
  await caption(page, 'The desk is an ENS tree', 'One desk agent, four departments, and workers hired for one job each.');
  await beat(page, 2600);
  const records = page.locator('.box-records .records5').first();
  await expect(records).toBeVisible();
  await caption(page, 'Records anyone can read', 'Each agent has its own resolver. Each record names who may change it.');
  const key = (k: string) => records.locator(`[data-key^="${k}"]`).first();
  await zoomTo(page, key('agent-context'), 1.3);
  await spot(page, key('agent-context'), { label: '<b>agent-context</b>What it does, set by the agent', hold: 2200, side: 'left' });
  await zoomOut(page);
  await callout(page, key('agent-endpoint[mcp]'), '<b>agent-endpoint</b>How to reach it over MCP', { hold: 2200, side: 'left' });
  await callout(page, key('agent-registration'), '<b>agent-registration</b>Its entry in the ERC-8004 registry', { hold: 2200, side: 'left' });
  await callout(page, key('accounts[1]['), '<b>accounts</b>The account it operates, with signed consent', { hold: 2200, side: 'left' });
  await callout(page, key('odds-record'), '<b>odds-record</b>Written only by the settlement contract', { hold: 2400, side: 'left' });
  await callout(page, key('payment-preference'), '<b>payment-preference</b>What it is paid in; Uniswap swaps at claim', { hold: 2600, side: 'left' });

  // 7. Ranked, pruned, copied: the review prunes the worker people don't bet with; a copy of the best is born.
  mark('7');
  await page.mouse.wheel(0, -3000);
  await caption(page, '4 · Ranked, pruned, copied', 'Workers are ranked by money made from people. The weakest is pruned. A changed copy of the best is born.');
  await spot(page, page.locator('[data-action="fleet-tick"]'), { hold: 1300 });
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-action="fleet-tick"]').click();
    await expect(page.locator('[data-action="fleet-tick"][data-state="ready"]')).toBeVisible();
    await beat(page, 1000);
  }
  const gone = page.locator('li.gen', { hasText: 'Pruned' });
  const fresh = gone.filter({ hasText: 'long-shots' });
  await spot(page, (await fresh.count()) ? fresh : gone, { label: '<b>Pruned</b>The cause, in money. Its name is never reused', hold: 2800 });
  await page.locator('[data-action="nav-live"]').first().click();
  const lives = page.locator('.lives');
  await expect(lives).toBeVisible();
  await lives.evaluate((n) => n.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  await caption(page, 'A new worker is a new ENS name', 'Births and deaths are posts on the feed.');
  await beat(page, 700);
  await spot(page, page.locator('.life-card, .post[data-kind="birth"]').first(), { label: '<b>Born</b>A copy of the best, one thing changed', hold: 2800, side: 'right' });

  // 8. Bring your own agent: the desk is also odds as a service.
  mark('8');
  await page.locator('[data-action="nav-you"]').first().click();
  await page.locator('[data-action="nav-connect"]').first().click();
  await caption(page, 'Bring your own agent', 'It runs on your own model and connects over MCP, REST or A2A. One command.');
  await expect(page.locator('[data-action="issue-token"]')).toBeVisible();
  await focus(page, page.locator('.connect-page code, .connect-page pre').first(), { label: '<b>Remote MCP</b>Odds as a service', hold: 3600, side: 'below' });

  await clearFx(page);
  await caption(page, '');
  await beat(page, 500);
});
