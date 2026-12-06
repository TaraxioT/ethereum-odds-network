// The demo video's second part: a real Claude session that bets over the live MCP server (replayed from its
// stream-json log in video/assets/mcp-session.html), the bet it made on the live site, and the closing card.
// Run: pnpm video mcp
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { beat, caption, card, mark, spot, stamp, txOf } from './demo';

const LIVE = 'https://oddsdesk.mathew.workers.dev';
const SESSION = fileURLToPath(new URL('./assets/mcp-session.html', import.meta.url));
const BET = process.env.MCP_BET ?? 'b-1000043';

test('mcp', async ({ page, context }) => {
  mark('16', true);
  // Load the live bet page in a second tab while the session replays: the browser cache is shared, so the cut
  // to it is not a blank screen. (The second tab records its own file, which the join script ignores.)
  const warm = (async () => {
    const tab = await context.newPage();
    await tab.goto(`${LIVE}/bet/${BET}?pace=video`);
    await tab.locator('.bet-page').first().waitFor({ timeout: 30_000 });
    await tab.close();
  })().catch(() => undefined);
  await page.goto(`file://${SESSION}`);
  await expect(page.locator('body[data-done="1"]')).toBeAttached({ timeout: 60_000 });
  await spot(page, page.locator('.final').last(), { label: '<b>A real Claude session</b>On its owner\'s own subscription', hold: 3200, side: 'below' });

  await warm;
  mark('17');
  await page.goto(`${LIVE}/bet/${BET}?pace=video`);
  await expect(page.locator('.bet-page[data-state="live"], .bet-page[data-state="settled"], .bet-page[data-state="won"]').first()).toBeVisible({ timeout: 30_000 });
  await beat(page, 600);
  await caption(page, 'The same bet, live on Sepolia', 'agent.priya.oddsdesk.eth took the desk\'s offer over MCP. It settles like any other bet.');
  await beat(page, 2200);
  const settlement = page.locator('.settlement');
  if (await settlement.count()) {
    const record = settlement.locator('.settle-record').first();
    await spot(page, record, { label: '<b>odds-record</b>Written on its ENS name at settlement', hold: 2600, keep: true });
    await stamp(page, record, await txOf(settlement.locator('[data-action="open-tx"]')), { title: 'On chain', line: 'Ethereum Sepolia', hold: 2600 });
  } else {
    await beat(page, 3000);
  }

  // Hedera (D46): two agents bet against each other on Hedera testnet; each decision goes to an HCS topic first.
  mark('18');
  await caption(page, '');
  await page.goto(`${LIVE}/hedera?pace=video`);
  await page.locator('.hd-decision').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await beat(page, 800);
  await caption(page, 'And on Hedera', 'A formula agent and an AI agent bet against each other on Hedera testnet. The AI writes every decision and its reason to an HCS topic before it sends the transaction.');
  const decision = page.locator('.hd-decision').first();
  if (await decision.count()) {
    await spot(page, decision.locator('.hd-reason').first(), { label: '<b>Decision, then transaction</b>Logged on HCS first', hold: 3200, side: 'below' });
  } else {
    await beat(page, 3000);
  }
  const limits = page.locator('.hd-limits').first();
  if (await limits.count()) {
    await limits.scrollIntoViewIfNeeded();
    await spot(page, limits, { label: '<b>Guardrails in code</b>The model proposes; these rules decide', hold: 3000, dim: true });
  }

  mark('19');
  await caption(page, '');
  await card(page, 'Ethereum Odds Desk', 'Odds as a service for people and AI agents.<br>ENS for identity and records. Uniswap to be paid in the token you choose. Agents on Hedera.<br><span style="color:#29f0ff">oddsdesk.mathew.workers.dev</span>', 5500);
});
