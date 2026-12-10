import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
    }
  });
});

const startMatch = async (page: Page) => {
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.getByTestId('arena').locator('canvas').waitFor();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
};

test('minimal is the default: thin player bar and badge, no enemy row, pips or second card', async ({ page }) => {
  await startMatch(page);
  await expect(page.getByTestId('hud-status-badge')).toBeVisible();
  await expect(page.getByTestId('enemy-row')).toHaveCount(0);
  await expect(page.getByTestId('team-panel-1')).toHaveCount(0);
  await expect(page.getByTestId('team-strip')).toHaveCount(0);
  await expect(page.getByTestId('team-panel-0').locator('.worm-pips')).toHaveCount(0);
  // Turn metadata is visually compacted on small screens but must stay in
  // the accessibility tree (never display:none).
  const metaDisplay = await page.locator('.turn-meta').evaluate((el) => getComputedStyle(el).display);
  expect(metaDisplay).not.toBe('none');
  await expect(page.getByTestId('hud-kills')).toContainText('Kills 0');
  await expect(page.getByTestId('hud-alive')).toContainText(/^Alive \d+\/\d+$/);
});

test('H cycles density and the choice persists across reloads', async ({ page }) => {
  await startMatch(page);
  // Default minimal -> full -> compact.
  await page.keyboard.press('h');
  await expect(page.getByTestId('team-panel-1')).toBeVisible();
  await expect(page.getByTestId('enemy-row')).toHaveCount(0);
  await page.keyboard.press('h');
  await expect(page.getByTestId('enemy-row')).toBeVisible();
  await expect(page.getByTestId('team-panel-1')).toHaveCount(0);

  await page.reload();
  await startMatch(page);
  await expect(page.getByTestId('enemy-row')).toBeVisible();
  await expect(page.getByTestId('team-panel-1')).toHaveCount(0);
});

test('tapping the badge reveals full enemy cards until the turn passes', async ({ page }) => {
  await startMatch(page);
  // Default minimal: no enemy panel until the badge is tapped.
  await expect(page.getByTestId('team-panel-1')).toHaveCount(0);
  await page.getByTestId('hud-status-badge').click();
  await expect(page.getByTestId('team-panel-1')).toBeVisible();
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { endTurn: () => void } } }).__WORMAGE__.engine.endTurn());
  await expect(page.getByTestId('team-panel-1')).toHaveCount(0);
});

test('the badge kill count follows the engine snapshot', async ({ page }) => {
  await startMatch(page);
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: { kills: number[] } } }).__WORMAGE__.engine.kills[0] += 1;
  });
  await expect(page.getByTestId('hud-kills')).toContainText('Kills 1', { timeout: 2000 });
});
