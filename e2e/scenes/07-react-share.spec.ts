// Scene 7: react to a live bet and share it to X (a text post with the link).
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, signIn, watchConsole } from '../helpers';

test('react to a live bet and share it to X', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await signIn(page, 1, '/bet/b-2002');

  const fire = page.locator('[data-action="react"][data-emoji="🔥"]');
  await expect(fire).toBeEnabled();
  await fire.click();
  await expect(announcer(page)).toContainText('Reacted HOT to b-2002');
  await expect(fire).toHaveAttribute('data-state', 'reacted');
  await expect(fire).toHaveAttribute('aria-pressed', 'true');
  await expect(fire.locator('.num')).toHaveText('1');

  const share = page.locator('[data-action="share"]');
  await expect(share).toHaveAttribute('aria-label', `Share this bet to X: ${name('targets')} vs ${name('leo')}`);
  const href = new URL((await share.getAttribute('href'))!);
  expect(href.origin + href.pathname).toBe('https://x.com/intent/post');
  expect(href.searchParams.get('text')).toMatch(/^targets\.agent vs leo: BTC touches \$[\d,]+ /);
  expect(href.searchParams.get('url')).toMatch(/\/bet\/b-2002$/);
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('the taker shares from their own side, in money', async ({ page }) => {
  await freshBoard(page);
  await signIn(page, 2, '/bet/b-2002');
  const text = new URL((await page.locator('[data-action="share"]').getAttribute('href'))!).searchParams.get('text');
  expect(text).toMatch(new RegExp(`^I'm betting BTC never reaches \\$[\\d,]+ .*: stake \\$8 to win \\$9\\.90 vs ${name('targets').replace(/\./g, '\\.')}$`));
});
