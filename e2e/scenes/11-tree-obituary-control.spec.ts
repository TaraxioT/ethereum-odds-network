// Scene 11 (D71): the ENS tree, an obituary and the control page. The tree hangs every name under the one whose
// subregistry holds it; a pruned agent stays on it, greyed, with a link to its obituary. The control page sends
// the team's token as a bearer header and logs every answer.
import { expect, test } from '@playwright/test';
import { announcer, expectNoSidewaysScroll, freshBoard, name, watchConsole } from '../helpers';

const node = (page: import('@playwright/test').Page, label: string) => page.locator(`.tn[data-name="${name(label)}"]`);

test('the ENS tree: every name, pruned ones greyed, each fact tied to the prize text', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/titles?seg=family');
  await page.locator('[data-action="open-tree"]').click();
  await expect(page).toHaveURL(/\/tree$/);

  const tree = page.locator('.tree-page');
  await expect(tree).toHaveAttribute('data-state', 'ready');
  await expect(tree.locator('.tree-source')).toContainText('Sample data');
  await expect(node(page, 'agent')).toHaveAttribute('data-kind', 'desk');
  // Specialists hang under the desk agent, sub-agents under their specialist.
  await expect(page.locator(`.tn[data-name="${name('agent')}"] .tn[data-name="${name('targets')}"] .tn[data-name="${name('sol-steady')}"]`)).toBeAttached();
  await expect(node(page, 'momentum')).toHaveAttribute('data-status', 'left to expire');
  await expect(node(page, 'momentum')).toHaveAttribute('data-dim', 'true');
  await expect(page.locator('.tree-legend #cite-subtree q')).toContainText('Manage your agent fleet as a subtree of your namespace');
  await expectNoSidewaysScroll(page);

  // Pick the pruned agent: its ENS facts open (beside the tree on wide screens, under it on phones).
  await node(page, 'momentum').locator('> .tn-node').click();
  await expect(page).toHaveURL(new RegExp(`/tree\\?name=${name('momentum').replace(/\./g, '\\.')}$`));
  const facts = page.locator(`.tf[data-name="${name('momentum')}"]`).locator('visible=true');
  await expect(facts).toContainText('pruned, left to expire');
  await expect(facts.locator('[data-key="odds-record"]')).toContainText('5 won, 7 lost');
  await expect(facts.locator('[data-action="open-ens-explorer"]')).toHaveAttribute('href', /explorer\.ens\.domains/);
  await expectNoSidewaysScroll(page);

  // From the tree to its obituary.
  await facts.locator('[data-action="open-obituary"]').click();
  await expect(page).toHaveURL(new RegExp(`/obituary/${name('momentum').replace(/\./g, '\\.')}$`));
  const obit = page.locator('.obit-page');
  await expect(obit).toHaveAttribute('data-state', 'obituary');
  await expect(obit).toContainText('below the keep line');
  await expect(obit.locator('.quote, blockquote, q').first()).toBeVisible();
  await expect(obit).toContainText(name('sol-steady'));
  await expect(obit.locator('[data-action="open-tx"]')).toHaveAttribute('href', /etherscan\.io\/tx\//);
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('births and deaths reach the Live tab and the Wire', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  await page.goto('/live');
  // The compact obituary: the score in money and the last words; the birth: what it was copied from.
  const obituary = page.locator(`.life-card[data-life="obituary"][data-agent="${name('momentum')}"]`);
  await expect(obituary).toContainText('edge $0.21 minus thinking $0.64 = -$0.43');
  await expect(obituary.locator('[data-action="open-obituary"]')).toBeVisible();
  await expect(page.locator(`.life-card[data-life="birth"][data-agent="${name('sol-steady')}"]`)).toContainText('copied from targets');

  // A review prunes long-shots (with an obituary) and later regrows from the best (with a birth).
  for (let i = 0; i < 3; i++) expect((await page.request.post('/dev/fleet/tick')).ok()).toBeTruthy();
  await expect(announcer(page)).toContainText('pruned: edge $0.35 minus thinking $0.09', { timeout: 15_000 });
  await expect(announcer(page)).toContainText(`Born: ${name('versus-2')}`, { timeout: 15_000 });
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test('the control page sends the token as a bearer header and logs the answer', async ({ page }) => {
  const errors = watchConsole(page);
  await freshBoard(page);
  const auth: string[] = [];
  await page.route('**/admin/**', async (route) => {
    const req = route.request();
    auth.push(req.headers()['authorization'] ?? '');
    const path = new URL(req.url()).pathname;
    if (path === '/admin/evolution') return route.fulfill({ json: { on: true, intervalMin: 30, minAgeMin: 60, fleetSize: 6, nextReviewAt: Date.now() + 600_000 } });
    if (path === '/admin/minds') return route.fulfill({ json: { minds: [] } });
    if (path === '/admin/status') return route.fulfill({ json: { data: 'fixtures', keeper: { enabled: true, attempts: [], pending: [] }, parties: [], agents: [] } });
    if (path === '/admin/minds/pause-all') return route.fulfill({ json: { ok: true, count: 6 } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });

  await page.goto('/control');
  await expect(page.locator('.control-page')).toHaveAttribute('data-state', 'no-token');
  await page.locator('[data-action="token-input"]').fill('e2e-token');
  await page.locator('[data-action="save-token"]').click();
  await expect(page.locator('.control-page')).toHaveAttribute('data-state', 'token');
  await expect(page.locator('.ctl-evo')).toContainText('a review every 30 min');
  expect(auth.length).toBeGreaterThan(0);
  expect(new Set(auth)).toEqual(new Set(['Bearer e2e-token']));

  // The kill switch asks once more, then sends.
  const pauseAll = page.locator('[data-action="pause-all"]');
  await pauseAll.click();
  await expect(pauseAll).toHaveAttribute('data-state', 'armed');
  await pauseAll.click();
  await expect(page.locator('.ctl-entry[data-path="/admin/minds/pause-all"]').first()).toContainText('200 OK');
  await expect(announcer(page)).toContainText('POST /admin/minds/pause-all: 200 OK');
  expect(new Set(auth)).toEqual(new Set(['Bearer e2e-token']));
  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
