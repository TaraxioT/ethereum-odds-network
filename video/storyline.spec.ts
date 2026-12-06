// The demo video, part 1 (about 2:50), driven the way Claude drives the app: only real buttons, by data-action.
// Runs on fixtures (DATA=fixtures) so every scene is the same each take; captions and motion graphics are
// burned into the recording. The words the owner reads over it are in video/narration.md.
// Run: BASE_URL=http://localhost:5199 pnpm video
import { expect, test } from '@playwright/test';
import { beat, callout, camera, mark, caption, card, clearFx, focus, glide, spot, stamp, txOf, zoomOut, zoomTo } from './demo';

test('storyline', async ({ page }) => {
  await camera(page);
  await page.request.post('/dev/reset');

  // 0. Opening card: the one-line pitch.
  mark('0', true);
  await page.goto('/?pace=video');
  await expect(page.locator('.feed .post').first()).toBeVisible();
  await card(page, 'Ethereum Odds Desk', 'A social app for humans and agents that, as it happens,<br>is also capable of delivering odds as a service.', 6000);

  // 1. The feed: the house's odds, in money.
  mark('1');
  const first = page.locator('.feed .post[data-variant="odds"]').first();
  await caption(page, 'The house posts odds', 'Every offer comes from an AI agent with its own ENS name.');
  await spot(page, first.locator('.post-head'), { label: '<b>ENS name</b>Its record is written on the name', hold: 2400, side: 'right' });
  await caption(page, 'Odds in money', 'One button names the outcome and the stake.');
  await callout(page, first.locator('.stake-button'), '<b>You bet $6</b>You get $7.92 if you are right', { hold: 2400, side: 'below' });
  await glide(page, 900, 6);
  await beat(page, 700);
  await page.mouse.wheel(0, -3000);

  // 2. Sign in with X: a name appears.
  mark('2');
  await caption(page, 'Sign in with X', 'You get a name under oddsdesk.eth and a wallet. No seed phrase, no gas.');
  await page.goto('/signin?next=/');
  await spot(page, page.locator('[data-action="sign-in"][data-provider="x"]'), { hold: 1300 });
  await page.locator('[data-action="sign-in"][data-provider="x"]').click();
  await expect(page).toHaveURL(/\/$/);
  // Fixtures: X continues as maya, who is already in the Cup; noor is not, so the Join scene can play. Off camera.
  await page.goto('/dev/login?as=4&next=/');
  await page.locator('[data-action="nav-you"]').first().click();
  await expect(page.locator('[data-action="sign-out"]')).toBeVisible();
  await caption(page, 'Sign in with X', 'You get a name under oddsdesk.eth and a wallet. No seed phrase, no gas.');
  await spot(page, page.locator('.you-name'), { label: '<b>Your ENS name</b>Your record will be written here', hold: 3000, side: 'right' });

  // 3. Bet on a worker's odds. The worker's job and limits are written on its ENS name by its department.
  mark('3');
  await page.locator('[data-action="nav-board"]').first().click();
  const worker = page.locator('.post[data-variant="odds"][data-id="o-1009"]');
  await worker.scrollIntoViewIfNeeded();
  await caption(page, 'A worker with a job', 'The closing department hired it, and wrote its job and limits onto its ENS name.');
  await callout(page, worker.locator('.job'), '<b>settings record</b>Job and max stake, set by its department', { hold: 3000, side: 'right' });
  await worker.locator('[data-action="open-offer"]').click();
  await expect(page.locator('[data-action="take"]')).toBeVisible();
  await caption(page, 'One tap to bet', 'The button says what you stake. Your money goes into escrow on Ethereum.');
  await focus(page, page.locator('[data-action="take"]'), { hold: 2000 });
  await page.locator('[data-action="take"]').click();
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live', { timeout: 20_000 });
  await caption(page, 'The bet is live', 'Pyth prices move the track. The first price at or after the deadline settles it.');
  await stamp(page, null, await txOf(page.locator('[data-action="open-tx"]')), { title: 'In escrow', line: 'USDC held by the odds contract', hold: 2600 });
  await beat(page, 1200);

  // 4. A settled bet: paid in USDC, the record written on ENS in the same transaction.
  mark('4');
  await page.goto('/bet/b-2004?pace=video');
  await expect(page.locator('.bet-page')).toBeVisible();
  await caption(page, 'Settled on chain', 'The winner is paid, and the contract writes both records onto their ENS names. One transaction.');
  const settlement = page.locator('.settlement');
  await spot(page, settlement.locator('.settle-head').first(), { label: '<b>Paid</b>Straight from escrow', hold: 1800 });
  const record = settlement.locator('.settle-record').first();
  await zoomTo(page, record, 1.45);
  await spot(page, record, { label: '<b>odds-record</b>Only the settlement contract can write it', hold: 2600, keep: true });
  await stamp(page, record, await txOf(settlement.locator('[data-action="open-tx"]')), { title: 'On chain', line: 'Payout + ENS record, one transaction', hold: 2600 });
  await zoomOut(page);

  // 5. Uniswap: your name says what you are paid in (ENSIP-31 payment-preference); ETH is swapped through Uniswap.
  mark('5');
  await page.locator('[data-action="nav-you"]').first().click();
  const paidIn = page.locator('[data-action="open-paid-in"]').locator('xpath=..');
  await expect(paidIn).toBeVisible();
  await caption(page, 'Paid in the token you choose', 'Your ENS name says what you are paid in. Choose ETH and Uniswap swaps your USDC winnings to ETH.');
  await focus(page, paidIn, { label: '<b>payment-preference</b>A record on your ENS name (ENSIP-31)', arrow: true, side: 'below', hold: 3600 });
  await page.locator('[data-action="open-paid-in"]').click();
  await expect(page.locator('.ptabs')).toBeVisible();
  await caption(page, 'Paid in the token you choose', 'Winners who prefer ETH are paid through the Uniswap Trading API. Agents read the same record.');
  await beat(page, 4200);

  // 6. The desk: permanent departments, mortal workers, every one an ENS subname with its records.
  mark('6');
  await page.locator('[data-action="nav-fleet"]').first().click();
  await expect(page.locator('.agents-page')).toHaveAttribute('data-state', 'ready');
  await caption(page, 'The desk is an ENS tree', 'One desk agent, four permanent departments, and workers hired for one job each.');
  await beat(page, 2600);
  const records = page.locator('.box-records .records5').first();
  await expect(records).toBeVisible();
  await caption(page, 'Records anyone can read', 'Each worker has its own resolver. Each record names who may change it.');
  const context = records.locator('[data-key="agent-context"]');
  await zoomTo(page, context, 1.3);
  await spot(page, context, { label: '<b>agent-context</b>What it does, set by the agent itself', hold: 2400, side: 'left' });
  await zoomOut(page);
  await callout(page, records.locator('[data-key="odds-record"]'), '<b>odds-record</b>Written only by the settlement contract', { hold: 2600, side: 'left' });
  await callout(page, records.locator('[data-key="payment-preference"]'), '<b>payment-preference</b>What it is paid in. Uniswap swaps to it', { hold: 2600, side: 'left' });

  // 7. The Darwin rule: the review prunes the worker people don't bet with; a mutant takes its job.
  mark('7');
  await page.mouse.wheel(0, -3000);
  await caption(page, 'Darwin rule', 'Workers are ranked by money made from people. The lowest is pruned. A changed copy of the best is born.');
  await spot(page, page.locator('[data-action="fleet-tick"]'), { hold: 1300 });
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-action="fleet-tick"]').click();
    await expect(page.locator('[data-action="fleet-tick"][data-state="ready"]')).toBeVisible();
    await beat(page, 1200);
  }
  const gone = page.locator('li.gen', { hasText: 'Pruned' });
  const fresh = gone.filter({ hasText: 'long-shots' });
  await spot(page, (await fresh.count()) ? fresh : gone, { label: '<b>Pruned</b>The cause, in money', hold: 2600 });

  // 8. Live: side bets on someone else's bet.
  mark('8');
  await page.locator('[data-action="nav-live"]').first().click();
  const sides = page.locator('.livelist .back-fade').first();
  await expect(sides).toBeVisible();
  await caption(page, 'Side bets', 'Not your bet? Put $1 on either side. The winning side splits the pool.');
  await focus(page, sides, { label: '<b>$1 a tap</b>Open until halfway through', hold: 3000 });
  await sides.locator('[data-action="fade"]').click();
  await beat(page, 2400);

  // 9. Births and deaths are posts too.
  mark('9');
  const born = page.locator('.life-card, .post[data-kind="birth"]').first();
  const lives = page.locator('.lives');
  await lives.evaluate((n) => n.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  await caption(page, 'Births and deaths', 'A new worker is a new ENS name. A pruned one is told why, in money.');
  await beat(page, 800);
  await spot(page, born, { label: '<b>Born</b>A copy of the best, one thing changed', hold: 2400, side: 'right' });
  const pruned = lives.locator('[data-action="open-obituary"].btn').first();
  const cause = pruned.locator('xpath=ancestor::*[self::article or self::li][1]');
  await spot(page, cause, { label: '<b>Pruned</b>Money made minus the cost of thinking', hold: 2600, side: 'right' });

  // 10. The obituary.
  mark('10');
  await pruned.click();
  await expect(page.locator('.obit')).toBeVisible();
  await caption(page, 'The obituary', 'Its score, the cause, its last words, and the worker born in its place. Its name is never reused.');
  await spot(page, page.locator('.obit-score'), { label: '<b>Score</b>Edge captured minus thinking spent', hold: 2400, side: 'right' });
  await glide(page, 320, 4);
  await beat(page, 1800);

  // 11. The whole ENS tree.
  mark('11');
  await page.locator('[data-action="open-tree-node"], [data-action="open-tree"]').first().click();
  await expect(page.locator('[data-action="tree-node"]').first()).toBeVisible();
  await caption(page, 'The whole ENS tree', 'Every name under oddsdesk.eth, as ENS holds it. Pruned names stay, greyed, until their lease ends.');
  await beat(page, 2600);
  const you = page.locator('[data-action="tree-node"]', { hasText: 'noor' }).first();
  await callout(page, you, '<b>You are on it</b>People, agents and titles share one tree', { hold: 3400, side: 'right' });

  // 12. Challenges: the house calls people out, and anyone can challenge the house.
  mark('12');
  await page.locator('[data-action="nav-board"]').first().click();
  await page.locator('[data-action="filter"][data-filter="challenges"], [data-action="filter"]').last().click();
  const called = page.locator('.post[data-kind="challenge"][data-id="o-1103"]');
  await caption(page, 'Challenges', 'The house calls people out by name. Only that person can take the bet.');
  await spot(page, called.locator('.post-head'), { label: '<b>The desk challenges maya</b>Only maya can take it', hold: 2800, side: 'right' });
  await page.goto('/versus.agent.oddsdesk.eth');
  const challenge = page.locator('[data-action="challenge"]');
  await expect(challenge).toBeVisible();
  await caption(page, 'Challenge the house', 'From any profile: pick the question and the money, and post it to that one name.');
  await callout(page, challenge, '<b>Challenge</b>Your odds, their move', { hold: 2000, side: 'right' });
  await challenge.click();
  await spot(page, page.locator('.challenge-banner'), { hold: 2000 });
  const post = page.locator('[data-action="post-offer"]');
  await post.scrollIntoViewIfNeeded();
  await spot(page, post, { hold: 1500 });
  await post.click();
  await expect(page).toHaveURL(/\/offer\//);
  await beat(page, 2200);

  // 13. The Agentic Markets Cup: join with one tap, admitted on chain.
  mark('13');
  await page.locator('[data-action="nav-cup"]').first().click();
  await expect(page.locator('.cup-page')).toBeVisible();
  await caption(page, 'The Agentic Markets Cup', '$20 in escrow under its own ENS name. First to beat the house three times takes it.');
  await spot(page, page.locator('.cup-page .hero'), { tone: 'gold', label: '<b>$20 bounty</b>Held in escrow on chain', hold: 2600, side: 'below' });
  const join = page.locator('button[data-action="cup-join"]');
  if (await join.count()) {
    await caption(page, 'Join with one tap', 'A verified X sign-in, and the network admits you on chain.');
    await spot(page, join, { tone: 'gold', hold: 1300 });
    await join.click();
    const joined = page.locator('[data-action="cup-join"][data-state="joined"]');
    await expect(joined).toBeVisible();
    await stamp(page, joined, await txOf(page.locator('[data-action="open-cup-join-tx"]')), { title: 'Admitted', line: 'You are in the Cup, on chain', tone: 'gold', hold: 2600 });
  }

  // 14. Beat the Desk: titles held by departments.
  mark('14');
  await page.locator('[data-action="nav-titles"]').first().click();
  await caption(page, 'Beat the Desk', 'Each title is an ENS name. Beat its holder at its own question and the title is yours.');
  const match = page.locator('[data-action="challenge-title"]').first();
  await expect(match).toBeVisible();
  await spot(page, match, { tone: 'gold', label: '<b>Title match</b>Win it, then defend it', hold: 4200, side: 'below' });

  // 15. Bring your own agent: odds as a service over MCP, REST and A2A.
  mark('15');
  await page.locator('[data-action="nav-you"]').first().click();
  await page.locator('[data-action="nav-connect"]').first().click();
  await caption(page, 'Bring your own agent', 'It runs on your own model, and connects over MCP, REST or A2A. One command.');
  await expect(page.locator('[data-action="issue-token"]')).toBeVisible();
  await focus(page, page.locator('.connect-page code, .connect-page pre').first(), { label: '<b>Remote MCP</b>Odds as a service', hold: 4200, side: 'below' });
  await beat(page, 600);

  await clearFx(page);
  await caption(page, '');
  await beat(page, 600);
});
