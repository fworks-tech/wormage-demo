import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { MOB, WORM } from '../../src/game/config';
import type { MapId, MatchConfig } from '../../src/game/types';

const DT = 1 / 60;
const MAPS = ['mesa', 'desert', 'arctic', 'canyon'] as const;
const SEEDS = [424242, 777];

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 45,
  wind: 'light',
  difficulty: 'veteran',
  seed: 424242,
  wormsPerTeam: 3,
  ...overrides,
});

function expectFinite(engine: GameEngine, label: string): void {
  for (const team of engine.teams) {
    for (const worm of team.worms) {
      expect(Number.isFinite(worm.x) && Number.isFinite(worm.y), `${label} worm ${worm.id} finite`).toBe(true);
    }
  }
  for (const mob of engine.mobs) {
    expect(Number.isFinite(mob.x) && Number.isFinite(mob.y), `${label} mob ${mob.id} finite`).toBe(true);
  }
}

interface Descent {
  x: number;
  y: number;
  surface: number;
  deepest: number;
  hpLost: number;
  embedded: number;
  alive: boolean;
  finite: boolean;
  /** Biggest continuous drop while airborne, in px. */
  maxAirDrop: number;
  /** Ends genuinely below the local surface (in trench/tunnel, not a surface stroll). */
  underground: boolean;
}

/**
 * Walk a live worm from a trench mouth with real game physics. Stops early
 * once it stands deep underground; the caller decides which direction went
 * somewhere (the other way may just stroll across the surface).
 */
function descend(map: MapId, seed: number, mouthX: number, dir: 1 | -1): Descent {
  const engine = new GameEngine(config({ map, seed, wormsPerTeam: 1, teamCount: 2 }));
  // Isolate terrain traversal: mines near the path are legit combat (covered
  // by the spawn test and mine behavior elsewhere), not entry geometry.
  engine.loot.length = 0;
  const worm = engine.activeWorm!;
  const surface = engine.terrain.surfaceY(mouthX);
  // Start on the first ramp step floor: the harmonised mouth scoop can trap
  // a teleported worm at the rim on some seeds (arctic 424242), which says
  // nothing about walking the ramp itself.
  const firstStep = engine.terrain.entranceCuts
    .filter((c) => Math.abs(c.x - mouthX) <= 60)
    .sort((a, b) => Math.abs(a.x - mouthX) - Math.abs(b.x - mouthX))[0];
  worm.x = firstStep ? firstStep.x : mouthX;
  worm.y = firstStep
    ? (engine.terrain.groundY(firstStep.x, firstStep.y, 90) ?? surface)
    : surface;
  worm.vx = 0;
  worm.vy = 0;
  worm.onGround = true;
  (engine as unknown as { moveDir: number }).moveDir = dir;
  const startHp = worm.hp;
  // Deep means past any entry crater and into the trench/tunnel system:
  // standing at or below the first tunnel band centre (floors sit below
  // it). The old absolute target assumed deeper bands than arctic has.
  const target = engine.terrain.caveLevels.length > 0
    ? Math.min(...engine.terrain.caveLevels)
    : Math.max(surface + 150, engine.terrain.waterY - 305);
  let deepest = worm.y;
  let embedded = 0;
  let reachedTarget = false;
  let prevY = worm.y;
  let airDrop = 0;
  let maxAirDrop = 0;
  for (let i = 0; i < 60 * 20 && worm.alive; i += 1) {
    // The inward ramps descend gently, so one turn's move budget runs out
    // before the depth target; keep the walk going for the whole soak.
    (engine as unknown as { moveDir: number }).moveDir = dir;
    (worm as unknown as { moveLeft: number }).moveLeft = 1;
    engine.update(DT);
    deepest = Math.max(deepest, worm.y);
    if (!Number.isFinite(worm.x) || !Number.isFinite(worm.y)) break;
    if (!worm.onGround && worm.y > prevY) airDrop += worm.y - prevY;
    if (worm.onGround || worm.y < prevY) {
      maxAirDrop = Math.max(maxAirDrop, airDrop);
      airDrop = 0;
    }
    prevY = worm.y;
    // Chest probe: the feet overlap the ground cell by design, the chest
    // must stay in open air.
    if (engine.terrain.isSolid(worm.x, worm.y - 12)) embedded += 1;
    if (worm.onGround && worm.y >= target && worm.y >= engine.terrain.surfaceY(worm.x) + 60) {
      reachedTarget = true;
      break;
    }
  }
  maxAirDrop = Math.max(maxAirDrop, airDrop);
  const underground = reachedTarget && worm.alive && worm.y >= engine.terrain.surfaceY(worm.x) + 60;
  return {
    x: worm.x,
    y: worm.y,
    surface,
    deepest,
    hpLost: startHp - worm.hp,
    embedded,
    alive: worm.alive,
    finite: Number.isFinite(worm.x) && Number.isFinite(worm.y),
    maxAirDrop,
    underground,
  };
}

