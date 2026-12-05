import { expect, test } from '@playwright/test';

const MAP_THEMES = ['island', 'mesa', 'canyon', 'desert', 'arctic'] as const;

test('existing map choices render with their shared procedural palette', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  for (const theme of MAP_THEMES) {
    await page.goto('/demo?seed=4242');
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('select-map').selectOption(theme);
    await page.getByTestId('btn-save-settings').click();
    await page.getByTestId('btn-play').click();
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
