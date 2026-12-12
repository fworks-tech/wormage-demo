import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { MOB, WEAPONS, DIFFICULTY } from '../../src/game/config';
import { planAiTurn } from '../../src/game/ai';
import type { MapId, MatchConfig } from '../../src/game/types';

const DT = 1 / 60;

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 45,
  wind: 'off',
  difficulty: 'veteran',
  seed: 424242,
  wormsPerTeam: 1,
  teamCount: 2,
  hotseat: true,
  ...overrides,
});

type Point = { x: number; y: number };

function los(engine: GameEngine, a: Point, b: Point): boolean {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  return (
    engine as unknown as {
      mobHasLineOfSight(mob: Point, worm: Point, distance: number): boolean;
    }
  ).mobHasLineOfSight(a, b, d);
}

/** Run the end of the turn so the hostile phase (mob orders + bites) fires. */
function hostilePhase(engine: GameEngine): void {
  engine.timeLeft = 0.001;
  engine.update(DT);
}

function tunnelFloor(engine: GameEngine, x: number, bandY: number): number | null {
  // groundY returns its start cell when the start is already solid, so step
  // down through the soil first until tunnel air opens up, then take its floor.
  const terrain = engine.terrain;
  let y = bandY - 70;
  while (y < bandY + 70 && terrain.isSolid(x, y)) y += 2;
  if (y >= bandY + 70) return null;
  return terrain.groundY(x, y, 140);
}

