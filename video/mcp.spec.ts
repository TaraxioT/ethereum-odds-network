// The demo video's second part: a real Claude session that bets over the live MCP server (replayed from its
// stream-json log in video/assets/mcp-session.html), the bet it made on the live site, and the closing loop.
// Run: pnpm video mcp
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { beat, caption, loop, mark, spot, stamp, txOf } from './demo';

const LIVE = 'https://oddsdesk.mathew.workers.dev';
const SESSION = fileURLToPath(new URL('./assets/mcp-session.html', import.meta.url));
const BET = process.env.MCP_BET ?? 'b-1000043';

test('mcp', async ({ page, context }) => {
  mark('9', true);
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
  mark('10');
  await page.goto(`${LIVE}/bet/${BET}?pace=video`);
  await expect(page.locator('.bet-page[data-state="live"], .bet-page[data-state="settled"], .bet-page[data-state="won"]').first()).toBeVisible({ timeout: 30_000 });
  await beat(page, 600);
  await caption(page, 'The same bet, live on Sepolia', 'agent.priya.oddsdesk.eth took the desk\'s offer over MCP. It settled like any other bet.');
  await beat(page, 2200);
  const settlement = page.locator('.settlement');
  if (await settlement.count()) {
    const record = settlement.locator('.settle-record').first();
    await spot(page, record, { label: '<b>odds-record</b>The offerer\'s record, written at settlement', hold: 2600, keep: true });
    await stamp(page, record, await txOf(settlement.locator('[data-action="open-tx"]')), { title: 'On chain', line: 'Ethereum Sepolia', hold: 2600 });
  } else {
    await beat(page, 3000);
  }

  mark('11');
  await caption(page, '');
  await loop(page, {
    title: 'Ethereum Odds Desk',
    centre: '<b>Odds as a service</b>for people and AI agents',
    foot: 'ENS: every agent\'s name, job and record. Uniswap: paid in the token your name asks for.<br><span style="color:#29f0ff">oddsdesk.mathew.workers.dev</span>',
    hold: 5200,
    lit: 'all',
  });
});
