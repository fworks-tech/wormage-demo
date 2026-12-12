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
});

describe('CPU target filtering (#491)', () => {
  function bury(engine: GameEngine, x: number, y: number) {
    // A rock ceiling makes the point subsoil, where sight is gated (#491).
    engine.terrain.mask[Math.floor((y - 40) / CELL) * COLS + Math.floor(x / CELL)] = 1;
  }

  function scenario() {
    const engine = new GameEngine({ turnSeconds: 30, wind: 'off', difficulty: 'veteran', seed: 7, wormsPerTeam: 1 });
    engine.terrain.mask.fill(0);
    const ai = engine.teams[1].worms[0];
    const enemy = engine.teams[0].worms[0];
    ai.x = 600;
    ai.y = 300;
    enemy.x = 900;
    enemy.y = 300;
    bury(engine, enemy.x, enemy.y);
    return { engine, ai, enemy };
  }

  test('a visible enemy is a target', () => {
    const { engine, ai, enemy } = scenario();
    expect((engine as any).aiScopeWorms(ai).map((w: { id: string }) => w.id)).toContain(enemy.id);
  });

  test('an enemy behind rock is not a target', () => {
    const { engine, ai, enemy } = scenario();
    const row = Math.floor((300 - 11) / CELL);
    const col = Math.floor(750 / CELL);
    engine.terrain.mask[row * COLS + col] = 1;
    expect((engine as any).aiScopeWorms(ai).map((w: { id: string }) => w.id)).not.toContain(enemy.id);
  });

  test('a surface enemy behind a hill stays a target', () => {
    // No rock above either worm: ordinary artillery play is not blinded.
    const { engine, ai, enemy } = scenario();
    engine.terrain.mask.fill(0);
    const row = Math.floor((300 - 11) / CELL);
    const col = Math.floor(750 / CELL);
    engine.terrain.mask[row * COLS + col] = 1;
    expect((engine as any).aiScopeWorms(ai).map((w: { id: string }) => w.id)).toContain(enemy.id);
  });

  test('an enemy beyond sight range is not a target', () => {
    const { engine, ai, enemy } = scenario();
    enemy.x = ai.x + SIGHT.range + 20;
    bury(engine, enemy.x, enemy.y);
    expect((engine as any).aiScopeWorms(ai).map((w: { id: string }) => w.id)).not.toContain(enemy.id);
  });
});