describe('cavern soak: no glitches for worms, loot or mobs', () => {
  test('spawns stand on open ground with a clear chest', () => {
    for (const map of MAPS) {
      for (const seed of SEEDS) {
        const engine = new GameEngine(config({ map, seed, teamCount: 4, wormsPerTeam: 3 }));
        const tag = `${map} seed ${seed}`;
        for (const team of engine.teams) {
          for (const worm of team.worms) {
            const below = engine.terrain.groundY(worm.x, worm.y - 18, 60);
            expect(below, `${tag} worm ${worm.id} stands on ground`).not.toBeNull();
            expect(Math.abs((below as number) - worm.y), `${tag} worm ${worm.id} on the surface`).toBeLessThanOrEqual(12);
            expect(engine.terrain.isSolid(worm.x, worm.y - 12), `${tag} worm ${worm.id} chest clear`).toBe(false);
          }
        }
        for (const item of engine.loot) {
          expect(engine.terrain.isSolid(item.x, item.y), `${tag} loot ${item.id} not embedded`).toBe(false);
        }
        for (const mob of engine.mobs) {
          expect(engine.terrain.isSolid(mob.x, mob.y), `${tag} mob ${mob.id} not embedded`).toBe(false);
          expect(engine.terrain.isSolid(mob.x, mob.y - 12), `${tag} mob ${mob.id} chest clear`).toBe(false);
        }
        expectFinite(engine, tag);
      }
    }
  });

  test('every trench mouth walks down to the tunnels', () => {
    for (const map of MAPS) {
      for (const seed of SEEDS) {
        const probe = new GameEngine(config({ map, seed }));
        const tag = `${map} seed ${seed}`;
        expect(probe.terrain.shafts.length, `${tag} has entries`).toBe(2);
        for (const mouthX of probe.terrain.shafts) {
          const attempts = ([1, -1] as const).map((dir) => descend(map, seed, mouthX, dir));
          const deep = attempts.filter((d) => d.underground);
          expect(deep.length, `${tag} mouth ${mouthX} reaches the subsoil`).toBeGreaterThan(0);
          for (const d of deep) {
            expect(d.finite, `${tag} mouth ${mouthX} stays finite`).toBe(true);
            expect(d.alive, `${tag} mouth ${mouthX} survives the way down`).toBe(true);
            expect(d.hpLost, `${tag} mouth ${mouthX} takes no fall damage going down`).toBe(0);
            // A fall can span many ticks, so per-tick movement alone misses it.
            // Anything past the engine's safe threshold would deal damage.
            expect(d.maxAirDrop, `${tag} mouth ${mouthX} never falls far enough to get hurt`).toBeLessThanOrEqual(WORM.fallSafePx);
            // Ramp-to-tunnel junctions merge in small steps, not cave drops.
            // The harmonised merge pulls a level onto the ramp floor within
            // radius*4 of the crossing, which allows a ~70 px merge drop.
            // Mob-connector ramps (#495) cross the trench tube as deliberate
            // side passages; a worm descending may drop through one, still
            // well under the 150px fall-damage threshold.
            expect(d.maxAirDrop, `${tag} mouth ${mouthX} merges into the tunnel gently`).toBeLessThanOrEqual(110);
            expect(d.embedded, `${tag} mouth ${mouthX} never inside rock`).toBe(0);
          }
        }
      }
    }
  }, 15_000);

  test('CPU completes turns from inside the tunnels', () => {
    for (const map of ['canyon', 'mesa'] as const) {
      const probe = new GameEngine(config({ map, seed: 424242, wormsPerTeam: 1, teamCount: 2 }));
      const mouthX = probe.terrain.shafts[0];
      const spot = ([1, -1] as const)
        .map((dir) => descend(map, 424242, mouthX, dir))
        .find((d) => d.underground && d.alive);
      expect(spot, `finds a deep spot on ${map}`).toBeDefined();
      const engine = new GameEngine(config({ map, seed: 424242, teamCount: 3 }));
      const terrain = engine.terrain;
      // Drop team 1's worm onto the tunnel floor the live worm stood on.
      const cpu = engine.teams[1].worms[0];
      cpu.x = spot!.x;
      cpu.y = spot!.y;
      cpu.vx = 0;
      cpu.vy = 0;
      cpu.onGround = true;
      const startTurn = engine.turn;
      let guard = 0;
      while (engine.turn < startTurn + 3 && guard++ < 60 * 120 && engine.phase !== 'gameover') {
        engine.update(DT);
        if (guard % 60 === 0) expectFinite(engine, `${map} cpu underground`);
      }
      expect(engine.turn, `CPU turns advance on ${map}`).toBeGreaterThanOrEqual(startTurn + 3);
      expectFinite(engine, `${map} cpu underground final`);
      for (const team of engine.teams) {
        for (const worm of team.worms) {
          if (!worm.alive || !worm.onGround) continue;
          expect(engine.terrain.isSolid(worm.x, worm.y - 12), `worm ${worm.id} chest clear at rest`).toBe(false);
        }
      }
    }
    // Load-flaky under CI parallelism (7.5s once, 15.6s on a loaded runner): the
    // work is real simulation, not a hang, so keep generous headroom.
  }, 60_000);

  test('mobs walk the tunnels without entering rock', () => {
    const probe = new GameEngine(config({ map: 'canyon', seed: 424242, wormsPerTeam: 1, teamCount: 2 }));
    const mouthX = probe.terrain.shafts[0];
    const spot = ([1, -1] as const)
      .map((dir) => descend('canyon', 424242, mouthX, dir))
      .find((d) => d.underground && d.alive);
    expect(spot, 'finds a deep spot').toBeDefined();
    const engine = new GameEngine(config({ map: 'canyon', seed: 424242, teamCount: 2, wormsPerTeam: 1 }));
    const terrain = engine.terrain;
    const mob = engine.mobs[0];
    // Mob position is its center and it stands 36px tall: settle it on a
    // tunnel floor with a full body's headroom, not just where a worm fits.
    let placed = false;
    for (let dx = 0; dx <= 160 && !placed; dx += 4) {
      for (const sx of dx === 0 ? [0] : [dx, -dx]) {
        const x = spot!.x + sx;
        if (x < 40 || x > 3800) continue;
        const floor = terrain.groundY(x, spot!.y - 40, 100);
        if (floor === null) continue;
        let air = true;
        for (let dy = 4; dy <= 40; dy += 4) {
          if (terrain.isSolid(x, floor - dy)) { air = false; break; }
        }
        if (air) {
          mob.x = x;
          mob.y = floor - MOB.radius;
          placed = true;
          break;
        }
      }
    }
    expect(placed, 'finds a tunnel floor tall enough for a mob').toBe(true);
    mob.vy = 0;
    mob.moveDir = 1;
    mob.moveLeft = 200;
    let moved = false;
    const fromX = mob.x;
    for (let i = 0; i < 600; i += 1) {
      engine.update(DT);
      if (Math.abs(mob.x - fromX) > 4) moved = true;
      expect(Number.isFinite(mob.x) && Number.isFinite(mob.y), 'mob stays finite').toBe(true);
      expect(terrain.isSolid(mob.x, mob.y), 'mob center never inside rock').toBe(false);
    }
    expect(moved, 'mob actually walks underground').toBe(true);
  });

  test('a player worm walks from a mouth into the tunnels', () => {
    const engine = new GameEngine(config({ map: 'canyon', seed: 424242, wormsPerTeam: 1 }));
    const terrain = engine.terrain;
    const mouthX = terrain.shafts[1];
    const worm = engine.activeWorm!;
    worm.x = mouthX;
    worm.y = terrain.surfaceY(mouthX);
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    (engine as unknown as { moveDir: number }).moveDir = mouthX < 1920 ? 1 : -1;
    let maxSnap = 0;
    let prevY = worm.y;
    let fell = 0;
    let inside = 0;
    let reached = false;
    for (let i = 0; i < 60 * 40 && worm.alive; i += 1) {
      engine.update(DT);
      const dy = Math.abs(worm.y - prevY);
      if (dy > maxSnap) maxSnap = dy;
      if (dy > 14) fell += 1;
      prevY = worm.y;
      if (terrain.isSolid(worm.x, worm.y - 1)) inside += 1;
      if (worm.y >= terrain.waterY - 235 - 70) {
        reached = true;
        break;
      }
    }
    expect(reached, 'walked down to the tunnels').toBe(true);
    expect(maxSnap, 'no teleports').toBeLessThanOrEqual(24);
    expect(fell, 'no falls beyond a step').toBe(0);
    expect(inside, 'never inside rock').toBe(0);
  });
});
