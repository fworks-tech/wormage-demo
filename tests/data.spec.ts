import { expect, test, type Page } from '@playwright/test';

type Engine = { surrender: () => void; scoreFor: (team: number) => number };

/** Starts the seeded match and ends it, landing on the result card. */
async function finishMatch(page: Page) {
  await page.goto('/?seed=777');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
}

test('@smoke a finished match is saved and survives a reload', async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
      window.localStorage.setItem('wormage.netScenario.v1', JSON.stringify('normal'));
    }
  });
  await page.goto('/?seed=777');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await expect(page.getByTestId('arena').locator('canvas')).toBeVisible();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));

  // Capture while the demo is still mounted: GameView clears __WORMAGE__ on unmount,
  // and surrender by team 0 keeps scoreFor(0) bonus-free (winner is team 1 either way).
  const score = await page.evaluate(() =>
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.scoreFor(0),
  );
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });

  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('btn-main-menu').click();
  // Wait for the route change: evaluating localStorage mid-navigation destroys
  // the execution context.
  await expect(page).toHaveURL(/\/project$/);
  const savedScore = async () => {
    // toHaveURL can pass while the SPA navigation is still in flight on
    // mobile: evaluate then dies with "execution context destroyed".
    // Treat that as "not there yet" and let expect.poll keep trying.
    try {
      return await page.evaluate(() => {
        const db = JSON.parse(localStorage.getItem('wormage.mockdb.v1') ?? '{"matches":[]}') as {
          matches: Array<{ score: number }>;
        };
        // registerMatch appends; index 0 is a seeded fixture, the new record is last.
        return db.matches[db.matches.length - 1]?.score;
      });
    } catch {
      return undefined;
    }
  };
  await expect.poll(savedScore).toBe(score);

  // The local archive remains intact after leaving the result screen.
  await page.reload();
  await expect.poll(savedScore).toBe(score);
});

test('the main menu does not repeat match statistics after a result', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });

  await page.goto('/project');
  // The tabbed portal's result line is gone; the landing must not reintroduce it.
  await expect(page.locator('.last-run')).toHaveCount(0);
});

test('the Main menu waits while the result is still being filed', async ({ page }) => {
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
      window.localStorage.setItem('wormage.netScenario.v1', JSON.stringify('slow'));
    }
  });
  await page.goto('/?seed=777');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });

  // The slow-link scenario holds the save open for 1.5s, so the window is real.
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('save-state')).toContainText('Saving match…');
  await expect(page.getByTestId('btn-main-menu')).toBeDisabled();

  await expect(page.getByTestId('save-state')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId('btn-main-menu')).toBeEnabled();
  await page.getByTestId('btn-main-menu').click();
  await expect(page).toHaveURL(/\/project$/);
});

test('the result card focuses on outcome and story, not match statistics', async ({ page }) => {
  await finishMatch(page);

  await expect(page.getByTestId('result-reason')).not.toBeEmpty();
  await expect(page.getByTestId('result-screen').locator('.score-block, .result-meta')).toHaveCount(0);
  await expect(page.getByTestId('btn-copy-result')).toHaveCount(0);
  await expect(page.getByTestId('btn-change-setup')).toHaveCount(0);
  await expect(page.getByTestId('result-screen').locator('dl')).toHaveCount(0);
  await expect(page.getByTestId('btn-play-again')).toBeVisible();
});

test('the result eyebrow names the map the match was played on (#468)', async ({ page }) => {
  await page.goto('/?seed=777');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('seg-map-mesa').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('result-screen').locator('.eyebrow')).toContainText('Mesa lost');
});

test('quitting a match returns to the main menu', async ({ page }) => {
  await finishMatch(page);
  await page.getByTestId('btn-main-menu').click();

  await expect(page).toHaveURL(/\/project$/);
  await expect(page.getByTestId('btn-play')).toBeVisible();
});
