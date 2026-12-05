// Scene 1: sign in. A name and its disc appear in the header.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, watchConsole } from '../helpers';

test('sign in from the sign-in screen, then sign out', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/signin?next=/');
  await expect(page.getByRole('heading', { name: 'Get your name' })).toBeVisible();
  await expectNoSidewaysScroll(page);

  // The Privy-style buttons are placeholders; with test sign-in on, X continues as maya.
  await page.locator('[data-action="sign-in"][data-provider="x"]').click();
  await expect(page).toHaveURL(/\/$/);
  // Sign-out lives on the You tab (D58).
  await page.locator('[data-action="nav-you"]').click();
  await expect(page).toHaveURL(/\/you$/);
  const signOut = page.locator('[data-action="sign-out"]');
  await expect(signOut).toHaveAttribute('aria-label', `Sign out ${name('maya')}`);

  await signOut.click();
  await expect(announcer(page)).toContainText(`Signed out ${name('maya')}`);
  await expect(page.locator('[data-action="open-sign-in"]').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('automation signs in with /dev/login?as=n', async ({ page }) => {
  await page.goto('/dev/login?as=2&next=/new');
  await expect(page).toHaveURL(/\/new$/);
  await page.goto('/you');
  await expect(page.locator('[data-action="sign-out"]')).toHaveAttribute('aria-label', `Sign out ${name('leo')}`);
});
