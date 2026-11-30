import { expect, test } from 'vitest';
import { WATER_Y, waterYFor } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { Terrain } from '../../src/game/terrain';
import type { MatchConfig } from '../../src/game/types';

const SEED = 424242;

test('water level is per map, island keeps the classic line', () => {
  expect(waterYFor('island')).toBe(668);
  expect(waterYFor('island')).toBe(WATER_Y);
  expect(waterYFor()).toBe(WATER_Y);
  expect(waterYFor('canyon')).toBeGreaterThan(waterYFor('island'));
  for (const map of ['mesa', 'desert', 'arctic', 'canyon'] as const) {
    const y = waterYFor(map);
    expect(y).toBeGreaterThan(400);
    expect(y).toBeLessThan(1600);
  }
});

test('island generation is unchanged: classic water, no shafts', () => {
  const terrain = new Terrain(SEED, 'island');
  expect(terrain.waterY).toBe(668);
  expect(terrain.shafts).toHaveLength(0);
});

test('cavern shafts connect the surface to the subsoil', () => {
  const terrain = new Terrain(SEED, 'canyon');
  expect(terrain.shafts).toHaveLength(2);
  const deepest = terrain.waterY - 235 + 40;
  for (const shaftX of terrain.shafts) {
    // Mouth open just under the surface, column open past the lowest tunnel.
    expect(terrain.isSolid(shaftX, terrain.surfaceY(shaftX) + 10)).toBe(false);
    expect(terrain.isSolid(shaftX, deepest)).toBe(false);
    // The first solid below the surface is the cavern floor, far down.
    const floor = terrain.groundY(shaftX, 0, terrain.waterY);
    expect(floor).not.toBeNull();
    expect(floor!).toBeGreaterThan(terrain.surfaceY(shaftX) + 100);
  }
  // Control: the same columns on island never go deep.
  const island = new Terrain(SEED, 'island');
  for (const shaftX of terrain.shafts) {
    const floor = island.groundY(shaftX, 0, island.waterY);
    expect(floor).not.toBeNull();
    expect(floor!).toBeLessThan(island.surfaceY(shaftX) + 40);
  }
});

test('canyon spawns keep clear of shaft mouths', () => {
  const config: MatchConfig = {
    turnSeconds: 45,
    wind: 'light',
    difficulty: 'veteran',
    seed: SEED,
    wormsPerTeam: 3,
    map: 'canyon',
  };
  const engine = new GameEngine(config);
  expect(engine.terrain.waterY).toBe(waterYFor('canyon'));
  expect(engine.snapshot().waterLevel).toBe(waterYFor('canyon'));
  for (const team of engine.teams) {
    for (const worm of team.worms) {
      for (const shaft of engine.terrain.shafts) {
        expect(Math.abs(worm.x - shaft)).toBeGreaterThanOrEqual(48);
      }
      // Nobody starts trapped underground.
      expect(worm.y).toBeLessThan(engine.terrain.surfaceY(worm.x) + 40);
    }
  }
  for (const item of engine.loot) {
    for (const shaft of engine.terrain.shafts) {
      expect(Math.abs(item.x - shaft)).toBeGreaterThanOrEqual(48);
    }
  }
});
