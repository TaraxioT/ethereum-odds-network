// The demo video's Hedera scene, recorded on the live /hedera page (real Hedera testnet data). It is cut in
// before the closing loop. Two agents bet against each other; the AI agent pays the formula for its number over
// x402, states its chance, and is scored in public; bets settle through a call Hedera scheduled (HIP-1215).
// Run: pnpm video hedera --output videos/out-hedera   (its own output folder, so parts 1 and 2 are kept)
import { test } from '@playwright/test';
import { beat, camera, caption, clearFx, mark, pointer, spot } from './demo';

const LIVE = 'https://oddsdesk.mathew.workers.dev';

test('hedera', async ({ page }) => {
  await camera(page);
  await pointer(page);
  await page.goto(`${LIVE}/hedera?pace=video`);
  await page.locator('.hd-duel').first().waitFor({ timeout: 30_000 });
  await page.locator('.hd-decision').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await beat(page, 600);

  // H1. Two agents on Hedera, each with its own ENS name and account.
  mark('H1', true);
  await caption(page, 'And on Hedera', 'Two agents bet against each other on Hedera testnet: a formula, and an AI agent.');
  await spot(page, page.locator('.hd-duel').first(), { label: '<b>Two agents, two ENS names</b>Each bets from its own Hedera account', hold: 3400, side: 'below' });

  // H2. The AI agent pays the formula for its number over x402, then states its own chance.
  mark('H2');
  const paid = page.locator('.hd-decision', { has: page.locator('.hd-paid[data-state="paid"]') }).first();
  const decision = (await paid.count()) ? paid : page.locator('.hd-decision').first();
  await decision.scrollIntoViewIfNeeded();
  await caption(page, 'It pays for its data', 'The AI agent pays the formula 0.01 HBAR over x402 for its number, then decides, and logs why on HCS first.');
  if (await paid.count()) await spot(page, paid.locator('.hd-paid').first(), { label: '<b>Paid over x402</b>0.01 HBAR, settled on Hedera', hold: 3000, side: 'right' });
  await spot(page, decision.locator('.hd-reason').first(), { label: '<b>Decision, then transaction</b>Its reason and chance, on HCS first', hold: 3200, side: 'below' });

  // H3. Its judgment, measured in public.
  mark('H3');
  const score = page.locator('.hd-scorecard').first();
  if (await score.count()) {
    await score.scrollIntoViewIfNeeded();
    await caption(page, 'Its judgment, in public', 'Every chance it states is checked against how the bets settled.');
    await spot(page, score, { label: '<b>Scorecard</b>Rebuilt from the HCS log by anyone', hold: 3400, dim: true });
  }

  // H4. A bet that settled itself: Hedera ran the call it had scheduled.
  mark('H4');
  const self = page.locator('.hd-bet', { hasText: 'scheduled' }).first();
  if (await self.count()) {
    await self.scrollIntoViewIfNeeded();
    await caption(page, 'It settles itself', 'At the deadline, Hedera runs the settle call it scheduled. No server involved.');
    await spot(page, self, { label: '<b>HIP-1215</b>Settled by a scheduled call', hold: 3400, side: 'left' });
  }

  await clearFx(page);
  await caption(page, '');
  await beat(page, 400);
});