describe('cave awareness: mobs, mines and CPU respect rock', () => {
  test('a surface mob cannot bite a worm deep below it', () => {
    const engine = new GameEngine(config({ map: 'canyon' }));
    const terrain = engine.terrain;
    const worm = engine.teams[0].worms[0];
    const floor = tunnelFloor(engine, 2000, terrain.waterY - 235);
    expect(floor, 'tunnel floor exists').not.toBeNull();
    worm.x = 2000;
    worm.y = floor!;
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    const mob = engine.mobs[0];
    mob.x = 2000;
    mob.y = terrain.surfaceY(2000) - MOB.radius;
    const d = Math.hypot(worm.x - mob.x, worm.y - mob.y);
    expect(d, 'mob far above worm').toBeGreaterThan(MOB.attackRange);
    expect(los(engine, mob, worm), 'rock between them').toBe(false);
    hostilePhase(engine);
    expect(worm.hp, 'no bite through the rock').toBe(100);
    expect(worm.alive).toBe(true);
  });

  test('a mob cannot bite through a trench wall at melee range', () => {
    const engine = new GameEngine(config({ map: 'canyon' }));
    engine.loot.length = 0;
    const terrain = engine.terrain;
    const worm = engine.teams[0].worms[0];
    // Walk a few steps into the trench: below the rim, open air above.
    const mouthX = terrain.shafts[1];
    worm.x = mouthX;
    worm.y = terrain.surfaceY(mouthX);
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    // Ramps now descend inward toward the map centre from mouths near the
    // spawn bands, so walk toward the centre; the longer diagonal descent
    // needs more ticks to get below the rim.
    (engine as unknown as { moveDir: number }).moveDir = mouthX < 1920 ? 1 : -1;
    for (let i = 0; i < 60; i += 1) {
      (worm as unknown as { moveLeft: number }).moveLeft = 1;
      engine.update(DT);
    }
    (engine as unknown as { moveDir: number }).moveDir = 0;
    const depthBelowRim = worm.y - terrain.surfaceY(worm.x);
    expect(depthBelowRim, 'worm inside the trench').toBeGreaterThan(15);
    // Find a surface spot at melee range whose sight line crosses the wall.
    let placed = false;
    for (let dx = 25; dx <= 60 && !placed; dx += 5) {
      for (const sx of [dx, -dx]) {
        const mx = worm.x + sx;
        if (mx < 40 || mx > 3800) continue;
        const my = terrain.surfaceY(mx) - MOB.radius;
        if (terrain.isSolid(mx, my)) continue;
        const dd = Math.hypot(worm.x - mx, worm.y - my);
        if (dd > MOB.attackRange) continue;
        if (los(engine, { x: mx, y: my }, worm)) continue;
        const mob = engine.mobs[0];
        mob.x = mx;
        mob.y = my;
        placed = true;
        break;
      }
    }
    expect(placed, 'melee-range spot behind the trench wall').toBe(true);
    hostilePhase(engine);
    expect(worm.hp, 'no bite through the trench wall').toBe(100);
  });

  test('a mob bites a worm standing next to it in the open tunnel', () => {
    const engine = new GameEngine(config({ map: 'canyon' }));
    engine.loot.length = 0;
    const terrain = engine.terrain;
    const worm = engine.teams[0].worms[0];
    const floor = tunnelFloor(engine, 2000, terrain.waterY - 235);
    expect(floor, 'tunnel floor exists').not.toBeNull();
    worm.x = 2000;
    worm.y = floor!;
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    let placed = false;
    for (const dir of [1, -1] as const) {
      for (let dx = 20; dx <= 100 && !placed; dx += 5) {
        const mx = worm.x + dir * dx;
        const mf = tunnelFloor(engine, mx, worm.y - 20);
        if (mf === null || Math.abs(mf - worm.y) > 4) continue;
        if (terrain.isSolid(mx, mf - MOB.radius)) continue;
        const dd = Math.hypot(worm.x - mx, worm.y - (mf - MOB.radius));
        if (dd > MOB.attackRange) continue;
        if (!los(engine, { x: mx, y: mf - MOB.radius }, worm)) continue;
        const mob = engine.mobs[0];
        mob.x = mx;
        mob.y = mf - MOB.radius;
        placed = true;
        break;
      }
      if (placed) break;
    }
    expect(placed, 'adjacent tunnel spot with open sight').toBe(true);
    hostilePhase(engine);
    expect(worm.hp, 'melee bite lands in the open tunnel').toBe(100 - MOB.damage);
  });

  test('a surface mine does not arm for a worm in the tunnel below', () => {
    const engine = new GameEngine(config({ map: 'mesa' }));
    engine.loot.length = 0;
    engine.mobs.length = 0;
    // The crust rule keeps generated tunnels deeper than the mine fuse, so pin
    // the logic that must still hold after a blast opens a thin roof: a 60 px
    // gap between the surface slab and the tunnel floor, rock in between.
    Object.assign(engine.terrain, {
      isSolid: (_x: number, y: number) => (y >= 500 && y < 520) || y >= 560,
      groundY: (_x: number, fromY: number, maxDown = 260) => {
        for (const top of [500, 560]) if (fromY <= top && fromY + maxDown >= top) return top;
        return null;
      },
    });
    const worm = engine.teams[0].worms[0];
    // Keep the other team's worms out of the mine's 80 px fuse so the test
    // measures the rock between the mine and the tunnel worm.
    for (const team of engine.teams) {
      for (const other of team.worms) {
        if (other === worm) continue;
        other.x = 3500;
        other.y = 560;
        other.onGround = true;
      }
    }
    worm.x = 2000;
    worm.y = 560;
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    engine.loot.push({ id: 9999, x: 2000, y: 492, vx: 0, vy: 0, kind: 'mine', armed: false, fuse: 1.5, ammoGrant: 0 });
    for (let i = 0; i < 10; i += 1) engine.update(DT);
    const mine = engine.loot.find((l) => l.id === 9999)!;
    expect(mine.armed, 'mine stays asleep through rock').toBe(false);
    for (let i = 0; i < 60 * 3; i += 1) engine.update(DT);
    expect(worm.hp, 'no blast from above while caving').toBe(100);
  });

  test('a mine arms for a worm next to it in the same tunnel', () => {
    const engine = new GameEngine(config({ map: 'canyon' }));
    engine.loot.length = 0;
    const terrain = engine.terrain;
    const worm = engine.teams[0].worms[0];
    const floor = tunnelFloor(engine, 2000, terrain.waterY - 235);
    expect(floor, 'tunnel floor exists').not.toBeNull();
    worm.x = 2000;
    worm.y = floor!;
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = true;
    const mineFloor = tunnelFloor(engine, 2040, worm.y - 20);
    expect(mineFloor, 'mine floor exists').not.toBeNull();
    const minePos = { x: 2040, y: mineFloor! - 12 };
    expect(los(engine, minePos, { x: worm.x, y: worm.y - 12 }), 'open sight in the tunnel').toBe(true);
    engine.loot.push({ id: 9999, ...minePos, vx: 0, vy: 0, kind: 'mine', armed: false, fuse: 1.5, ammoGrant: 0 });
    for (let i = 0; i < 10; i += 1) engine.update(DT);
    const mine = engine.loot.find((l) => l.id === 9999)!;
    expect(mine.armed, 'mine arms with line of sight').toBe(true);
  });

  test('the CPU plans a real damaging shot inside a cave', () => {
    const engine = new GameEngine(config({ map: 'canyon' }));
    const terrain = engine.terrain;
    const shooterFloor = tunnelFloor(engine, 2000, terrain.waterY - 235);
    const targetFloor = tunnelFloor(engine, 2150, terrain.waterY - 235);
    expect(shooterFloor, 'shooter floor exists').not.toBeNull();
    expect(targetFloor, 'target floor exists').not.toBeNull();
    const shooter = { id: 'cpu', teamId: 1, x: 2000, y: shooterFloor!, hp: 100 };
    const enemy = { id: 'foe', teamId: 0, x: 2150, y: targetFloor!, hp: 100 };
    // No straight-line requirement: grenades arc over the tunnel's curves.
    // What matters is the planner finding a simulated damaging trajectory.
    const plan = planAiTurn({
      terrain,
      worm: shooter,
      worms: [shooter, enemy],
      ammo: { bazooka: Infinity, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 1 },
      wind: 0,
      timeLeft: 40,
      difficulty: DIFFICULTY.veteran,
      rng: () => 0.5,
      mines: [],
      mobBlockers: [],
    });
    expect(plan, 'CPU finds a shot in the cave').not.toBeNull();
    expect(WEAPONS[plan!.weapon].kind, 'the shot is a damaging weapon').not.toBe('utility');
  });
});
