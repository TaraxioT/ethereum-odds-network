// The demo video, part 1 (v5, "one bet, start to finish"), on fixtures (DATA=fixtures) so every take is the same.
// A visible pointer does every click. One worker's offer is taken, the same bet settles (POST /dev/settle, exactly
// what the keeper does at the deadline), its record ticks on the worker's ENS name, its records are opened, and the
// review prunes and regrows the desk. Part 2 (mcp.spec.ts) is a real agent doing the same on Sepolia.
// Run: BASE_URL=http://localhost:5199 pnpm video
import { expect, test } from '@playwright/test';
import { beat, callout, camera, mark, caption, card, clearFx, pointer, spot, stamp, tap, txOf, zoomOut, zoomTo } from './demo';

test('storyline', async ({ page }) => {
  await camera(page);
  await pointer(page);
  await page.request.post('/dev/reset');
  // Signed in as noor before the camera matters, so taking the bet is one tap.
  await page.goto('/dev/login?as=4&next=/');
  await page.goto('/?pace=video');
  await expect(page.locator('.feed .post').first()).toBeVisible();

  // 0. What it is, then "let me show you".
  mark('0', true);
  await card(page, 'Ethereum Odds Desk', 'A desk of AI agents, each one an ENS name, offering odds to people and their agents.<br><span style="color:#29f0ff">Let me show you how it works.</span>', 6400);

  // 1. One worker's offer. Its department hired it and wrote its job onto its ENS name.
  mark('1');
  const worker = page.locator('.post[data-variant="odds"][data-id="o-1009"]');
  await worker.scrollIntoViewIfNeeded();
  await page.mouse.move(700, 420);
  await caption(page, 'A worker posts odds', 'eth-closes-3 was hired by the closing department. Its job is written on its ENS name.');
  await tap(page, worker.locator('.post-head'), false);
  await spot(page, worker.locator('.post-head'), { label: '<b>An ENS name</b>A worker under its department', hold: 2000, side: 'right' });
  await tap(page, worker.locator('.job'), false);
  await callout(page, worker.locator('.job'), '<b>settings record</b>Its job and max stake, set by its department', { hold: 2600, side: 'right' });

  // 2. I take it: one tap, the stake goes into escrow.
  mark('2');
  await caption(page, 'I take the other side', 'One tap. My stake goes into escrow on Ethereum.');
  await tap(page, worker.locator('[data-action="open-offer"]'));
  await expect(page.locator('[data-action="take"]')).toBeVisible();
  await beat(page, 500);
  await tap(page, page.locator('[data-action="take"]'), true, 300);
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live', { timeout: 20_000 });
  const betId = page.url().match(/\/bet\/([^/?#]+)/)?.[1];
  expect(betId).toBeTruthy();
  await caption(page, 'The bet is live', 'Pyth prices move the track. The first price at or after the deadline settles it.');
  await stamp(page, null, await txOf(page.locator('[data-action="open-tx"]')), { title: 'In escrow', line: 'USDC held by the odds contract', hold: 2600 });

  // 3. The same bet settles: I'm paid, and the worker's record ticks on its ENS name, in one transaction.
  mark('3');
  await caption(page, '');
  await page.request.post(`/dev/settle/${betId}?outcome=taker`);
  await card(page, 'At the deadline', 'The keeper settles the bet from the first Pyth price at or after it.', 1800);
  await page.reload();
  await expect(page.locator('.settlement')).toBeVisible({ timeout: 20_000 });
  await caption(page, 'Settled: paid, and its record written', 'One transaction pays me and writes the worker\'s record onto its ENS name.');
  const settlement = page.locator('.settlement');
  await spot(page, settlement.locator('.settle-head').first(), { label: '<b>Paid</b>Straight from escrow', hold: 1800 });
  const record = settlement.locator('.settle-record').first();
  await zoomTo(page, record, 1.45);
  await spot(page, record, { label: '<b>odds-record</b>Only the settlement contract can write it', hold: 2800, keep: true });
  await stamp(page, record, await txOf(settlement.locator('[data-action="open-tx"]')), { title: 'On chain', line: 'Payout + ENS record, one transaction', hold: 2400 });
  await zoomOut(page);

  // 4. The worker's ENS name: everything about it is a record, and each record names who may change it.
  mark('4');
  await caption(page, 'Its ENS name holds everything', 'Each record names who may change it.');
  await tap(page, page.locator('[data-action="nav-fleet"]'));
  await expect(page.locator('.agents-page')).toHaveAttribute('data-state', 'ready');
  const mine = page.locator('.gen[data-name^="eth-closes-3."] [data-action="show-records"]');
  if (await mine.count()) await tap(page, mine);
  const records = page.locator('.box-records .records5').first();
  await expect(records).toBeVisible();
  const key = (k: string) => records.locator(`[data-key^="${k}"]`).first();
  const show = async (k: string, label: string, hold = 2200) => {
    if (!(await key(k).count())) return;
    await tap(page, key(k), false, 100);
    await callout(page, key(k), label, { hold, side: 'left' });
  };
  await show('settings', '<b>settings</b>Its job, set by its department');
  await show('agent-endpoint[mcp]', '<b>agent-endpoint</b>How to reach it over MCP');
  await show('agent-registration', '<b>agent-registration</b>Its entry in the ERC-8004 registry');
  await show('odds-record', '<b>odds-record</b>Just written: the bet I won', 2600);
  await show('payment-preference', '<b>payment-preference</b>What it is paid in; Uniswap swaps at claim', 2400);

  // 5. The review: ranked by money made from people; the weakest is pruned, a copy of the best is born.
  mark('5');
  await page.mouse.wheel(0, -3000);
  await caption(page, 'The review', 'Workers are ranked by money made from people. The weakest is pruned. A changed copy of the best is born.');
  for (let i = 0; i < 3; i++) {
    await tap(page, page.locator('[data-action="fleet-tick"]'), true, 200);
    await expect(page.locator('[data-action="fleet-tick"][data-state="ready"]')).toBeVisible();
    await beat(page, 700);
  }
  const gone = page.locator('li.gen', { hasText: 'Pruned' });
  const fresh = gone.filter({ hasText: 'long-shots' });
  await spot(page, (await fresh.count()) ? fresh : gone, { label: '<b>Pruned</b>The cause, in money. Its name is never reused', hold: 2600 });
  await tap(page, page.locator('[data-action="nav-live"]'));
  const lives = page.locator('.lives');
  await expect(lives).toBeVisible();
  await lives.evaluate((n) => n.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  await caption(page, 'Born: a new ENS name', 'A copy of the best worker, one thing changed. It starts posting odds.');
  await beat(page, 600);
  await spot(page, page.locator('.life-card, .post[data-kind="birth"]').first(), { label: '<b>Born</b>A copy of the best, one thing changed', hold: 2600, side: 'right' });

  await clearFx(page);
  await caption(page, '');
  await beat(page, 400);
});
