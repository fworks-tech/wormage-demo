import { expect, test } from 'vitest';
import { aimPoint } from '../../src/game/aim';
import {
  chooseRetreat,
  clampAngle,
  firingPositions,
  isUsefulAiShot,
  exploreValue,
  needsRope,
  pickupValue,
  planAiShot,
  planAiTurn,
  planRopeClimb,
  previewFlight,
  simBodies,
  simulateShot,
} from '../../src/game/ai';
import { AI, AIM, CPU_PROFILES, DIFFICULTY, JUMP_REACH, RETREAT_SECONDS, ROPE, WATER_Y, WEAPONS, WORM, profileWeights } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { Terrain } from '../../src/game/terrain';
import type { MatchConfig } from '../../src/game/types';
import { terrain } from './terrainFixture';

test('reticle sits on the fixed-radius circle in open air', () => {
  const point = aimPoint(terrain(), 400, 500, -0.5);
  expect(point.hitTerrain).toBe(false);
  const distance = Math.hypot(point.x - 400, point.y - (500 - 14));
  expect(distance).toBeCloseTo(AIM.radius, 0);
});

test('reticle stops on terrain inside the circle', () => {
  const point = aimPoint(terrain(440), 400, 500, -0.2);
  expect(point.hitTerrain).toBe(true);
  const distance = Math.hypot(point.x - 400, point.y - (500 - 14));
  expect(distance).toBeLessThan(AIM.radius);
});

test('reticle never leaves the radius, even aiming along the floor', () => {
  const point = aimPoint(terrain(), 1260, 500, -0.08);
  const distance = Math.hypot(point.x - 1260, point.y - (500 - 14));
  expect(distance).toBeLessThanOrEqual(AIM.radius + 1);
});

test('a shot stops on the first worm in its path', () => {
  const open = simulateShot(terrain(), 418, 486, 0, 1, 'shotgun', 0);
  const blocked = simulateShot(terrain(), 418, 486, 0, 1, 'shotgun', 0, null, false, [
    { x: 700, y: 500 },
  ]);
  expect(open.x).toBeGreaterThan(900);
  expect(blocked.x).toBeGreaterThan(660);
  expect(blocked.x).toBeLessThan(700);
  expect(blocked.valid).toBe(true);
});

const ammo = { bazooka: Infinity, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 1 } as const;

const plan = (wormX: number, enemyX: number) => {
  const worm = { id: 'a', teamId: 0, x: wormX, y: 500 };
  const enemy = { id: 'b', teamId: 1, x: enemyX, y: 500 };
  return planAiTurn({
    terrain: terrain(),
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
};

test('AI firing positions never require more than one jump', () => {
  // A 80 px step: too high to jump (the jump apex is about 58 px), but inside
  // the old 90 px window.
  const ledge = {
    isSolid: (x: number, y: number) => y >= (x >= 460 ? 420 : 500),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const top = x >= 460 ? 420 : 500;
      const start = Math.max(top, Math.ceil(fromY / 4) * 4);
      return start <= fromY + maxDown ? start : null;
    },
    waterY: WATER_Y,
  };
  const positions = firingPositions(ledge, { id: 'a', teamId: 0, x: 400, y: 500 }, 400);

  expect(positions.length).toBeGreaterThan(0);
  for (const position of positions) {
    expect(500 - position.y).toBeLessThanOrEqual(JUMP_REACH);
  }
});

test('AI firing positions keep the ground under a shelf', () => {
  const shelf = {
    isSolid: (x: number, y: number) => y >= 500 || (x >= 300 && x <= 500 && y >= 300 && y <= 340),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const shelfTop = x >= 300 && x <= 500 ? 300 : 500;
      if (fromY <= shelfTop && fromY + maxDown >= shelfTop) return shelfTop;
      if (fromY <= 500 && fromY + maxDown >= 500) return 500;
      return null;
    },
    waterY: WATER_Y,
  };
  const positions = firingPositions(shelf, { id: 'a', teamId: 0, x: 400, y: 500 }, 0, ROPE.range);

  expect(positions.some((position) => position.x === 400 && position.y === 500)).toBe(true);
  expect(positions.some((position) => position.x === 400 && position.y === 300)).toBe(false);
});

test('rope reach expands AI firing positions to high ledges', () => {
  const ledge = {
    isSolid: (x: number, y: number) => y >= (x >= 460 ? 420 : 500),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const top = x >= 460 ? 420 : 500;
      const start = Math.max(top, Math.ceil(fromY / 4) * 4);
      return start <= fromY + maxDown ? start : null;
    },
    waterY: WATER_Y,
  };
  const positions = firingPositions(ledge, { id: 'a', teamId: 0, x: 400, y: 500 }, 400, ROPE.range);

  expect(positions.some((position) => position.y === 420)).toBe(true);
  expect(positions.every((position) => 500 - position.y <= ROPE.range)).toBe(true);
});

test('the AI finds a rope anchor above a ledge it cannot jump', () => {
  const wall = {
    isSolid: (_x: number, y: number) => y >= 500 || _x >= 520,
    groundY: (_x: number, fromY: number, maxDown = 260) =>
      fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };

  const plan = planRopeClimb(wall, { id: 'a', teamId: 0, x: 400, y: 500 }, 520, 420);

  expect(plan).not.toBeNull();
  expect(plan!.anchorX).toBeGreaterThanOrEqual(520);
  expect(plan!.anchorY).toBeLessThanOrEqual(400);
  expect(plan!.length).toBeLessThanOrEqual(ROPE.range);
});

