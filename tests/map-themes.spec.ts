import { expect, test } from '@playwright/test';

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

test('a URL map selects the terrain for local matches', async ({ page }) => {
  await page.goto('/demo?seed=4242&map=canyon');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  const map = await page.evaluate(
    () => (window as never as { __WORMAGE__: { engine: { config: { map: string } } } }).__WORMAGE__.engine.config.map,
  );
  expect(map).toBe('canyon');
});
