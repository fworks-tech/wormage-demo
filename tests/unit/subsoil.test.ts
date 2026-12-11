import { expect, test } from 'vitest';
import { CAVE_CLEARANCE, CRUST_MIN, WATER_BY_MAP, WATER_Y, WORLD_H, WORLD_W, clampWaterY, waterYFor } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { CELL, COLS, ROWS, Terrain } from '../../src/game/terrain';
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

test('cave layout is per map: arctic and mesa are one wide level', () => {
  expect(new Terrain(SEED, 'island').caveLevels).toHaveLength(0);
  expect(new Terrain(SEED, 'arctic').caveLevels).toHaveLength(1);
  expect(new Terrain(SEED, 'mesa').caveLevels).toHaveLength(1);
  expect(new Terrain(SEED, 'canyon').caveLevels).toHaveLength(2);
});

test('entrance light seeds at the trench mouths and reaches the caves', () => {
  // Island has no shafts: nothing is entrance-lit.
  expect(new Terrain(SEED, 'island').entranceDistances().every((d) => d === -1)).toBe(true);
  for (const map of ['mesa', 'desert', 'arctic', 'canyon'] as const) {
    const terrain = new Terrain(SEED, map);
    const dist = terrain.entranceDistances();
    for (const shaftX of terrain.shafts) {
      const cx = Math.floor(shaftX / CELL);
      let best = Infinity;
      for (let cy = 0; cy < ROWS; cy += 1) {
        const d = dist[cy * COLS + cx];
        if (d >= 0) best = Math.min(best, d);
      }
      expect(best, `${map} mouth at ${shaftX} is not a seed`).toBe(0);
    }
    // Sealed pockets were repaired at generation, so every wide cut is lit.
    for (const cut of terrain.generationCuts) {
      if (cut.radius < 20) continue;
      const d = dist[((cut.y / CELL) | 0) * COLS + ((cut.x / CELL) | 0)];
      expect(d, `${map} cut at (${Math.round(cut.x)},${Math.round(cut.y)}) is not entrance-lit`).toBeGreaterThanOrEqual(0);
    }
  }
}, 20000);

test('tunnel and hall cuts keep the crust and stay above the water', () => {
  for (const map of ['mesa', 'desert', 'arctic', 'canyon'] as const) {
    for (const seed of [SEED, 777, 1]) {
      const terrain = new Terrain(seed, map);
      for (const cut of terrain.generationCuts) {
        // Entry trenches are deliberately open to the sky and use radius <= 18.
        if (cut.radius < 20) continue;
        for (let dx = -cut.radius; dx <= cut.radius; dx += 4) {
          const x = cut.x + dx;
          const top = cut.y - Math.sqrt(Math.max(0, cut.radius * cut.radius - dx * dx));
          expect(
            top,
            `${map} seed ${seed} cut at (${Math.round(x)},${Math.round(top)}) keeps the crust`,
            // 0.01 for the float union bound: the circle edge is computed per dx.
          ).toBeGreaterThanOrEqual(terrain.surfaceY(x) + CRUST_MIN - 0.01);
        }
        expect(cut.y + cut.radius, `${map} seed ${seed} cut floor stays above water`).toBeLessThanOrEqual(terrain.waterY - 60);
      }
    }
  }
}, 20000);

test('tunnels keep room for a mob body and a projectile arc', () => {
  for (const map of ['mesa', 'desert', 'arctic', 'canyon'] as const) {
    for (const seed of [SEED, 777]) {
      const terrain = new Terrain(seed, map);
      for (const cut of terrain.generationCuts) {
        if (cut.radius < 20) continue;
        // The 4 px cell grid still lands inside the 24 px minimum radius at
        // CAVE_CLEARANCE from the centre.
        for (const [dx, dy] of [[CAVE_CLEARANCE, 0], [-CAVE_CLEARANCE, 0], [0, CAVE_CLEARANCE], [0, -CAVE_CLEARANCE]] as const) {
          expect(
            terrain.isSolid(cut.x + dx, cut.y + dy),
            `${map} seed ${seed} cut at (${Math.round(cut.x)},${Math.round(cut.y)}) clears ${dx},${dy}`,
          ).toBe(false);
        }
      }
    }
  }
}, 20000);

test('painted surface and collision surface agree within half a cell', () => {
  for (const map of ['island', 'mesa', 'arctic', 'canyon'] as const) {
    const terrain = new Terrain(SEED, map);
    // Sample cell centres, the exact x the mask was built from; at an arbitrary
    // x the 4 px cell adds up to one slope-dependent cell of horizontal error.
    for (let x = 2; x < WORLD_W; x += 4) {
      if (terrain.shelves.some((s) => Math.abs(x - s.x) <= s.rx + 4)) continue;
      // Trench mouths carve the surface open on purpose; the ramp runs far, so
      // keep a wide berth instead of guessing its extent.
      if (terrain.shafts.some((s) => Math.abs(x - s) < 400)) continue;
      const top = terrain.groundY(x, 0, terrain.waterY);
      expect(top, `${map} x ${x} has ground`).not.toBeNull();
      expect(
        Math.abs((top as number) - terrain.surfaceY(x)),
        `${map} x ${x} painter and mask agree`,
      ).toBeLessThanOrEqual(2);
    }
  }
});