test('the AI finds no rope anchor in open air or beyond range', () => {
  const open = { isSolid: () => false, groundY: () => null, waterY: WATER_Y };
  expect(planRopeClimb(open, { id: 'a', teamId: 0, x: 400, y: 500 }, 520, 420)).toBeNull();

  const farWall = {
    isSolid: (x: number, y: number) => y >= 500 || x >= 900,
    groundY: (_x: number, fromY: number, maxDown = 260) =>
      fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };
  expect(planRopeClimb(farWall, { id: 'a', teamId: 0, x: 400, y: 500 }, 900, 420)).toBeNull();
});

const impactOf = (turn: NonNullable<ReturnType<typeof plan>>, targetX: number) => {
  const def = WEAPONS[turn.weapon];
  const impact = simulateShot(
    terrain(),
    turn.fireX + Math.cos(turn.angle) * 18,
    turn.fireY - 14 + Math.sin(turn.angle) * 18,
    turn.angle,
    turn.power,
    turn.weapon,
    0,
    def.fuse,
    def.bounces,
    [{ x: targetX, y: 500 }],
  );
  return impact.valid ? Math.hypot(impact.x - targetX, impact.y - (500 - 13)) : Infinity;
};

/** Flat ground at y = 500 with solid vertical walls spanning body height. */
const walled = (...walls: Array<[number, number]>) => ({
  isSolid: (x: number, y: number) => y >= 500 || walls.some(([from, to]) => x >= from && x <= to),
  groundY: (_x: number, fromY: number, maxDown = 260) =>
    fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
  waterY: WATER_Y,
});

const enemy = { id: 'b', teamId: 1, x: 440, y: 500 };

test('the legacy fallback rejects a shot that only hits terrain', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const target = { id: 'b', teamId: 1, x: 200, y: 500 };
  const shot = planAiShot(walled([300, 360]), shooter, [shooter, target], 0, { angleError: 0, powerError: 0 }, () => 0.5);

  expect(shot).toBeNull();
});

test('the legacy fallback still finds a damaging shot in the open', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const target = { id: 'b', teamId: 1, x: 900, y: 500 };
  const shot = planAiShot(terrain(), shooter, [shooter, target], 0, { angleError: 0, powerError: 0 }, () => 0.5);

  expect(shot).not.toBeNull();
  const impact = simulateShot(
    terrain(),
    shooter.x + Math.cos(shot!.angle) * 18,
    shooter.y - 14 + Math.sin(shot!.angle) * 18,
    shot!.angle,
    shot!.power,
    'bazooka',
    0,
    null,
    false,
    [target],
  );
  expect(Math.hypot(impact.x - target.x, impact.y - (target.y - 13))).toBeLessThanOrEqual(
    WEAPONS.bazooka.radius + WORM.radius,
  );
});

test('the legacy fallback rejects rookie jitter that removes all damage', () => {
  const shooter = { id: 'a', teamId: 0, x: 100, y: 500 };
  const target = { id: 'b', teamId: 1, x: 500, y: 500 };
  expect(planAiShot(terrain(), shooter, [shooter, target], 0, { angleError: 0, powerError: 0 }, () => 0.5)).not.toBeNull();
  expect(planAiShot(terrain(), shooter, [shooter, target], 0, DIFFICULTY.rookie, () => 1)).toBeNull();
});

test('the AI rejects a plan when rookie jitter removes all damage', () => {
  const worm = { id: 'a', teamId: 0, x: 100, y: 500 };
  const target = { id: 'b', teamId: 1, x: 700, y: 500 };
  const input = {
    terrain: terrain(),
    worm,
    worms: [worm, target],
    ammo: { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 },
    wind: 0,
    timeLeft: 45,
  };
  expect(planAiTurn({ ...input, difficulty: { angleError: 0, powerError: 0 }, rng: () => 0.5 })).not.toBeNull();

  expect(planAiTurn({ ...input, difficulty: DIFFICULTY.rookie, rng: () => 1 })).toBeNull();
});

test('the aim preview traces an arc for a fuse-less weapon', () => {
  const points = previewFlight(terrain(), 400, 486, -0.6, 0.8, 'bazooka', 0);
  expect(points.length).toBeGreaterThan(3);
  expect(new Set(points.map((p) => `${p.x.toFixed(2)}:${p.y.toFixed(2)}`)).size).toBe(points.length);
});

test('a fused preview ends on the detonation point', () => {
  const points = previewFlight(terrain(), 400, 486, -0.6, 0.8, 'grenade', 0);
  const end = simulateShot(
    terrain(),
    400,
    486,
    -0.6,
    0.8,
    'grenade',
    0,
    WEAPONS.grenade.fuse,
    WEAPONS.grenade.bounces,
  );
  const last = points.at(-1)!;
  expect(Math.hypot(last.x - end.x, last.y - end.y)).toBeLessThan(3);
});

test('the aim clamp uses the configured limits', () => {
  expect(clampAngle(0)).toBe(AIM.max);
  expect(clampAngle(-Math.PI)).toBe(AIM.min);
});

test('the AI never retreats through a wall to escape its own blast', () => {
  // The best blast-safe spot is left of the wall, but the worm cannot get there.
  const spot = chooseRetreat(
    walled([300, 330]),
    { x: 400, y: 500 },
    [enemy],
    { x: 400, y: 492 },
    95,
    RETREAT_SECONDS,
  );
  expect(spot).not.toBeNull();
  expect(spot!).toBeGreaterThan(400);
});

