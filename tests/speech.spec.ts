import { expect, test, type Page } from '@playwright/test';

const desktop = () => test.info().project.name === 'desktop';

const startMatch = async (page: Page) => {
  await page.goto('/?seed=4242');
  await page.getByTestId('btn-play').click();
  await page.getByTestId('btn-start-match').click();
  await expect(page.getByTestId('arena').locator('canvas')).toBeVisible();
  await page.waitForFunction(() => Boolean((window as never as { __WORMAGE__?: unknown }).__WORMAGE__));
};

const speech = (page: Page) =>
  page.evaluate(() => (window as never as { __WORMAGE__: { speech: () => Array<{ kind: string; text: string; shown: string; phase: string; t: number; wormId: string }> } }).__WORMAGE__.speech());

const endTurn = async (page: Page) => {
  if (desktop()) await page.keyboard.press('e');
  else await page.getByTestId('btn-end-turn').click();
};

test('human turns speak, CPU turns stay silent', async ({ page }) => {
  await startMatch(page);
  // First turn belongs to the human team: a turn bubble appears.
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech().length > 0);
  const lines = await speech(page);
  expect(lines.some((bubble) => bubble.kind === 'turn')).toBe(true);
  expect(lines.every((bubble) => bubble.kind !== 'turn' || bubble.wormId.startsWith('t0-'))).toBe(true);

  // Hand play to the CPU: no turn bubble may name a CPU worm.
  await endTurn(page);
  await page.waitForFunction(
    () => (window as never as { __WORMAGE__: { snapshot: () => { activeTeam: number } } }).__WORMAGE__.snapshot().activeTeam === 1,
  );
  const duringCpu = await speech(page);
  expect(duringCpu.every((bubble) => bubble.kind !== 'turn' || bubble.wormId.startsWith('t0-'))).toBe(true);
});

test('pause freezes bubbles and surrender victory speaks', async ({ page }) => {
  await startMatch(page);
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech().length > 0);
  if (desktop()) await page.keyboard.press('p');
  else await page.getByTestId('btn-pause').click();
  // Pause takes effect when the resume control owns the screen.
  await expect(page.getByTestId('btn-resume')).toBeVisible();
  const stateKey = (bubbles: Array<{ shown: string; phase: string; t: number }>) =>
    bubbles.map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#');
  const pausedKey = stateKey(await speech(page));
  // Span at least one renderer frame while paused: a ticker that keeps
  // advancing speech lands here, with no fixed sleep involved.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const frozenKey = stateKey(await speech(page));
  expect(frozenKey).toBe(pausedKey);
  if (desktop()) await page.keyboard.press('p');
  else await page.getByTestId('btn-resume').click();
  // After resume at least one bubble advances past the frozen baseline.
  await page.waitForFunction(
    (expected) => {
      const actual = (window as never as { __WORMAGE__: { speech: () => Array<{ shown: string; phase: string; t: number }> } }).__WORMAGE__.speech().map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#');
      return actual !== expected;
    },
    frozenKey,
  );

  // Surrender the CPU side so the human team wins: a victory bubble follows.
  await endTurn(page);
  await page.waitForFunction(
    () => (window as never as { __WORMAGE__: { snapshot: () => { activeTeam: number } } }).__WORMAGE__.snapshot().activeTeam === 1,
  );
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { surrender: () => void } } }).__WORMAGE__.engine.surrender());
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => Array<{ kind: string }> } }).__WORMAGE__.speech().some((b) => b.kind === 'victory'));
  const after = await speech(page);
  expect(after.some((b) => b.kind === 'victory' && (b.text === 'Island secured.' || b.text === 'Mic dropped.'))).toBe(true);
});

test('bubbles still render under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await startMatch(page);
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech().length > 0);
  const lines = await speech(page);
  expect(lines.length).toBeGreaterThan(0);
});

test('firing the weapon makes the shooter shout it', async ({ page }) => {
  await startMatch(page);
  await page.evaluate(() => (window as never as { __WORMAGE__: { engine: { fire: () => void } } }).__WORMAGE__.engine.fire());
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => Array<{ kind: string; wormId: string }> } }).__WORMAGE__.speech()
    .some((b) => b.kind === 'shout' && b.wormId.startsWith('t0-')));
});

test('an active bubble survives a viewport resize', async ({ page }) => {
  await startMatch(page);
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech().length > 0);
  await page.setViewportSize({ width: 900, height: 600 });
  // The scaler is recomputed per frame, so the bubble keeps rendering at the new size.
  await page.waitForFunction(() => (window as never as { __WORMAGE__: { speech: () => unknown[] } }).__WORMAGE__.speech().length > 0);
  expect((await speech(page)).length).toBeGreaterThan(0);
});
