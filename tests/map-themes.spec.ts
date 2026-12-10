import { expect, test, type Page } from '@playwright/test';

const MAP_THEMES = ['island', 'mesa', 'canyon', 'desert', 'arctic', 'highlands'] as const;

test('existing map choices render with their shared procedural palette', async ({ page }) => {
  // Six full matches (one per map), each with a setup dialog: 30s is too tight.
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  for (const theme of MAP_THEMES) {
    await page.goto('/demo?seed=4242');
    await page.getByTestId('btn-play').click();
    await page.getByTestId(`seg-map-${theme}`).click();
    await page.getByTestId('btn-start-match').click();
    await expect(page.getByTestId('arena').locator('canvas')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));

    const renderedTheme = await page.evaluate(
      () => (window as never as { __WORMAGE__: { engine: { terrain: { theme: string } } } }).__WORMAGE__.engine.terrain.theme,
    );
    expect(renderedTheme).toBe(theme);
    expect(pageErrors).toEqual([]);
  }
});

async function startedMap(page: Page): Promise<string> {
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  return page.evaluate(
    () => (window as never as { __WORMAGE__: { engine: { config: { map: string } } } }).__WORMAGE__.engine.config.map,
  );
}

test('a URL map selects the terrain for local matches', async ({ page }) => {
  await page.goto('/demo?seed=4242&map=canyon');
  expect(await startedMap(page)).toBe('canyon');
});

test('an invalid URL map falls back to the saved map', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('wormage.settings.v2', JSON.stringify({ version: 2, match: { map: 'mesa' } }));
  });
  await page.goto('/demo?seed=4242&map=bogus');
  expect(await startedMap(page)).toBe('mesa');
});

test('a campaign stage keeps its map over the URL', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('wormage.currentStage', '1-3');
    window.localStorage.setItem('wormage.settings.v2', JSON.stringify({ version: 2, match: { map: 'island' } }));
  });
  await page.goto('/demo?seed=4242&map=canyon');
  expect(await startedMap(page)).toBe('island');
});

test('a storage read that throws does not block the match', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key === 'wormage.currentStage') throw new Error('storage denied');
      return original.call(this, key);
    };
  });
  await page.goto('/demo?seed=4242&map=canyon');
  expect(await startedMap(page)).toBe('canyon');
});
