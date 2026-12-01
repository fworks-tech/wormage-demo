import { expect, test } from 'vitest';
import { WATER_Y, clampWaterY, waterYFor } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { Terrain } from '../../src/game/terrain';
import type { MatchConfig, Phase, Projectile } from '../../src/game/types';

const SEED = 424242;
const DT = 1 / 60;

test('water level is per map, island keeps the classic line', () => {
  expect(waterYFor('island')).toBe(668);
  expect(waterYFor('island')).toBe(WATER_Y);
  expect(waterYFor()).toBe(WATER_Y);
  expect(waterYFor('canyon')).toBeGreaterThan(waterYFor('island'));
  // Inherited keys resolve to functions, not numbers: fall back to island.
  expect(waterYFor('constructor' as unknown as 'island')).toBe(WATER_Y);
  expect(waterYFor('toString' as unknown as 'island')).toBe(WATER_Y);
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

test('sea levels clamp into small worlds', () => {
  expect(clampWaterY(1150, 720)).toBe(672);
  expect(clampWaterY(668, 720)).toBe(668);
  expect(clampWaterY(1150, 2160)).toBe(1150);
  // The default test world is full-size, so generation is unchanged.
  expect(new Terrain(SEED, 'canyon').waterY).toBe(waterYFor('canyon'));
});

test('every shaft reaches both tunnel bands', () => {
  const terrain = new Terrain(SEED, 'canyon');
  const bands = [terrain.waterY - 130, terrain.waterY - 235];
  for (const shaftX of terrain.shafts) {
    const air: Array<[number, number]> = [];
    const seen = new Set<number>();
    const queue: Array<[number, number]> = [[Math.round(shaftX), Math.round(terrain.surfaceY(shaftX)) + 8]];
    while (queue.length > 0) {
      const [x, y] = queue.pop()!;
      if (x < 0 || x >= 3840 || y < 0 || y >= terrain.waterY) continue;
      const key = y * 10000 + x;
      if (seen.has(key)) continue;
      seen.add(key);
      if (terrain.isSolid(x, y)) continue;
      air.push([x, y]);
      queue.push([x - 4, y], [x + 4, y], [x, y - 4], [x, y + 4]);
    }
    for (const band of bands) {
      const reached = air.some(([, y]) => Math.abs(y - band) <= 43);
      expect(reached, `shaft ${shaftX} reaches band ${band}`).toBe(true);
    }
  }
});

test('generation cuts replay exactly the carved openings', () => {
  const terrain = new Terrain(SEED, 'canyon');
  expect(terrain.generationCuts.length).toBeGreaterThan(100);
  for (const cut of terrain.generationCuts) {
    expect(terrain.isSolid(cut.x, cut.y)).toBe(false);
  }
  expect(new Terrain(SEED, 'island').generationCuts).toHaveLength(0);
});

test('cavern projectiles are not culled above the water line', () => {
  const engine = new GameEngine({
    turnSeconds: 45,
    wind: 'light',
    difficulty: 'veteran',
    seed: SEED,
    wormsPerTeam: 1,
  } as MatchConfig);
  // Open air with a canyon sea level: the old y=760 cull killed shots here.
  Object.assign(engine.terrain, {
    isSolid: () => false,
    groundY: () => null,
    waterY: 1150,
    shafts: [],
  });
  const internals = engine as unknown as { projectiles: Projectile[]; phase: Phase };
  internals.phase = 'projectile';
  internals.projectiles.push({ id: 1, weapon: 'bazooka', teamId: 0, x: 2000, y: 800, vx: 0, vy: 100, age: 0, fuse: null, trailTimer: 0 });
  for (let i = 0; i < 10; i += 1) engine.update(DT);
  expect(internals.projectiles).toHaveLength(1);
  expect(internals.projectiles[0].y).toBeGreaterThan(800);
});

test('a rising worm bonks its head instead of landing in the ceiling', () => {
  const engine = new GameEngine({
    turnSeconds: 45,
    wind: 'light',
    difficulty: 'veteran',
    seed: SEED,
    wormsPerTeam: 1,
  } as MatchConfig);
  // Low slab over an open floor, like a 30 px tunnel roof.
  Object.assign(engine.terrain, {
    isSolid: (x: number, y: number) => y >= 500 || (x >= 300 && x <= 500 && y >= 420 && y <= 460),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = x >= 300 && x <= 500 ? [420, 500] : [500];
      for (const top of tops) if (fromY <= top && fromY + maxDown >= top) return top;
      return null;
    },
    waterY: WATER_Y,
    shafts: [],
  });
  const worm = engine.activeWorm!;
  worm.x = 400;
  worm.y = 500;
  worm.vy = -300;
  worm.onGround = false;
  let leftFloor = false;
  for (let i = 0; i < 40; i += 1) {
    engine.update(DT);
    if (worm.y < 490) leftFloor = true;
    // Feet never end up inside solid ground.
    expect(engine.terrain.isSolid(worm.x, worm.y - 1)).toBe(false);
  }
  expect(leftFloor).toBe(true);
  // Bonked, fell back, landed on the floor — never stuck in the slab.
  expect(worm.onGround).toBe(true);
  expect(worm.y).toBe(500);
});

test('a bonk into a gap shorter than the worm holds position', () => {
  const engine = new GameEngine({
    turnSeconds: 45,
    wind: 'light',
    difficulty: 'veteran',
    seed: SEED,
    wormsPerTeam: 1,
  } as MatchConfig);
  // 20 px gap between slab and floor: the 24 px body cannot fit.
  Object.assign(engine.terrain, {
    isSolid: (x: number, y: number) => y >= 500 || (x >= 300 && x <= 500 && y >= 460 && y <= 480),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = x >= 300 && x <= 500 ? [460, 500] : [500];
      for (const top of tops) if (fromY <= top && fromY + maxDown >= top) return top;
      return null;
    },
    waterY: WATER_Y,
    shafts: [],
  });
  const worm = engine.activeWorm!;
  worm.x = 400;
  worm.y = 490;
  worm.vy = -100;
  worm.onGround = false;
  engine.update(DT);
  // Head bonked, feet had nowhere legal to go: hold, no clipping, still airborne.
  expect(worm.y).toBe(490);
  expect(worm.vy).toBe(0);
  expect(worm.onGround).toBe(false);
  expect(engine.terrain.isSolid(worm.x, worm.y - 1)).toBe(false);
  // Gravity then drops the worm back onto the floor normally.
  for (let i = 0; i < 30; i += 1) engine.update(DT);
  expect(worm.onGround).toBe(true);
  expect(worm.y).toBe(500);
});
