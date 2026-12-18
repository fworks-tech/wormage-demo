import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { MOB, WORLD_W } from '../../src/game/config';
import { COLS } from '../../src/game/terrain';
import type { MatchConfig, Worm } from '../../src/game/types';

const DT = 1 / 60;
const FLOOR = 400;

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

/** Flat, fully walkable ground so sight and reach are unambiguous. */
function flatten(engine: GameEngine): void {
  const cell = WORLD_W / COLS;
  const waterRow = Math.floor(engine.terrain.waterY / cell);
  engine.terrain.mask.fill(0);
  for (let cx = 0; cx < COLS; cx += 1) {
    for (let cy = Math.floor(FLOOR / cell); cy < waterRow; cy += 1) engine.terrain.mask[cy * COLS + cx] = 1;
  }
}

function stand(worm: Worm, x: number): void {
  worm.x = x;
  worm.y = FLOOR;
  worm.vx = 0;
  worm.vy = 0;
  worm.onGround = true;
}

function setup(): { engine: GameEngine; mob: GameEngine['mobs'][number]; a: Worm; b: Worm } {
  const engine = new GameEngine(config());
  flatten(engine);
  engine.mobs.splice(1);
  const mob = engine.mobs[0];
  mob.x = 1000;
  mob.y = FLOOR - MOB.radius;
  const a = engine.teams[0].worms[0];
  const b = engine.teams[1].worms[0];
  stand(a, 1150);
  stand(b, 3000);
  return { engine, mob, a, b };
}

/** Run the end of the turn so the hostile phase (mob orders + bites) fires. */
function hostilePhase(engine: GameEngine): void {
  engine.timeLeft = 0.001;
  engine.update(DT);
}

/** Blast above the mob so it takes damage without losing its floor. */
function hitMob(engine: GameEngine, mob: GameEngine['mobs'][number], sourceTeam: number): void {
  (
    engine as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, sourceTeam: number, eventType: 'explosion'): void;
    }
  ).blast(mob.x, mob.y - 30, 10, 61, 20, sourceTeam, 'explosion');
}

function wall(engine: GameEngine, x: number): void {
  const cell = WORLD_W / COLS;
  const column = Math.floor(x / cell);
  const waterRow = Math.floor(engine.terrain.waterY / cell);
  for (let cy = Math.floor(FLOOR / cell) - 6; cy < waterRow; cy += 1) engine.terrain.mask[cy * COLS + column] = 1;
}

describe('mob threat', () => {
  test('a worm in sight and reach raises the alarm and draws the mob', () => {
    const { engine, mob, a } = setup();
    hostilePhase(engine);
    expect(mob.threat).toBeGreaterThan(0);
    expect(mob.alertTeam).toBe(a.teamId);
    expect(mob.moveDir).toBe(1);
  });

  test('a wall between mob and worm blocks the alarm', () => {
    const { engine, mob } = setup();
    wall(engine, 1075);
    hostilePhase(engine);
    expect(mob.threat).toBe(0);
    expect(mob.alertTeam).toBeNull();
  });

  test('a mob retaliates against the team that hit it, past a closer worm', () => {
    const { engine, mob, a, b } = setup();
    stand(b, 900);
    hitMob(engine, mob, a.teamId);
    expect(mob.threat).toBe(MOB.maxThreat);
    expect(mob.alertTeam).toBe(a.teamId);
    hostilePhase(engine);
    expect(mob.moveDir).toBe(1);
  });

  test('low HP turns the same encounter from hunting into fleeing', () => {
    const { engine, mob } = setup();
    hostilePhase(engine);
    expect(mob.moveDir).toBe(1);
    mob.hp = 5;
    hostilePhase(engine);
    expect(mob.moveDir).toBe(-1);
  });

  test('a shot raises the alarm only through open air', () => {
    const open = setup();
    open.engine.teams[0].ammo.bazooka = Infinity;
    open.engine.activeTeam = 0;
    open.engine.activeWormId = open.a.id;
    open.engine.fire();
    expect(open.mob.threat).toBeGreaterThan(0);
    expect(open.mob.alertTeam).toBe(open.a.teamId);

    const blocked = setup();
    wall(blocked.engine, 1075);
    blocked.engine.teams[0].ammo.bazooka = Infinity;
    blocked.engine.activeTeam = 0;
    blocked.engine.activeWormId = blocked.a.id;
    blocked.engine.fire();
    expect(blocked.mob.threat).toBe(0);
  });

  test('simultaneous mob kills of both last worms resolve as a draw', () => {
    const { engine, mob, a, b } = setup();
    const mob2 = { ...mob, id: mob.id + 1000 };
    engine.mobs.push(mob2);
    // One mob in bite range of each team's only worm, both at lethal HP
    // before the phase (mob damage is MOB.damage; vestSplit is inert in duel).
    stand(a, 1150);
    stand(b, 3000);
    mob.x = 1120; mob.y = FLOOR - MOB.radius; mob.hp = MOB.maxHp; mob.threat = 0;
    mob2.x = 2970; mob2.y = FLOOR - MOB.radius; mob2.hp = MOB.maxHp; mob2.threat = 0; mob2.alive = true;
    a.hp = MOB.damage;
    b.hp = MOB.damage;

    hostilePhase(engine);

    expect(a.alive).toBe(false);
    expect(b.alive).toBe(false);
    expect(engine.phase).toBe('gameover');
    expect(engine.winnerTeam).toBeNull();
  });

  test('alarm decays and the source is forgotten', () => {
    const { engine, mob } = setup();
    mob.threat = MOB.maxThreat;
    mob.alertAge = 0;
    mob.alertTeam = 0;
    for (let i = 0; i < 60; i += 1) engine.update(DT);
    expect(mob.threat).toBeCloseTo(MOB.maxThreat - MOB.threatDecay, 1);
    mob.alertAge = MOB.alertMemory - 0.001;
    engine.update(DT);
    expect(mob.alertTeam).toBeNull();
  });
});
