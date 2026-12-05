import { expect, type Page } from '@playwright/test';

import { FIXTURE_PARENT, fixtureName } from '../core/fixtures';

export const PARENT = FIXTURE_PARENT;
/** A fixture label's full ENS name: "maya" -> maya.oddsdesk.eth, "versus" -> versus.agent.oddsdesk.eth, "agent" -> agent.oddsdesk.eth. */
export const name = fixtureName;

/** Fresh fixtures, so every scene starts from the same board. */
export async function freshBoard(page: Page): Promise<void> {
  const res = await page.request.post('/dev/reset');
  expect(res.ok()).toBeTruthy();
}

/** Sign in as fixture person n (1 maya, 2 leo, 3 priya, 4 noor) and land on `next`. */
export async function signIn(page: Page, n: number, next = '/'): Promise<void> {
  await page.goto(`/dev/login?as=${n}&next=${encodeURIComponent(next)}`);
  await expect(page.locator('[data-action="open-my-disc"]')).toBeVisible();
}

/** The single aria-live region: the Wire (D59). Its text holds every line shown. */
export const announcer = (page: Page) => page.locator('#announcer');

/** Fail the test on any console error. */
export function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/** No sideways scrolling at the current viewport. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    document.body.style.overflowX = 'visible';
    const d = document.documentElement;
    const r = d.scrollWidth - d.clientWidth;
    document.body.style.overflowX = '';
    return r;
  });
  expect(overflow).toBeLessThanOrEqual(0);
}