test('the AI finds no retreat spot when every blast-safe spot is walled off', () => {
  const spot = chooseRetreat(
    walled([300, 330], [470, 500]),
    { x: 400, y: 500 },
    [enemy],
    { x: 400, y: 492 },
    95,
    RETREAT_SECONDS,
  );
  expect(spot).toBeNull();
});

test('AI picks a weapon and a firing spot whose real shot lands on the enemy', () => {
  const turn = plan(200, 900);
  expect(turn).not.toBeNull();
  expect(turn!.weapon).not.toBe('dynamite');
  expect(impactOf(turn!, 900)).toBeLessThan(70);
});

test('AI prefers the two-pellet shotgun over the bazooka at close range', () => {
  const worm = { id: 'a', teamId: 0, x: 400, y: 500 };
  const target = { id: 'b', teamId: 1, x: 550, y: 500 };
  const turn = planAiTurn({
    terrain: terrain(),
    worm,
    worms: [worm, target],
    ammo: { ...ammo, grenade: 0, dynamite: 0, medkit: 0, shield: 0 },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });

  expect(turn?.weapon).toBe('shotgun');
});

test('AI aims at an enemy on its left, not away from it', () => {
  const turn = plan(900, 200);
  expect(turn).not.toBeNull();
  expect(impactOf(turn!, 200)).toBeLessThan(70);
});

test('AI retreats away from the enemy after firing', () => {
  const turn = plan(200, 900);
  expect(turn).not.toBeNull();
  expect(Math.abs(turn!.retreatX - 900)).toBeGreaterThan(Math.abs(turn!.fireX - 900));
});