test('every carved cave pocket is reachable from the trench mouths', () => {
  for (const map of ['mesa', 'desert', 'arctic', 'canyon'] as const) {
    for (const seed of [424242, 10]) {
      const terrain = new Terrain(seed, map);
      // Flood from the mouths at cell resolution.
      const reached = new Set<number>();
      const queue: Array<[number, number]> = terrain.shafts.map((x) => [x, Math.ceil((terrain.surfaceY(x) + 2) / 4) * 4]);
      while (queue.length > 0) {
        const [x, y] = queue.pop()!;
        if (x < 0 || x >= WORLD_W || y < 0 || y >= terrain.waterY) continue;
        const key = y * 10000 + x;
        if (reached.has(key)) continue;
        reached.add(key);
        if (terrain.isSolid(x, y)) continue;
        queue.push([x - 4, y], [x + 4, y], [x, y - 4], [x, y + 4]);
      }
      for (let x = 40; x < WORLD_W - 40; x += 8) {
        const start = Math.ceil((terrain.surfaceY(x) + 40) / 4) * 4;
        for (let y = start; y < terrain.waterY - 8; y += 4) {
          if (terrain.isSolid(x, y)) continue;
          expect(reached.has(y * 10000 + x), `${map} seed ${seed} air at (${x},${y}) reaches a mouth`).toBe(true);
        }
      }
    }
  }
}, 30000);

const maskHash = (mask: Uint8Array): number => {
  let h = 0x811c9dc5;
  for (const b of mask) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
};

test('island mask is pinned', () => {
  // Island is the classic map: any change here is a rules change. The hashes
  // were regenerated when surface smoothing landed (ENGINE_VERSION 6) and when
  // the world height was cut to 2x (#416); they guard against accidental drift.
  expect([424242, 777, 1].map((seed) => maskHash(new Terrain(seed, 'island').mask))).toEqual([
    431752914, 2653432308, 946750235,
  ]);
});

test('cavern entries are walkable ramps, not pits', () => {
  const terrain = new Terrain(SEED, 'canyon');
  expect(terrain.shafts).toHaveLength(2);
  for (const mouthX of terrain.shafts) {
    // Mouth breaks the surface: some air within a step below it.
    const top = Math.round(terrain.surfaceY(mouthX));
    let open = false;
    for (let y = top; y <= top + 12; y += 2) open = open || !terrain.isSolid(mouthX, y);
    expect(open).toBe(true);
    // No vertical pit at the mouth column: the air run below the opening
    // stays short (the sky and the funnel above do not count).
    let run = 0;
    let maxRun = 0;
    for (let y = top; y < terrain.waterY; y += 4) {
      run = terrain.isSolid(mouthX, y) ? 0 : run + 4;
      maxRun = Math.max(maxRun, run);
    }
    expect(maxRun).toBeLessThan(150);
    // A worm can walk down from the mouth to the tunnels in small steps.
    // Arriving inside a tunnel band (open ground, no floor in reach) counts:
    // the max-step bound already proves nobody fell to get there. The envelope
    // covers the full carved air (sway 38 + radius 28, plus cell margin).
    const bands = terrain.caveLevels;
    const inBand = (y: number) => bands.some((b) => Math.abs(y - b) <= 66);
    let reached = false;
    let maxStep = 0;
    for (const dir of [1, -1]) {
      let x = mouthX;
      let y = Math.round(terrain.surfaceY(mouthX));
      let dirMax = 0;
      let dirReached = false;
      for (let step = 0; step < 600; step += 1) {
        const nx = x + dir * 4;
        const ground = terrain.groundY(nx, y - 18, 60);
        if (ground === null) {
          if (inBand(y)) dirReached = true;
          break;
        }
        if (Math.abs(ground - y) > 12) break;
        dirMax = Math.max(dirMax, Math.abs(ground - y));
        x = nx;
        y = ground;
        if (inBand(y)) {
          dirReached = true;
          break;
        }
      }
      if (dirReached) {
        reached = true;
        maxStep = dirMax;
        break;
      }
    }
    expect(maxStep).toBeLessThanOrEqual(12);
    expect(reached).toBe(true);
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
  // Relocation never drops a worm: every team keeps its full roster.
  expect(engine.teams.map((team) => team.worms.length)).toEqual([3, 3]);
});

test('sea levels clamp into small worlds', () => {
  expect(clampWaterY(1150, 720)).toBe(672);
  expect(clampWaterY(668, 720)).toBe(668);
  expect(clampWaterY(1150, WORLD_H)).toBe(1150);
  // The default test world is full-size, so generation is unchanged.
  expect(new Terrain(SEED, 'canyon').waterY).toBe(waterYFor('canyon'));
});

test('every map sea level fits the world with margin', () => {
  // A future deeper map must not be silently clamped by clampWaterY.
  for (const level of Object.values(WATER_BY_MAP)) {
    expect(level).toBeLessThanOrEqual(WORLD_H - 48);
    expect(clampWaterY(level)).toBe(level);
  }
});

test('every shaft reaches both tunnel bands', () => {
  const terrain = new Terrain(SEED, 'canyon');
  const bands = terrain.caveLevels;
  for (const shaftX of terrain.shafts) {
    const air: Array<[number, number]> = [];
    const seen = new Set<number>();
    // Start inside the mouth scoop (first carve circle always covers this).
    const queue: Array<[number, number]> = [[shaftX, terrain.surfaceY(shaftX) + 2]];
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
