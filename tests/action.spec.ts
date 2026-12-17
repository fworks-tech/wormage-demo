import { expect, test } from '@playwright/test';

/**
 * Action mode desktop slice (#510): continuous movement, fire with visible
 * cooldown, and a pause that freezes a cooking grenade.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
    }
  });
});

type Wormage = {
  loopCount: () => number;
  snapshot: () => {
    actionMode: boolean;
    teams: { worms: { x: number; hp: number; cooldown?: number }[] }[];
  };
  engine: {
    teams: { worms: { x: number; litFuse?: number | null }[] }[];
  };
};

const snapshotOf = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.snapshot());
const litFuseOf = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.engine.teams[0].worms[0].litFuse ?? null);

test('action slice is playable: move, fire, cooldown visible, pause freezes the cook', async ({ page }) => {
  test.skip(test.info().project.name === 'mobile', 'Action entry is desktop-only (#510)');
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('seg-game-style-action').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));

  const before = (await snapshotOf(page)).teams[0].worms[0].x;
  expect(before).toBeGreaterThan(0);

  // Hold right: the worm walks without any turn input.
  await page.keyboard.down('ArrowRight');
  await page.waitForFunction(
    (x0: number) => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.snapshot().teams[0].worms[0].x > x0 + 30,
    before,
    { timeout: 10000 }
  );
  await page.keyboard.up('ArrowRight');

  // Action HUD is up: no power bar, no end-turn button.
  await expect(page.getByTestId('hud-action')).toBeVisible();
  await expect(page.getByTestId('hud-action-timer')).toBeVisible();
  await expect(page.locator('.power-wrap')).toHaveCount(0);
  await expect(page.getByTestId('btn-end-turn')).toHaveCount(0);

  // Fire (bazooka default): a projectile leaves and cooldown shows in HUD.
  await page.mouse.move(900, 300);
  await page.keyboard.down('Space');
  // Release only once the fired weapon's cooldown is observable in state.
  await page.waitForFunction(
    () => ((window as never as { __WORMAGE__: Wormage }).__WORMAGE__.snapshot().teams[0]?.worms[0]?.cooldown ?? 0) > 0,
    undefined,
    { timeout: 10000 }
  );
  await page.keyboard.up('Space');
  await expect(page.getByTestId('hud-action-cooldown')).toBeVisible();

  // Cook a grenade, pause, and prove the fuse does not advance while paused.
  await page.keyboard.press('2');
  await page.keyboard.down('Space');
  await page.waitForFunction(
    () => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.engine.teams[0].worms[0].litFuse !== null,
    undefined,
    { timeout: 10000 }
  );
  // Pause via the dedicated binding (Escape is reserved while fullscreen).
  // Space stays held across the pause: the fuse must freeze, not detonate.
  await page.keyboard.press('p');
  await expect(page.getByTestId('btn-resume')).toBeVisible();
  const fuseAtPause = await litFuseOf(page);
  // The game loop keeps ticking while paused (it just skips simulation), so
  // prove a multi-tick window of real frames passed via its own counter, not
  // a test-side rAF count or a single extra tick.
  const loopAtPause = await page.evaluate(
    () => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.loopCount()
  );
  await page.waitForFunction(
    (n: number) => (window as never as { __WORMAGE__: Wormage }).__WORMAGE__.loopCount() >= n + 30,
    loopAtPause,
    { timeout: 10000 }
  );
  const fuseAfterWait = await litFuseOf(page);
  expect(fuseAtPause).not.toBeNull();
  expect(fuseAfterWait).toBeCloseTo(fuseAtPause!, 1);
  await page.keyboard.up('Space');
});
