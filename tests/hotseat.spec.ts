import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
    }
  });
});

const startHotseat = async (page: Page) => {
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('seg-humans-2').click();
  await page.getByTestId('btn-start-match').click();
  await page.getByTestId('arena').locator('canvas').waitFor();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
};

test('a medkit shout survives the hotseat handoff clear', async ({ page }) => {
  await startHotseat(page);
  await page.evaluate(() => {
    const engine = (window as never as { __WORMAGE__: { engine: { selectWeapon: (w: string) => void; fire: () => void } } }).__WORMAGE__.engine;
    engine.selectWeapon('medkit');
    engine.fire();
  });
  await expect(page.getByTestId('handoff-overlay')).toBeVisible();
  const duringOverlay = await page.evaluate(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech());
  expect(duringOverlay).toEqual([]);
  await page.getByTestId('btn-handoff-ready').click();
  await page.waitForFunction(
    () => (window as never as { __WORMAGE__: { speech: () => Array<{ kind: string; wormId: string }> } }).__WORMAGE__.speech()
      .some((b) => b.kind === 'shout' && b.wormId.startsWith('t0-')),
  );
});

test('hotseat mode makes team 1 human and shows the handoff overlay', async ({ page }) => {
  await startHotseat(page);
  const isAi = await page.evaluate(() => (window as never as { __WORMAGE__: { snapshot: () => { teams: Array<{ isAi: boolean }> } } }).__WORMAGE__.snapshot().teams[1].isAi);
  expect(isAi).toBe(false);

  // End team 0's turn to trigger a handoff to team 1.
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { endTurn: () => void } } }).__WORMAGE__.engine.endTurn());
  await expect(page.getByTestId('handoff-overlay')).toBeVisible();
  // The outgoing team's bubbles are cleared behind the overlay...
  const cleared = await page.evaluate(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech());
  expect(cleared).toEqual([]);
  await page.getByTestId('btn-handoff-ready').click();
  await expect(page.getByTestId('handoff-overlay')).toHaveCount(0);
  // ...and the incoming worm's pending turn line replays after Ready.
  await page.waitForFunction(
    () => (window as never as { __WORMAGE__: { speech: () => Array<{ kind: string; wormId: string }> } }).__WORMAGE__.speech()
      .some((b) => b.kind === 'turn' && b.wormId.startsWith('t1-')),
  );
});

test('hotseat match reaches the compact result screen', async ({ page }) => {
  await startHotseat(page);
  // Wipe team 1 to force a gameover on the next turn pass.
  await page.evaluate(() => {
    const w = (window as never as { __WORMAGE__: { engine: { teams: Array<{ worms: Array<{ alive: boolean; hp: number }> }> } } }).__WORMAGE__.engine;
    for (const worm of w.teams[1].worms) {
      worm.alive = false;
      worm.hp = 0;
    }
  });
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { endTurn: () => void } } }).__WORMAGE__.engine.endTurn());
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('result-screen').locator('.score-block, .result-meta')).toHaveCount(0);
});

test('a player 2 hotseat win uses the victory treatment', async ({ page }) => {
  await startHotseat(page);
  await page.evaluate(() => {
    const engine = (window as never as {
      __WORMAGE__: { engine: { teams: Array<{ worms: Array<{ alive: boolean; hp: number }> }>; endTurn: () => void } };
    }).__WORMAGE__.engine;
    for (const worm of engine.teams[0].worms) {
      worm.alive = false;
      worm.hp = 0;
    }
    engine.endTurn();
  });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('result-screen')).toHaveClass(/result-card-win/);
});

test('debug overlay shows the CPU decision only with ?debug=1', async ({ page }) => {
  await page.goto('/demo?seed=4242&debug=1');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.getByTestId('arena').locator('canvas').waitFor();
  await expect(page.getByTestId('ai-decision-overlay')).toHaveCount(0);
  // End the human turn so the CPU plans and logs its decision.
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { endTurn: () => void } } }).__WORMAGE__.engine.endTurn());
  await expect(page.getByTestId('ai-decision-overlay')).toBeVisible({ timeout: 30_000 });

  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.getByTestId('arena').locator('canvas').waitFor();
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { endTurn: () => void } } }).__WORMAGE__.engine.endTurn());
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('ai-decision-overlay')).toHaveCount(0);
});

test('deathmatch setup starts a 4-team match from the dialog', async ({ page }) => {
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await expect(page.getByTestId('deathmatch-dialog')).toBeVisible();
  await page.getByText('Advanced options').click();
  await page.getByTestId('seg-team-count-4').click();
  await page.getByTestId('btn-start-match').click();
  await page.getByTestId('arena').locator('canvas').waitFor();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  const count = await page.evaluate(() => (window as never as { __WORMAGE__: { snapshot: () => { teams: unknown[] } } }).__WORMAGE__.snapshot().teams.length);
  expect(count).toBe(4);
  // Compact default keeps the player card plus a thin row; full shows every bar.
  await expect(page.getByTestId('team-panel-0')).toBeVisible();
  await expect(page.getByTestId('enemy-row')).toBeVisible();
  await expect(page.getByTestId('hud-status-badge')).toBeVisible();
  await page.keyboard.press('h'); // compact -> minimal
  await page.keyboard.press('h'); // minimal -> full
  await expect(page.getByTestId('team-panel-1')).toBeVisible();
  await expect(page.getByTestId('team-strip')).toBeVisible();
  await expect(page.getByTestId('team-2-hp')).toBeVisible();
  await expect(page.getByTestId('team-3-hp')).toBeVisible();
  // Panel testids stay unique when the turn rotates and panels recompute.
  const uniquePanels = () => page.evaluate(() => {
    const ids = [...document.querySelectorAll('[data-testid^="team-panel-"]')].map((el) => el.getAttribute('data-testid'));
    return ids.length > 0 && ids.length === new Set(ids).size;
  });
  expect(await uniquePanels()).toBe(true);
  // Desktop hides the touch End-turn button; the keyboard covers it there.
  if (test.info().project.name === 'desktop') await page.keyboard.press('e');
  else await page.getByTestId('btn-end-turn').click();
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { snapshot: () => { activeTeam: number } } }).__WORMAGE__.snapshot().activeTeam !== 0);
  expect(await uniquePanels()).toBe(true);
});
