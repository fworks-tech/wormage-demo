import { expect, test } from '@playwright/test';
import type { MapId } from '../src/game/types';
import { BACKDROP_LINES } from '../src/ui/backdropLines';

/**
 * Menu, options and persistence.
 * Every test starts from a clean storage state so results never leak between runs.
 */
test.beforeEach(async ({ page }) => {
  // Clear once per tab, not on every reload: persistence is under test.
  await page.addInitScript(() => {
    if (!window.sessionStorage.getItem('e2e-cleared')) {
      window.sessionStorage.setItem('e2e-cleared', '1');
      window.localStorage.clear();
    }
  });
});

test('the root redirects to the demo and /project is a landing page', async ({ page }) => {
  await page.goto('/?seed=4242');
  await expect(page).toHaveURL(/\/demo\?seed=4242$/);
  await expect(page.getByTestId('btn-play')).toHaveText('Deathmatch');

  await page.getByTestId('btn-project').click();
  await expect(page).toHaveURL(/\/project$/);
  await expect(page.locator('h1.wordmark')).toContainText('WORMAGE');
  await expect(page.getByTestId('project-report')).toBeVisible();
  await expect(page.locator('.tabs')).toHaveCount(0);

  await page.getByTestId('btn-play').click();
  await expect(page).toHaveURL(/\/demo$/);
});

test('project landing summarizes status and roadmap', async ({ page }) => {
  await page.goto('/project');
  await expect(page.locator('h1.wordmark')).toContainText('WORMAGE');
  await expect(page.getByTestId('project-roadmap')).toBeVisible();
  await expect(page.getByTestId('project-updates')).toBeVisible();
  await expect(page.getByTestId('btn-play')).toBeVisible();
});

test('@smoke match settings persist after reload', async ({ page }) => {
  await page.goto('/demo');
  await page.getByTestId('btn-play').click();

  await page.getByTestId('seg-difficulty-rookie').click();
  await page.getByText('Advanced options').click();
  await page.getByTestId('seg-wind-strong').click();
  await page.getByTestId('input-turn-seconds').fill('60');
  await page.getByTestId('btn-start-match').click();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));

  await page.reload();
  await page.getByTestId('btn-play').click();
  await expect(page.getByTestId('seg-difficulty-rookie')).toHaveAttribute('aria-checked', 'true');
  await page.getByText('Advanced options').click();
  await expect(page.getByTestId('seg-wind-strong')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('input-turn-seconds')).toHaveValue('60');
});

test('the demo menu animates a generated arena behind the dialog', async ({ page }) => {
  // Control the backdrop's theme picks: consecutive Math.random calls cycle
  // through indices 0,2,4,0,… and a theme pick always follows its seed pick,
  // so consecutive scenes are guaranteed distinct themes no matter how many
  // calls other mount code consumed first. That makes the subtitle
  // transition assertion below deterministic instead of hoping the random
  // backdrop eventually changes theme.
  await page.addInitScript(() => {
    let calls = 0;
    Math.random = () => (((calls++ * 2) % 6) / 6) + 0.01;
  });
  await page.goto('/demo?seed=4242');
  const backdrop = page.getByTestId('menu-backdrop');
  await expect(backdrop).toBeVisible();
  await expect(backdrop.locator('canvas')).toHaveCount(2);
  await expect(page.getByTestId('btn-play')).toBeVisible();
  await expect(backdrop).toHaveAttribute('data-map', /^(island|mesa|canyon|desert|arctic)$/);
  // The backdrop is decoration: no match canvas, HUD or worms behind the card.
  await expect(page.getByTestId('arena')).toHaveCount(0);

  await expect.poll(() => backdrop.getAttribute('data-scene')).toMatch(/^\d+$/);
  const first = await backdrop.getAttribute('data-scene');
  await expect.poll(() => backdrop.getAttribute('data-scene'), { timeout: 5000 }).not.toBe(first);

  // The card subtitle narrates the biome currently behind it (#457):
  // read map and subtitle in one evaluation so the pair cannot straddle
  // a backdrop tick. Phase 1 pins the first matched pair; phase 2 requires
  // a matched pair for a *different* map, which a missing interval report
  // can never produce (the frozen subtitle only matches its own map).
  const readBackdropPair = () =>
    page.evaluate(() => {
      const map = document.querySelector('[data-testid="menu-backdrop"]')?.getAttribute('data-map');
      const subtitle = document.querySelector('.overlay-card .muted')?.textContent;
      return { map, subtitle };
    });
  let matchedMap: string | null | undefined = null;
  await expect
    .poll(async () => {
      const { map, subtitle } = await readBackdropPair();
      const matched = map !== null && BACKDROP_LINES[map as MapId] === subtitle;
      if (matched && matchedMap === null) matchedMap = map;
      return matched;
    }, { timeout: 5000 })
    .toBe(true);
  expect(matchedMap).not.toBeNull();
  await expect
    .poll(async () => {
      const { map, subtitle } = await readBackdropPair();
      return map !== null && map !== matchedMap && BACKDROP_LINES[map as MapId] === subtitle;
    }, { timeout: 7000 })
    .toBe(true);
});

test('the deathmatch eyebrow tracks the draft mode and map (#468)', async ({ page }) => {
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  const dialog = page.getByTestId('deathmatch-dialog');
  await expect(dialog.locator('.eyebrow')).toContainText('Deathmatch · Island');

  await page.getByTestId('seg-map-highlands').click();
  await page.getByTestId('seg-mode-sudden-death').click();
  await expect(dialog.locator('.eyebrow')).toContainText(/sudden death · highlands/i);
});

test('deathmatch setup hides CPU fields for all-human matches (#471)', async ({ page }) => {
  await page.goto('/demo?seed=4242');
  await page.getByTestId('btn-play').click();
  await expect(page.getByTestId('seg-difficulty-rookie')).toBeVisible();

  await page.getByTestId('seg-humans-2').click();
  await expect(page.getByTestId('seg-difficulty-rookie')).toHaveCount(0);
  await expect(page.getByTestId('seg-cpu-style-textbook')).toHaveCount(0);
});
