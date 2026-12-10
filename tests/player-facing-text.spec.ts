import { expect, test } from '@playwright/test';

type Engine = { surrender: () => void };

async function expectSingleColumn(locator: import('@playwright/test').Locator) {
  const columns = await locator.evaluate((element) =>
    getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length,
  );
  expect(columns).toBe(1);
}

async function expectWidthAtMost(locator: import('@playwright/test').Locator, max: number) {
  const width = await locator.evaluate((element) => element.getBoundingClientRect().width);
  expect(width).toBeLessThanOrEqual(max);
}

test('player-facing screens pair arcade energy with clear next steps', async ({ page }) => {
  await page.goto('/project');
  await expect(page.getByTestId('project-landing')).toBeVisible();
  await expect(page.locator('.project-brand')).toHaveText('WORMAGE');
  const headerLogoBounds = await page.locator('.project-brand span').evaluate((span) => {
    const { width, right } = span.getBoundingClientRect();
    return { width, right, viewport: document.documentElement.clientWidth };
  });
  expect(headerLogoBounds.width).toBeGreaterThan(0);
  expect(headerLogoBounds.right).toBeLessThanOrEqual(headerLogoBounds.viewport);
  await expect(page.locator('#project-title')).toBeVisible();
  await expect(page.locator('#project-title')).toHaveText('WORMAGE');
  const logoFonts = await page.locator('.project-brand, #project-title').evaluateAll((logos) =>
    logos.map((logo) => {
      const style = getComputedStyle(logo);
      const spanStyle = getComputedStyle(logo.querySelector('span')!);
      return {
        font: style.fontFamily,
        // Both wordmarks track at 0.01em, but computed letter-spacing
        // resolves to px against different font sizes — compare as em.
        trackingEm: parseFloat(style.letterSpacing) / parseFloat(style.fontSize),
        spanColor: spanStyle.color,
      };
    }),
  );
  expect(logoFonts[0].font).toBe(logoFonts[1].font);
  expect(logoFonts[0].trackingEm).toBeCloseTo(logoFonts[1].trackingEm, 2);
  // Header AGE must be solid and visible on small screens, not transparent outline.
  expect(logoFonts[0].spanColor).not.toBe('rgba(0, 0, 0, 0)');
  const heroSpacing = await page.locator('.project-hero').evaluate((hero) => {
    const label = hero.querySelector('.eyebrow')!.getBoundingClientRect();
    const title = hero.querySelector('#project-title')!.getBoundingClientRect();
    return title.top - label.bottom;
  });
  expect(heroSpacing).toBeGreaterThan(0);
  // Both hero links share the CTA sizing; assert each one (a shared
  // locator would trip strict mode).
  const heroLinks = page.locator('.hero-actions a');
  for (const i of [0, 1]) {
    await expect(heroLinks.nth(i)).toHaveCSS('min-height', '52px');
  }
  const actionSizes = await page.locator('.hero-actions a').evaluateAll((links) =>
    links.map((link) => {
      const { height, width } = link.getBoundingClientRect();
      return { height, width, display: getComputedStyle(link).display };
    }),
  );
  expect(actionSizes[0].height).toBeGreaterThanOrEqual(actionSizes[1].height);
  expect(actionSizes[0].width).toBe(actionSizes[1].width);
  expect(actionSizes.every(({ display }) => display === 'flex')).toBe(true);
  for (const i of [0, 1]) {
    await expect(heroLinks.nth(i)).toHaveCSS('text-decoration-line', 'none');
  }
  await expect(page.getByTestId('project-report')).toContainText('Project report');
  await expect(page.getByRole('heading', { name: 'Roadmap' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Latest updates' })).toBeVisible();
  await expect(page.getByTestId('project-landing').getByRole('link', { name: 'Play the demo' })).toHaveAttribute('href', '/demo');
  await expect(page.getByTestId('project-roadmap').locator('[data-status="shipped"]')).toHaveCount(5);
  await expect(page.getByTestId('project-roadmap').locator('[data-status="planned"]')).toHaveCount(3);
  await expect(page.getByTestId('project-updates').locator('li')).toHaveCount(3);
  await expect(page.locator('.tabs')).toHaveCount(0);
  await expect(page.locator('.menu-backdrop')).toBeVisible();
  const overflows = await page.getByTestId('project-landing').evaluate((root) => root.scrollWidth > root.clientWidth);
  expect(overflows).toBe(false);

  await page.goto('/demo?seed=4242');
  // The root card leads with the Wormage wordmark, not a NEW GAME heading
  // or an eyebrow label (#463).
  await expect(page.locator('.overlay-card .wordmark')).toBeVisible();
  await expect(page.locator('.overlay-card .wordmark')).toHaveText('WORMAGE');
  await expect(page.locator('.overlay-card .eyebrow')).toHaveCount(0);
  // The subtitle narrates the random backdrop biome (#457); every line
  // shares this closing clause, and the island line is pinned verbatim
  // in tests/unit/backdropLines.test.ts.
  await expect(page.locator('.overlay-card')).toContainText('Plenty of ways to miss spectacularly.');

  await page.getByTestId('btn-controls').click();
  await expect(page.getByTestId('controls-dialog')).toContainText(
    'Pick a binding, press its replacement. Reusing a key swaps assignments; Escape always cancels.',
  );
  await expectSingleColumn(page.getByTestId('controls-dialog').locator('.overlay-actions'));
  await expectWidthAtMost(page.getByTestId('controls-dialog'), 420);
  // No synonym eyebrow over the Controls title (#468).
  await expect(page.getByTestId('controls-dialog').locator('.eyebrow')).toHaveCount(0);
  await page.getByTestId('btn-close-bindings').click();

  await page.getByTestId('btn-settings').click();
  await expect(page.getByTestId('settings-dialog')).toContainText(
    'These apply to every match.',
  );
  // No synonym eyebrow over the Settings title (#468).
  await expect(page.getByTestId('settings-dialog').locator('.eyebrow')).toHaveCount(0);
  await expectSingleColumn(page.getByTestId('settings-dialog').locator('.overlay-actions'));
  await expectWidthAtMost(page.getByTestId('settings-dialog'), 420);
  await page.getByTestId('btn-close-settings').click();

  await page.getByTestId('btn-stages').click();
  await expect(page.getByTestId('stages-dialog')).toContainText(
    'Pick the next battlefield. Win to unlock the next deployment.',
  );
  await expectSingleColumn(page.getByTestId('stages-dialog').locator('.overlay-actions'));
  await expectWidthAtMost(page.getByTestId('stages-dialog'), 420);
  await page.getByTestId('stage-close').click();

  await page.getByTestId('btn-online').click();
  await expect(page.locator('.overlay-card')).toContainText(
    "Create a match and share its code, or enter a friend's code to join.",
  );
  await expectSingleColumn(page.locator('.overlay-card .overlay-actions'));
  await expectWidthAtMost(page.locator('.overlay-card'), 420);
  await page.getByTestId('btn-close-online').click();

  await page.getByTestId('btn-play').click();
  await expect(page.getByTestId('deathmatch-dialog')).toContainText('Set up your match');
  await page.getByTestId('btn-start-match').click();
  await expect(page.getByTestId('arena').locator('canvas')).toBeVisible();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
  if (test.info().project.name === 'desktop') await page.keyboard.press('p');
  else await page.getByTestId('btn-pause').click();
  await expect(page.getByTestId('btn-resume')).toBeVisible();
  await expect(page.locator('.pause-overlay')).toContainText(
    'The battle is paused. Clock, wind and fuses are frozen. Catch your breath, commander.',
  );
  await page.getByTestId('btn-report').click();
  await expect(page.getByTestId('bug-report-dialog')).toContainText(
    'Help the dev crew reproduce the blast.',
  );
  await expect(page.getByTestId('bug-report-dialog')).toContainText('Do not include personal information.');
  await expectSingleColumn(page.getByTestId('bug-report-dialog').locator('.overlay-actions'));
  await expectWidthAtMost(page.getByTestId('bug-report-dialog'), 420);
  await page.getByTestId('btn-cancel-report').click();

  await page.getByTestId('btn-resume').click();
  await page.evaluate(() => {
    (window as never as { __WORMAGE__: { engine: Engine } }).__WORMAGE__.engine.surrender();
  });
  await expect(page.getByTestId('result-screen')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('result-screen').getByRole('heading', { level: 1 })).toHaveText('Retreat!');
  await expect(page.getByTestId('result-reason')).not.toBeEmpty();
  await expect(page.locator('.result-actions .primary-btn')).toHaveCount(1);
  await expect(page.getByTestId('btn-change-setup')).toHaveCount(0);
  await expect(page.getByTestId('btn-main-menu')).toHaveText('Quit to main menu');
  await expect(page.getByTestId('result-screen').locator('.score-block, .result-meta')).toHaveCount(0);
  await expect(page.getByTestId('btn-copy-result')).toHaveCount(0);
  await expectSingleColumn(page.locator('.result-actions'));
  await expectWidthAtMost(page.getByTestId('result-screen'), 420);
});