test('AI drops dynamite at point-blank only when it can escape the blast', () => {
  const worm = { id: 'a', teamId: 0, x: 400, y: 500 };
  const target = { id: 'b', teamId: 1, x: 440, y: 500 };
  const turn = planAiTurn({
    terrain: terrain(),
    worm,
    worms: [worm, target],
    ammo: { ...ammo, shotgun: 0 },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(turn).not.toBeNull();
  expect(turn!.weapon).toBe('dynamite');
  expect(Math.abs(turn!.retreatX - turn!.fireX)).toBeGreaterThan(
    WEAPONS.dynamite.radius + WORM.radius,
  );
});

test('AI scores dynamite self damage at its escape instead of the planting point', () => {
  const worm = { id: 'a', teamId: 0, x: 400, y: 500 };
  const target = { id: 'b', teamId: 1, x: 480, y: 500 };
  const bazookaAmmo = WEAPONS.bazooka.ammo;
  WEAPONS.bazooka.ammo = 0;
  try {
    const turn = planAiTurn({
      terrain: terrain(),
      worm,
      worms: [worm, target],
      ammo: { bazooka: 0, grenade: 0, shotgun: 0, dynamite: 1, medkit: 0, shield: 0 },
      wind: 0,
      timeLeft: 30,
      difficulty: { angleError: 0, powerError: 0 },
      rng: () => 0.5,
    });

    expect(turn).not.toBeNull();
    expect(turn!.weapon).toBe('dynamite');
  } finally {
    WEAPONS.bazooka.ammo = bazookaAmmo;
  }
});

test('AI scores projectile plans from the selected firing position', () => {
  const worm = { id: 'a', teamId: 0, x: 400, y: 500, hp: 100 };
  const target = { id: 'b', teamId: 1, x: 380, y: 500, hp: 100 };
  const turn = planAiTurn({
    terrain: terrain(),
    worm,
    worms: [worm, target],
    ammo: { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 },
    wind: 0,
    timeLeft: 3,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });

  // Moving right puts more distance between the shooter and the close-range blast.
  expect(turn).toMatchObject({ weapon: 'bazooka', fireX: 452, power: 0.4 });
  const impact = simulateShot(
    terrain(),
    turn!.fireX + Math.cos(turn!.angle) * 18,
    turn!.fireY - 14 + Math.sin(turn!.angle) * 18,
    turn!.angle,
    turn!.power,
    turn!.weapon,
    0,
    WEAPONS.bazooka.fuse,
    WEAPONS.bazooka.bounces,
    [target],
  );
  expect(Math.hypot(impact.x - target.x, impact.y - (target.y - 13))).toBeLessThanOrEqual(
    WEAPONS.bazooka.radius + WORM.radius,
  );
});

test('the AI skips its turn rather than shooting terrain with no reachable target', () => {
  // Turn 20 from report 8a5cb2ce-7aa1-4152-8130-c68fce744431.
  const worm = { id: 't1-w1', teamId: 1, x: 3734.8, y: 612, hp: 100 };
  const turn = planAiTurn({
    terrain: new Terrain(321884985),
    worm,
    worms: [
      { id: 't0-w0', teamId: 0, x: 1050.1666666666683, y: 584, hp: 100 },
      { id: 't0-w1', teamId: 0, x: 1280.2793875407722, y: 532, hp: 69 },
      { id: 't1-w0', teamId: 1, x: 3734.766666666648, y: 612, hp: 150 },
      worm,
    ],
    ammo: { bazooka: Infinity, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 0 },
    wind: -52,
    timeLeft: 16.666666666666856,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });

  expect(turn).toBeNull();
});

test('the AI never plans a shot through an ally', () => {
  const worm = { id: 'a', teamId: 0, x: 900, y: 500 };
  const ally = { id: 'c', teamId: 0, x: 600, y: 500 };
  const enemy = { id: 'b', teamId: 1, x: 200, y: 500 };
  const turn = planAiTurn({
    terrain: terrain(),
    worm,
    worms: [worm, ally, enemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(turn).not.toBeNull();
  // The enemy is out of dynamite walking range, so the plan must be a projectile.
  expect(turn!.weapon).not.toBe('dynamite');

  const def = WEAPONS[turn!.weapon];
  const impact = simulateShot(
    terrain(),
    turn!.fireX + Math.cos(turn!.angle) * 18,
    500 - 14 + Math.sin(turn!.angle) * 18,
    turn!.angle,
    turn!.power,
    turn!.weapon,
    0,
    def.fuse,
    def.bounces,
    [ally, enemy],
  );
  expect(Math.hypot(impact.x - ally.x, impact.y - (ally.y - 13))).toBeGreaterThan(
    14 + WORM.radius * 0.4,
  );
});

test('the reported seeded no-plan stall jumps the crater ahead', () => {
  const config: MatchConfig = {
    turnSeconds: 20,
    wind: 'strong',
    difficulty: 'rookie',
    seed: 403416938,
    wormsPerTeam: 2,
    map: 'island',
    mode: 'deathmatch',
    loadout: 'default',
    hotseat: false,
    teamCount: 2,
  };
  const engine = new GameEngine(config);
  // Reproduce the crater that blocked the report's fallback look-ahead.
  engine.terrain.carve(3024, 552, 42);
  engine.mobs.splice(0);
  engine.loot.splice(0);
  engine.loot.push(
    { id: 1, x: 2376.3811716251075, y: 507, vx: 0, vy: 0, kind: 'mine', armed: false, fuse: 1.5, ammoGrant: 0 },
    { id: 2, x: 2426.64316046983, y: 515, vx: 0, vy: 0, kind: 'mine', armed: false, fuse: 1.5, ammoGrant: 0 },
  );
  const states = [
    { x: 1300.2224806012664, y: 312, hp: 95 },
    { x: 1267.4499111270925, y: 312, hp: 100 },
    { x: 3071.2333333334286, y: 552, hp: 150 },
    { x: 3071.2666666667783, y: 552, hp: 50 },
  ];
  for (const [teamIndex, team] of engine.teams.entries()) {
    for (const [wormIndex, worm] of team.worms.entries()) {
      const state = states[teamIndex * 2 + wormIndex];
      worm.x = state.x;
      worm.y = state.y;
      worm.hp = state.hp;
      worm.vy = 0;
      worm.vx = 0;
      worm.onGround = true;
      worm.fallDistance = 0;
    }
  }
  engine.teams[1].ammo = { bazooka: Infinity, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 0 };
  engine.wind = -56;
  engine.turn = 14;
  engine.timeLeft = 19.2;
  engine.activeTeam = 1;
  engine.activeWormId = 't1-w0';
  engine.aiThinking = true;
  const cpu = engine.activeWorm!;
  cpu.aimAngle = -2.5790465438906147;
  cpu.facing = -1;
  const startX = cpu.x;

  for (let i = 0; i < 5 * 60 && !engine.events.some((event) => event.type === 'jump'); i += 1) {
    engine.update(1 / 60);
  }
  for (let i = 0; i < 15; i += 1) engine.update(1 / 60);

  expect(engine.debugLog.some((entry) => entry.category === 'ai.noPlan')).toBe(true);
  expect(engine.debugLog.some((entry) => entry.category === 'ai.fallbackWalk')).toBe(true);
  expect(engine.debugLog.some((entry) => entry.category === 'ai.jump')).toBe(true);
  expect(cpu.x).toBeLessThan(startX - 10);
});

test('a blast outside real mob geometry is not a useful shot', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  // Dynamite detonates at the shooter's feet: impact (400, 492). The mob
  // center is 80 px away: outside the 78 px blast (a real miss), but inside
  // the worm-inflated 78 + 11 px reach with the -13 px chest offset.
  const mob = { id: 'mob-1', teamId: -1, x: 480, y: 492, hp: 60 };
  const useful = isUsefulAiShot({
    terrain: terrain(),
    shooter,
    worms: [shooter, mob],
    weapon: 'dynamite',
    angle: 0,
    power: 0,
    wind: 0,
    retreatX: 200,
  });
  expect(useful).toBe(false);
});

test('simulated shots pass through mobs but stop at worms', () => {
  const shooter = { id: 'a', teamId: 0, x: 0, y: 500 };
  const mob = { id: 'mob-1', teamId: -1, x: 700, y: 500 };
  const foe = { id: 'b', teamId: 1, x: 900, y: 500 };
  // Non-shotgun projectiles pass through mobs; real worms still block them.
  expect(simBodies([shooter, mob, foe], shooter)).toEqual([foe]);
});

test('shotgun simulation sees mob blockers beyond melee range', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  // 82 px out: beyond the 60 px melee targeting scope, inside pellet range.
  const mob = { id: 'mob-1', teamId: -1, x: 482, y: 487, hp: 60 };
  const args = {
    terrain: terrain(),
    shooter,
    worms: [shooter],
    weapon: 'shotgun' as const,
    angle: 0,
    power: 1,
    wind: 0,
  };
  expect(isUsefulAiShot(args)).toBe(false);
  expect(isUsefulAiShot({ ...args, mobBlockers: [mob] })).toBe(true);
});

test('a pellet overlapping a mob and an ally scores only the mob', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const mob = { id: 'mob-1', teamId: -1, x: 450, y: 487, hp: 60 };
  const ally = { id: 'c', teamId: 0, x: 450, y: 500 };
  // The pellet stops on the mob like the engine does, so the overlapped ally
  // takes no damage and the shot stays useful.
  expect(isUsefulAiShot({
    terrain: terrain(),
    shooter,
    worms: [shooter, mob, ally],
    weapon: 'shotgun',
    angle: 0,
    power: 1,
    wind: 0,
  })).toBe(true);
});

test('a pellet that kills a mob exposes the ally behind it', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const mob = { id: 'mob-1', teamId: -1, x: 440, y: 487, hp: 20 };
  const ally = { id: 'c', teamId: 0, x: 490, y: 500 };
  // The first pellet kills the 20 hp mob, so the second reaches the ally and
  // the friendly-fire veto must reject the shot.
  expect(isUsefulAiShot({
    terrain: terrain(),
    shooter,
    worms: [shooter, mob, ally],
    weapon: 'shotgun',
    angle: 0,
    power: 1,
    wind: 0,
  })).toBe(false);
});

test('hit attribution follows path order at engine substeps', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const ally = { id: 'c', teamId: 0, x: 466, y: 500 };
  const mob = { id: 'mob-1', teamId: -1, x: 480, y: 487, hp: 60 };
  // The ally stands 14 px ahead of the mob on the pellet path. Endpoint-only
  // attribution sees both at the same sample and credits the mob; the engine
  // stops on the ally first, so the shot must be vetoed.
  expect(isUsefulAiShot({
    terrain: terrain(),
    shooter,
    worms: [shooter, ally],
    mobBlockers: [mob],
    weapon: 'shotgun',
    angle: 0,
    power: 1,
    wind: 0,
  })).toBe(false);
});

