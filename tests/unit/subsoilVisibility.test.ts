import { describe, expect, test } from 'vitest';
import { SIGHT } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { CELL, COLS, Terrain, hasLineOfSight } from '../../src/game/terrain';

const openAir = () => false;

describe('line of sight (#491)', () => {
  test('open air is visible', () => {
    expect(hasLineOfSight(openAir, 100, 100, 700, 100)).toBe(true);
  });

  test('rock blocks the segment', () => {
    const wall = (x: number) => x >= 400;
    expect(hasLineOfSight(wall, 100, 100, 700, 100)).toBe(false);
  });

  test('range caps sight', () => {
    expect(hasLineOfSight(openAir, 0, 0, SIGHT.range - 10, 0, SIGHT.range)).toBe(true);
    expect(hasLineOfSight(openAir, 0, 0, SIGHT.range + 10, 0, SIGHT.range)).toBe(false);
  });

  test('island has no subsoil blocking the sky', () => {
    const island = new Terrain(4242, 'island');
    // The surface never rises above the sky band, so this ray is pure air.
    expect(island.lineOfSight(100, 20, 800, 20, SIGHT.range)).toBe(true);
  });

  test('corner crossings are symmetric', () => {
    const solid = (x: number, y: number) => Math.floor(x / CELL) === 1 && Math.floor(y / CELL) === 0;
    expect(hasLineOfSight(solid, 2, 2, 10, 10)).toBe(hasLineOfSight(solid, 10, 10, 2, 2));
  });

  test('carving bumps the terrain revision that invalidates sight caches', () => {
    const terrain = new Terrain(4242, 'island');
    const before = terrain.revision;
    terrain.carve(400, 400, 10);
    expect(terrain.revision).toBeGreaterThan(before);
  });
});

describe('player corridor sight (#491)', () => {
  // Open cave air with one rock wall at x=750, gapped only at the bottom
  // (y>=360): the straight line from the worm to the far side is blocked,
  // but the corridor path around the gap is short.
  function corridorScenario() {
    const engine = new GameEngine({ turnSeconds: 30, wind: 'off', difficulty: 'veteran', seed: 7, wormsPerTeam: 1 });
    engine.terrain.mask.fill(0);
    Object.assign(engine.terrain, { surfaceY: () => 100 });
    const col = Math.floor(750 / CELL);
    for (let y = 120; y <= 420; y += CELL) {
      if (y >= 360) continue;
      engine.terrain.mask[Math.floor(y / CELL) * COLS + col] = 1;
    }
    // Rock overhead at the worm's column: genuinely underground.
    engine.terrain.mask[Math.floor(100 / CELL) * COLS + Math.floor(600 / CELL)] = 1;
    const worm = engine.teams[0].worms[0];
    worm.x = 600;
    worm.y = 300;
    worm.onGround = false;
    return { engine, worm };
  }

  test('a point past a bend is seen by corridor distance, even airborne', () => {
    const { engine } = corridorScenario();
    expect(engine.terrain.lineOfSight(600, 289, 900, 300, SIGHT.range)).toBe(false);
    expect(engine.canActiveSee(900, 300)).toBe(true);
  });

  test('a point inside rock is never seen', () => {
    const { engine } = corridorScenario();
    expect(engine.canActiveSee(750, 300)).toBe(false);
  });

  test('a worm deep in an open surface crater keeps surface sight', () => {
    const { engine, worm } = corridorScenario();
    // No trench network and no rock overhead: a blast crater, not subsoil.
    Object.assign(engine.terrain, { shafts: [] });
    const col = Math.floor(worm.x / CELL);
    for (let cy = 0; cy < Math.floor(worm.y / CELL); cy += 1) engine.terrain.mask[cy * COLS + col] = 0;
    expect(worm.y - engine.terrain.surfaceY(worm.x)).toBeGreaterThan(11);
    expect(engine.canActiveSee(1800, 300)).toBe(true);
  });

  test('a point beyond corridor range around the bend is not seen', () => {
    const { engine } = corridorScenario();
    expect(engine.canActiveSee(600 + SIGHT.range + 300, 300)).toBe(false);
  });
});

