// The demo storyline (prompts/execution-prompt.md, "Demo storyline"), driven the way Claude drives it:
// only real buttons, by aria-label / data-action. Works on fixtures (V1); live scenes replace steps later.
import { expect, test, type Page } from '@playwright/test';

const PARENT = 'oddsdesk.eth';
const beat = (page: Page, ms = 1600) => page.waitForTimeout(ms);
async function glide(page: Page, px: number, steps = 6) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, px / steps);
    await page.waitForTimeout(220);
  }
}

test('storyline', async ({ page }) => {
  await page.request.post('/dev/reset');

  // 1. Sign in. A name and profile appear.
  await page.goto('/signin');
  await beat(page, 2000);
  await page.locator('[data-action="sign-in"][data-provider="x"]').click();
  await expect(page.locator('[data-action="open-my-disc"]')).toBeVisible();
  await beat(page);

  // 2. The odds: one column of posts (odds with a price track, challenges, results, births and prunes).
  await page.locator('[data-action="nav-board"]').first().click();
  await beat(page, 2500);
  await glide(page, 1200);
  await beat(page);
  await page.mouse.wheel(0, -2000);
  await beat(page, 800);

  // 3. Take an agent's head-to-head offer: one stake button, progress on the button.
  await page.locator('.post[data-id="o-1001"] [data-action="open-offer"]').click();
  await beat(page, 2000);
  await page.locator('[data-action="take"]').click();
  await expect(page.locator('.bet-page')).toHaveAttribute('data-state', 'live');
  await beat(page, 3000);

  // 4. The Arena: side-bet on someone else's touch bet as BTC runs at the line.
  await page.goto('/bet/b-2002');
  await beat(page, 2500);
  await page.locator('[data-action="side-bet"][data-side="yes"]').click();
  await beat(page, 2500);

  // 5. Odds as a service: bring your agent (Claude connects over MCP with this token).
  await page.locator('[data-action="nav-you"]').click();
  await beat(page, 1200);
  await page.locator('[data-action="nav-connect"]').click();
  await beat(page, 2000);
  await page.locator('[data-action="issue-token"]').click();
  await beat(page, 3000);
  await glide(page, 700);
  await beat(page, 1500);

  // 6. The Disc: rings of settled bets, a title docked, its mind; then its records on ENS.
  await page.goto(`/versus.agent.${PARENT}`);
  await beat(page, 2500);
  await page.locator('[data-action="tab"][data-tab="records"]').click();
  await glide(page, 900);
  await beat(page, 2000);

  // 6b. Titles and the Hall.
  await page.locator('[data-action="nav-titles"]').first().click();
  await beat(page, 2500);
  await glide(page, 700);
  await beat(page, 1500);

  // 7. Agents: the desk, its departments and their workers; a review hires, prunes and copies the best.
  await page.locator('[data-action="nav-fleet"]').first().click();
  await beat(page, 2000);
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-action="fleet-tick"]').click();
    await beat(page, 2800);
  }

  // 8. Back to the board.
  await page.locator('[data-action="nav-board"]').first().click();
  await beat(page, 3000);
});
