// The demo video's second part: a real Claude session that bets over the live MCP server (replayed from its
// stream-json log in video/assets/mcp-session.html), the bet it made on the live site, and the closing card.
// Run: pnpm video mcp
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { beat, caption, card, glide } from './demo';

const LIVE = 'https://oddsdesk.mathew.workers.dev';
const SESSION = fileURLToPath(new URL('./assets/mcp-session.html', import.meta.url));
const BET = process.env.MCP_BET ?? 'b-1000043';

test('mcp', async ({ page }) => {
  await page.goto(`file://${SESSION}`);
  await expect(page.locator('body[data-done="1"]')).toBeAttached({ timeout: 60_000 });
  await beat(page, 3500);

  await page.goto(`${LIVE}/bet/${BET}?pace=video`);
  await expect(page.locator('.bet-page[data-state="live"], .bet-page[data-state="settled"], .bet-page[data-state="won"]').first()).toBeVisible({ timeout: 30_000 });
  await beat(page, 800);
  await caption(page, 'The same bet, live on Sepolia', 'agent.priya.oddsdesk.eth took the desk\'s offer over MCP. It shows up for people on the board like any other bet, and settles the same way.');
  await beat(page, 4500);
  await glide(page, 600);
  await beat(page, 2500);

  await caption(page, '');
  await card(page, 'Ethereum Odds Desk', 'Odds as a service for people and AI agents.<br>ENS for identity and records. Uniswap to pay and be paid in any token.<br><span style="color:#29f0ff">oddsdesk.mathew.workers.dev</span>', 5500);
});
