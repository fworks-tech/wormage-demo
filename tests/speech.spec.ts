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
  // Wait until pause takes effect: every bubble's playback state freezes.
  const pausedKey = await speech(page).then((bubbles) =>
    bubbles.map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#'),
  );
  await page.waitForFunction(
    (expected) => {
      const actual = (window as never as { __WORMAGE__: { speech: () => Array<{ shown: string; phase: string; t: number }> } }).__WORMAGE__.speech().map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#');
      return actual === expected;
    },
    pausedKey,
  );
  const frozen = await speech(page);
  expect(frozen.map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#')).toBe(pausedKey);
  if (desktop()) await page.keyboard.press('p');
  else await page.getByTestId('btn-resume').click();
  // After resume at least one bubble advances its playback state.
  await page.waitForFunction(
    (expected) => {
      const actual = (window as never as { __WORMAGE__: { speech: () => Array<{ shown: string; phase: string; t: number }> } }).__WORMAGE__.speech().map((b) => `${b.shown}|${b.phase}|${b.t}`).join('#');
      return actual !== expected;
    },
    pausedKey,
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