test('a close pellet scores at the contact point, not the frame endpoint', () => {
  const shooter = { id: 'a', teamId: 0, x: 400, y: 500 };
  const near = { id: 'b', teamId: 1, x: 423, y: 500 };
  const far = { id: 'd', teamId: 1, x: 500, y: 500 };
  // Both pellets stop on the nearby enemy; damage is evaluated where the
  // pellet meets the body, so the volley stays useful.
  expect(isUsefulAiShot({
    terrain: terrain(),
    shooter,
    worms: [shooter, near, far],
    weapon: 'shotgun',
    angle: 0,
    power: 1,
    wind: 0,
  })).toBe(true);
});

test('shotgun pellets directly damage a mob at close range', () => {
  const config: MatchConfig = {
    turnSeconds: 20,
    wind: 'off',
    difficulty: 'rookie',
    seed: 42,
    wormsPerTeam: 1,
    map: 'island',
    mode: 'deathmatch',
    loadout: 'default',
    hotseat: false,
    teamCount: 2,
  };
  const engine = new GameEngine(config);
  engine.mobs.splice(0);
  const shooter = engine.teams[0].worms[0];
  const ground = engine.terrain.groundY(1500, 0, 2000) ?? 500;
  shooter.x = 1500;
  shooter.y = ground - 10;
  shooter.vx = 0;
  shooter.vy = 0;
  shooter.onGround = true;
  shooter.aimAngle = -0.1;
  engine.activeTeam = 0;
  engine.activeWormId = shooter.id;
  engine.selectWeapon('shotgun');
  engine.mobs.push({
    id: 1,
    x: shooter.x + 60,
    y: ground - 18,
    vy: 0,
    vx: 0,
    onGround: true,
    fallDistance: 0,
    launched: false,
    rotation: 0,
    spin: 0,
    jumpAttempts: 0,
    hp: 60,
    maxHp: 60,
    damage: 5,
    speed: 160,
    radius: 18,
    alive: true,
    moveDir: 0,
    moveLeft: 0,
    moveSpent: 0,
    threat: 0,
    alertX: shooter.x + 60,
    alertTeam: null,
    alertAge: 8,
    fear: 0,
  });

  engine.fire();
  for (let i = 0; i < 30; i += 1) engine.update(1 / 60);

  expect(engine.mobs[0].hp).toBeLessThan(60);
});

test('the CPU shoots an adjacent mob instead of idling (report 1654c9da)', () => {  const config: MatchConfig = {
    turnSeconds: 20,
    wind: 'strong',
    difficulty: 'rookie',
    seed: 153847014,
    wormsPerTeam: 1,
    map: 'island',
    mode: 'deathmatch',
    loadout: 'default',
    hotseat: false,
    teamCount: 2,
  };
  const engine = new GameEngine(config);
  engine.mobs.splice(0);
  engine.loot.splice(0);
  const cpuX = 1500;
  const cpuGround = engine.terrain.groundY(cpuX, 0, 2000) ?? 500;
  const cpu = engine.teams[1].worms[0];
  cpu.x = cpuX;
  cpu.y = cpuGround - 10;
  cpu.vx = 0;
  cpu.vy = 0;
  cpu.onGround = true;
  cpu.hp = 100;
  const foeX = cpuX + 1500;
  const foeGround = engine.terrain.groundY(foeX, 0, 2000) ?? 500;
  const foe = engine.teams[0].worms[0];
  foe.x = foeX;
  foe.y = foeGround - 10;
  foe.vx = 0;
  foe.vy = 0;
  foe.onGround = true;
  // Mob at melee range behind the CPU, away from the enemy worm.
  const mobX = cpuX - 40;
  const mobGround = engine.terrain.groundY(mobX, 0, 2000) ?? 500;
  engine.mobs.push({
    id: 1,
    x: mobX,
    y: mobGround - 18,
    vy: 0,
    vx: 0,
    onGround: true,
    fallDistance: 0,
    launched: false,
    rotation: 0,
    spin: 0,
    jumpAttempts: 0,
    hp: 60,
    maxHp: 60,
    damage: 5,
    speed: 160,
    radius: 18,
    alive: true,
    moveDir: 0,
    moveLeft: 0,
    moveSpent: 0,
    threat: 0,
    alertX: mobX,
    alertTeam: null,
    alertAge: 8,
    fear: 0,
  });
  engine.teams[1].ammo = { bazooka: Infinity, grenade: 3, shotgun: 4, dynamite: 2, medkit: 2, shield: 1 };
  engine.activeTeam = 1;
  engine.activeWormId = cpu.id;
  engine.aiThinking = true;
  engine.timeLeft = 20;

  for (let i = 0; i < 25 * 60 && engine.activeTeam === 1 && engine.mobs[0].hp >= 60; i += 1) {
    engine.update(1 / 60);
  }

  expect(engine.mobs[0].hp).toBeLessThan(60);
});