describe('CPU target filtering (#491)', () => {
  const aiScopeIds = (engine: GameEngine, ai: unknown): string[] =>
    (engine as unknown as { aiScopeWorms: (w: unknown) => Array<{ id: string }> }).aiScopeWorms(ai).map((w) => w.id);
  function bury(engine: GameEngine, x: number, y: number) {
    // A rock ceiling makes the point subsoil, where sight is gated (#491).
    engine.terrain.mask[Math.floor((y - 40) / CELL) * COLS + Math.floor(x / CELL)] = 1;
  }

  function scenario() {
    const engine = new GameEngine({ turnSeconds: 30, wind: 'off', difficulty: 'veteran', seed: 7, wormsPerTeam: 1 });
    engine.terrain.mask.fill(0);
    // A low surface line keeps the test worms below ground, like a real cave.
    Object.assign(engine.terrain, { surfaceY: () => 100 });
    const ai = engine.teams[1].worms[0];
    const enemy = engine.teams[0].worms[0];
    ai.x = 600;
    ai.y = 300;
    enemy.x = 900;
    enemy.y = 300;
    bury(engine, ai.x, ai.y);
    bury(engine, enemy.x, enemy.y);
    return { engine, ai, enemy };
  }

  test('a visible enemy is a target', () => {
    const { engine, ai, enemy } = scenario();
    expect(aiScopeIds(engine, ai)).toContain(enemy.id);
  });

  test('an enemy behind rock is not a target', () => {
    const { engine, ai, enemy } = scenario();
    const row = Math.floor((300 - 11) / CELL);
    const col = Math.floor(750 / CELL);
    engine.terrain.mask[row * COLS + col] = 1;
    expect(aiScopeIds(engine, ai)).not.toContain(enemy.id);
  });

  test('a surface enemy behind a hill stays a target', () => {
    // No rock above either worm: ordinary artillery play is not blinded.
    const { engine, ai, enemy } = scenario();
    engine.terrain.mask.fill(0);
    const row = Math.floor((300 - 11) / CELL);
    const col = Math.floor(750 / CELL);
    engine.terrain.mask[row * COLS + col] = 1;
    expect(aiScopeIds(engine, ai)).toContain(enemy.id);
  });

  test('a surface worm cannot target a subsoil enemy even through open air', () => {
    const { engine, ai, enemy } = scenario();
    engine.terrain.mask.fill(0);
    bury(engine, enemy.x, enemy.y);
    expect(aiScopeIds(engine, ai)).not.toContain(enemy.id);
  });

  test('a CPU worm in an open-sky trench uses bounded LOS, not surface sight', () => {
    // Arctic seed 4242 trench step: no rock overhead in the worm's column,
    // but generated cave air — the CPU must look through openings only.
    const engine = new GameEngine({ turnSeconds: 30, wind: 'off', difficulty: 'veteran', seed: 4242, wormsPerTeam: 1, map: 'arctic' });
    const ai = engine.teams[1].worms[0];
    const enemy = engine.teams[0].worms[0];
    const step = engine.terrain.entranceCuts[6];
    ai.x = step.x;
    ai.y = step.y + step.radius - 6;
    enemy.x = 900;
    enemy.y = engine.terrain.surfaceY(900);
    expect(engine.terrain.lineOfSight(ai.x, ai.y - 11, enemy.x, enemy.y, SIGHT.range)).toBe(false);
    expect(aiScopeIds(engine, ai)).not.toContain(enemy.id);
  });

  test('an enemy beyond sight range is not a target', () => {
    const { engine, ai, enemy } = scenario();
    enemy.x = ai.x + SIGHT.range + 20;
    bury(engine, enemy.x, enemy.y);
    expect(aiScopeIds(engine, ai)).not.toContain(enemy.id);
  });
});