test('planning stays under the sim budget across maps and seeds', () => {
  // Analytic worst case today is ~5034 sims; the budget must stay unreachable
  // so the meter cannot change any plan. Future actions must fit under it.
  let max = 0;
  for (const map of ['island', 'canyon'] as const) {
    for (const seed of [4242, 321884985, 777]) {
      const ground = new Terrain(seed, map);
      const at = (x: number) => ({ y: ground.groundY(x, 120, ground.waterY - 120) ?? 500 });
      const worm = { id: 'a', teamId: 0, x: 400, y: at(400).y, hp: 100 };
      const enemy = { id: 'b', teamId: 1, x: 900, y: at(900).y, hp: 100 };
      const report = { sims: 0 };
      const turn = planAiTurn({
        terrain: ground,
        worm,
        worms: [worm, enemy],
        ammo: { ...ammo },
        wind: 5,
        timeLeft: 45,
        difficulty: { angleError: 0, powerError: 0 },
        rng: () => 0.5,
        report,
      });
      max = Math.max(max, report.sims);
      expect(turn?.kind).toBe('attack');
    }
  }
  expect(max).toBeGreaterThan(0);
  expect(max).toBeLessThan(AI.planSimBudget);
});

test('utility weapons do not outrank weak attacks from spawn distance (#461)', () => {
  // Regression: from spawn the teams are ~3300px apart and no simulated shot
  // scores, so the flat shield score used to win and the CPU ended its first
  // turn instantly (utility fire finishes the turn) without moving or firing.
  const ground = new Terrain(7919, 'island');
  const at = (x: number) => ({ y: ground.groundY(x, 120, ground.waterY - 120) ?? 500 });
  const worm = { id: 'a', teamId: 1, x: 3530, y: at(3530).y, hp: 100 };
  const enemies = [160, 255, 350].map((x, i) => ({ id: `e${i}`, teamId: 0, x, y: at(x).y, hp: 100 }));
  const turn = planAiTurn({
    terrain: ground,
    worm,
    worms: [worm, ...enemies],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(turn?.weapon).not.toBe('shield');
});

test('a wounded CPU shoots when a worthwhile attack exists and heals only without one (#461)', () => {
  const wounded = { id: 'a', teamId: 0, x: 400, y: 500, hp: 30 };
  const close = { id: 'b', teamId: 1, x: 900, y: 500, hp: 100 };
  const shooting = planAiTurn({
    terrain: terrain(),
    worm: wounded,
    worms: [wounded, close],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(shooting).not.toBeNull();
  expect(WEAPONS[shooting!.weapon].kind).not.toBe('utility');

  const ground = new Terrain(7919, 'island');
  const at = (x: number) => ({ y: ground.groundY(x, 120, ground.waterY - 120) ?? 500 });
  const farWorm = { id: 'a', teamId: 1, x: 3530, y: at(3530).y, hp: 30 };
  const enemies = [160, 255, 350].map((x, i) => ({ id: `e${i}`, teamId: 0, x, y: at(x).y, hp: 100 }));
  const healing = planAiTurn({
    terrain: ground,
    worm: farWorm,
    worms: [farWorm, ...enemies],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(healing?.weapon).toBe('medkit');
});

test('a wounded CPU still heals when every enemy is hidden (#491)', () => {
  const wounded = { id: 'a', teamId: 0, x: 400, y: 500, hp: 30 };
  const turn = planAiTurn({
    terrain: terrain(),
    worm: wounded,
    worms: [wounded],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(turn?.weapon).toBe('medkit');
});

test('needsRope trips only above jump reach', () => {
  expect(needsRope(500, 500)).toBe(false);
  expect(needsRope(500, 500 - JUMP_REACH)).toBe(false);
  expect(needsRope(500, 500 - JUMP_REACH - 1)).toBe(true);
});

test('the CPU takes a rope ascent only when it unlocks the shot', () => {
  // Blocks: a step field the planner can only answer from block tops.
  const blocks: Array<[number, number, number]> = [[750, 770, 340], [550, 590, 380], [1100, 1140, 340]];
  const steps = {
    isSolid: (x: number, y: number) => {
      if (y >= 500) return true;
      return blocks.some(([x0, x1, top]) => x >= x0 && x <= x1 && y >= top);
    },
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = [500];
      for (const [x0, x1, top] of blocks) if (x >= x0 && x <= x1) tops.push(top);
      const top = Math.min(...tops);
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  const worm = { id: 'a', teamId: 0, x: 1500, y: 500, hp: 100 };
  // The block-top steep lob reaches an enemy no ground arc can match.
  const farEnemy = { id: 'b', teamId: 1, x: 850, y: 460, hp: 100 };
  const ropePlan = planAiTurn({
    terrain: steps,
    worm,
    worms: [worm, farEnemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(ropePlan?.kind).toBe('rope');
  expect(ropePlan?.fireX).toBe(1100);

  // A pit whose sky the ground can lob into just as well: the rope discount
  // keeps the flat shot. Verified during development: with the cost at 0 the
  // same setup picks the rope spot at (380, 300) instead.
  const pit = {
    isSolid: (x: number, y: number) =>
      y >= 500 || (((x >= 370 && x <= 390) || (x >= 470 && x <= 490)) && y >= 300),
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const top = (x >= 370 && x <= 390) || (x >= 470 && x <= 490) ? 300 : 500;
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const pitWorm = { id: 'a', teamId: 0, x: 430, y: 500, hp: 100 };
  const skyEnemy = { id: 'b', teamId: 1, x: 430, y: 200, hp: 100 };
  const flatPlan = planAiTurn({
    terrain: pit,
    worm: pitWorm,
    worms: [pitWorm, skyEnemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(flatPlan?.kind).toBe('attack');
});

test('pickup value falls with distance and ignores blocked paths', () => {
  const flat = terrain();
  const from = { x: 400, y: 500 };
  expect(pickupValue(flat, from, { x: 400, y: 500 }, [])).toBe(0);
  const near = pickupValue(flat, from, { x: 400, y: 500 }, [{ x: 400, y: 500, kind: 'ammo' }]);
  const far = pickupValue(flat, from, { x: 500, y: 500 }, [{ x: 400, y: 500, kind: 'ammo' }]);
  expect(near).toBeGreaterThan(far);
  expect(far).toBeGreaterThan(0);
  expect(pickupValue(flat, from, { x: 400, y: 500 }, [{ x: 1000, y: 500, kind: 'ammo' }])).toBe(0);
  const secret = pickupValue(flat, from, { x: 400, y: 500 }, [{ x: 400, y: 500, kind: 'secret' }]);
  expect(secret).toBeGreaterThan(near);

  // A gap in the ground breaks the walk there: no detour across it.
  const gap = {
    isSolid: (x: number, y: number) => y >= 500,
    groundY: (x: number, fromY: number, maxDown = 260) =>
      x >= 400 && x <= 600 ? null : fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };
  expect(pickupValue(gap, { x: 0, y: 500 }, { x: 1000, y: 500 }, [{ x: 1000, y: 500, kind: 'ammo' }])).toBe(0);

  // The firing spot can be reachable while the crate past it is not.
  const crateGap = {
    isSolid: (x: number, y: number) => y >= 500,
    groundY: (x: number, fromY: number, maxDown = 260) =>
      x >= 620 && x <= 628 ? null : fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };
  expect(pickupValue(crateGap, { x: 400, y: 500 }, { x: 600, y: 500 }, [{ x: 640, y: 500, kind: 'ammo' }])).toBe(0);
});

test('the CPU detours to a crate when it has no good shot', () => {
  // One block between the worm and a distant enemy: arcs only splash.
  const blocks: Array<[number, number, number]> = [[1200, 1260, 410]];
  const field = {
    isSolid: (x: number, y: number) => {
      if (y >= 500) return true;
      return blocks.some(([x0, x1, top]) => x >= x0 && x <= x1 && y >= top);
    },
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = [500];
      for (const [x0, x1, top] of blocks) if (x >= x0 && x <= x1) tops.push(top);
      const top = Math.min(...tops);
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  const worm = { id: 'a', teamId: 0, x: 500, y: 500, hp: 100 };
  const enemy = { id: 'b', teamId: 1, x: 1250, y: 500, hp: 100 };
  const secret = [{ x: 560, y: 500, kind: 'secret' as const }];
  const pickupPlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    pickups: secret,
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(pickupPlan?.kind).toBe('pickup');
  expect(pickupPlan?.fireX).toBe(600);

  // Same field, no crates: the weak splash stays an attack, not a detour.
  const attackPlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(attackPlan?.kind).toBe('attack');

  // Same field, crate out of reach: no detour either.
  const farPlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    pickups: [{ x: 2000, y: 500, kind: 'secret' as const }],
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(farPlan?.kind).toBe('attack');
});

test('explore value falls with distance and ignores blocked paths', () => {
  const flat = terrain();
  const from = { x: 400, y: 500 };
  expect(exploreValue(flat, from, { x: 400, y: 500 }, [])).toBe(0);
  const near = exploreValue(flat, from, { x: 400, y: 500 }, [{ x: 400, y: 500 }]);
  const far = exploreValue(flat, from, { x: 500, y: 500 }, [{ x: 400, y: 500 }]);
  expect(near).toBeGreaterThan(far);
  expect(far).toBeGreaterThan(0);
  expect(exploreValue(flat, from, { x: 400, y: 500 }, [{ x: 1000, y: 500 }])).toBe(0);

  const gap = {
    isSolid: (x: number, y: number) => y >= 500,
    groundY: (x: number, fromY: number, maxDown = 260) =>
      x >= 400 && x <= 600 ? null : fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };
  expect(exploreValue(gap, { x: 0, y: 500 }, { x: 1000, y: 500 }, [{ x: 1000, y: 500 }])).toBe(0);
});

test('the CPU heads for novel ground when it has no good shot', () => {
  // Same weak-attack field as the pickup test: arcs only splash the enemy.
  const blocks: Array<[number, number, number]> = [[1200, 1260, 410]];
  const field = {
    isSolid: (x: number, y: number) => {
      if (y >= 500) return true;
      return blocks.some(([x0, x1, top]) => x >= x0 && x <= x1 && y >= top);
    },
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = [500];
      for (const [x0, x1, top] of blocks) if (x >= x0 && x <= x1) tops.push(top);
      const top = Math.min(...tops);
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  const worm = { id: 'a', teamId: 0, x: 500, y: 500, hp: 100 };
  const enemy = { id: 'b', teamId: 1, x: 1250, y: 500, hp: 100 };
  const mouths = [{ x: 560, y: 500 }];
  const explorePlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    exploreTargets: mouths,
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(explorePlan?.kind).toBe('explore');
  expect(explorePlan?.fireX).toBe(600);

  // Same field, no targets: the weak splash stays an attack.
  const attackPlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(attackPlan?.kind).toBe('attack');

  // A good shot outranks the mouth: the detour never fires.
  const closeEnemy = { id: 'c', teamId: 1, x: 700, y: 500, hp: 100 };
  const strongPlan = planAiTurn({
    terrain: field,
    worm,
    worms: [worm, closeEnemy],
    ammo: { ...ammo },
    exploreTargets: mouths,
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(strongPlan?.kind).toBe('attack');
});

test('personality weights keep textbook as the neutral default', () => {
  expect(profileWeights()).toEqual(CPU_PROFILES.textbook.weights);
  expect(profileWeights(undefined)).toEqual(CPU_PROFILES.textbook.weights);
  for (const key of ['textbook', 'gremlin', 'scout', 'devil'] as const) {
    expect(CPU_PROFILES[key].label.length).toBeGreaterThan(0);
    expect(CPU_PROFILES[key].blurb.length).toBeGreaterThan(0);
    const w = CPU_PROFILES[key].weights;
    expect(w.pickupScale).toBeGreaterThan(0);
    expect(w.exploreScale).toBeGreaterThan(0);
  }
  // The deal each profile offers, in one line per temperament.
  expect(CPU_PROFILES.devil.weights.ropeAscentCost).toBeLessThan(CPU_PROFILES.textbook.weights.ropeAscentCost);
  expect(CPU_PROFILES.gremlin.weights.pickupScale).toBeGreaterThan(1);
  expect(CPU_PROFILES.scout.weights.exploreScale).toBeGreaterThan(1);
  expect(CPU_PROFILES.scout.weights.threatBonus).toBe(0);
});

test('personalities decide differently on the same board', () => {
  const ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  const planFor = (terrain: { isSolid: (x: number, y: number) => boolean; groundY: (x: number, fromY: number, maxDown?: number) => number | null; waterY: number }, worm: { id: string; teamId: number; x: number; y: number; hp: number }, enemy: { id: string; teamId: number; x: number; y: number; hp: number }, profile: 'textbook' | 'gremlin' | 'scout' | 'devil', pickups: Array<{ x: number; y: number; kind: 'secret' }> = []) =>
    planAiTurn({
      terrain, worm, worms: [worm, enemy], ammo: { ...ammo }, pickups, profile,
      wind: 0, timeLeft: 45, difficulty: { angleError: 0, powerError: 0 }, rng: () => 0.5,
    });

  // A rim shot that only pays because the victim threatens our worms: the
  // scout (threat-blind) stays down while the others rope up for it.
  const blocks: Array<[number, number, number]> = [[1200, 1260, 420], [800, 860, 300], [700, 760, 420]];
  const ridge = {
    isSolid: (x: number, y: number) => {
      if (y >= 500) return true;
      return blocks.some(([x0, x1, top]) => x >= x0 && x <= x1 && y >= top);
    },
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = [500];
      for (const [x0, x1, top] of blocks) if (x >= x0 && x <= x1) tops.push(top);
      const top = Math.min(...tops);
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const ridgeWorm = { id: 'a', teamId: 0, x: 350, y: 500, hp: 100 };
  const ridgeEnemy = { id: 'b', teamId: 1, x: 1000, y: 500, hp: 100 };
  expect(planFor(ridge, ridgeWorm, ridgeEnemy, 'textbook')?.kind).toBe('rope');
  expect(planFor(ridge, ridgeWorm, ridgeEnemy, 'devil')?.kind).toBe('rope');
  const scoutPlan = planFor(ridge, ridgeWorm, ridgeEnemy, 'scout');
  expect(scoutPlan?.kind).toBe('attack');
  expect(scoutPlan?.fireX).toBe(200);

  // Same weak-attack field as the pickup test: the gremlin's double crate
  // value pulls it onto the crate while textbook settles nearby.
  const flat: Array<[number, number, number]> = [[1200, 1260, 410]];
  const field = {
    isSolid: (x: number, y: number) => {
      if (y >= 500) return true;
      return flat.some(([x0, x1, top]) => x >= x0 && x <= x1 && y >= top);
    },
    groundY: (x: number, fromY: number, maxDown = 260) => {
      const tops = [500];
      for (const [x0, x1, top] of flat) if (x >= x0 && x <= x1) tops.push(top);
      const top = Math.min(...tops);
      return fromY <= top && fromY + maxDown >= top ? top : null;
    },
    waterY: WATER_Y,
  };
  const worm = { id: 'a', teamId: 0, x: 500, y: 500, hp: 100 };
  const enemy = { id: 'b', teamId: 1, x: 1250, y: 500, hp: 100 };
  const crate = [{ x: 500, y: 500, kind: 'secret' as const }];
  expect(planFor(field, worm, enemy, 'textbook', crate)?.fireX).toBe(600);
  expect(planFor(field, worm, enemy, 'gremlin', crate)?.fireX).toBe(500);
});
