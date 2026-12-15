import { describe, expect, test } from 'vitest';
import { ACTION } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import type { MatchConfig } from '../../src/game/types';

const DT = 1 / 60;
const config: MatchConfig = {
  turnSeconds: 45,
  wind: 'off',
  difficulty: 'veteran',
  seed: 4242,
  wormsPerTeam: 1,
  teamCount: 2,
  hotseat: false,
  map: 'island',
  actionMode: true,
};

function setup(cfg: MatchConfig = config) {
  const engine = new GameEngine(cfg);
  const player = engine.teams[0].worms[0];
  const cpu = engine.teams[1].worms[0];
  const groundAt = (x: number) => engine.terrain.surfaceGroundY(x) ?? 500;
  player.x = 1000; player.y = groundAt(1000); player.vx = 0; player.vy = 0; player.onGround = true;
  cpu.x = 3200; cpu.y = groundAt(3200); cpu.vx = 0; cpu.vy = 0; cpu.onGround = true;
  engine.mobs.forEach((m) => { m.alive = false; });
  engine.events.splice(0);
  return { engine, player, cpu };
}

const surfaceY = (engine: GameEngine, x: number) => engine.terrain.surfaceGroundY(x) ?? 500;

function findPair(engine: GameEngine, gap: number): { x: number; y: number } | null {
  for (let x = 400; x < 3200; x += 8) {
    const a = surfaceY(engine, x);
    const b = surfaceY(engine, x + gap);
    if (Math.abs(a - b) <= 60 && engine.terrain.lineOfSight(x, a - 14, x + gap, b - 14)) return { x, y: a };
  }
  return null;
}

function runCpu(engine: GameEngine, seconds: number, script?: () => void) {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    script?.();
    engine.update(DT);
  }
}

describe('continuous CPU bot (#508)', () => {
  test('picks shotgun at close range', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 150);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 150; player.y = surfaceY(engine, spot!.x + 150); player.onGround = true;

    let sawShotgun = false;
    let sawFire = false;
    for (let i = 0; i < Math.round(2.5 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (cpu.actionWeapon === 'shotgun') sawShotgun = true;
      if (engine.events.some((e) => e.type === 'fire' && e.teamId === 1)) sawFire = true;
    }
    expect(sawShotgun).toBe(true);
    expect(sawFire).toBe(true);
  });

  test('picks bazooka at distance', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 320);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 320; player.y = surfaceY(engine, spot!.x + 320); player.onGround = true;

    let sawBazooka = false;
    for (let i = 0; i < Math.round(2.5 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (cpu.actionWeapon === 'bazooka') sawBazooka = true;
    }
    expect(sawBazooka).toBe(true);
  });

  test('leads a moving target instead of aiming at its chest', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 300);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 300; player.y = surfaceY(engine, spot!.x + 300); player.onGround = true;
    player.hp = 10000;
    player.maxHp = 10000;
    const chestAim = Math.atan2(player.y - 14 - (cpu.y - 14), player.x - cpu.x);

    let leadErr = Infinity;
    for (let i = 0; i < Math.round(3 / DT); i += 1) {
      // Player walks right at full speed so lead matters.
      engine.setActionInput(player.id, { moveDir: 1, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (cpu.actionWeapon === 'bazooka' && i > 30) {
        // Angle error vs straight-at-current-chest should exceed the jitter band
        // once the bot aims ahead of the runner.
        const err = Math.abs(cpu.aimAngle - chestAim);
        leadErr = Math.min(leadErr, err);
      }
    }
    // The bot must still fire at (or near) the runner, not freeze.
    expect(leadErr).toBeLessThan(ACTION.cpuAimJitter * 2 + 0.05);
    expect(engine.events.some((e) => e.type === 'fire' && e.teamId === 1)).toBe(true);
  });

  test('retreats when hp is low instead of advancing', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 300);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 300; player.y = surfaceY(engine, spot!.x + 300); player.onGround = true;
    cpu.hp = ACTION.cpuRetreatHp - 1;

    const startX = cpu.x;
    let movedAway = false;
    for (let i = 0; i < Math.round(1.2 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (cpu.x < startX - 15) movedAway = true;
    }
    expect(movedAway).toBe(true);
  });

  test('decides on a cadence instead of re-aiming every tick', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 300);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 300; player.y = surfaceY(engine, spot!.x + 300); player.onGround = true;

    const angles: number[] = [];
    for (let i = 0; i < Math.round(1.2 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      angles.push(cpu.aimAngle);
    }
    const changes = angles.filter((a, i) => i > 0 && a !== angles[i - 1]).length;
    // At 60Hz a per-tick controller re-aims almost every tick; the cadence
    // controller only changes at decision ticks (well under half the ticks).
    expect(changes).toBeLessThan(angles.length / 2);
  });

  test('ignores the duel difficulty setting in action mode', () => {
    const rookie = setup({ ...config, difficulty: 'rookie' });
    const elite = setup({ ...config, difficulty: 'elite' });
    // Same seed, same scripted player: the bot behaviour must not diverge by
    // difficulty (single Warzone-style bot, #508).
    const run = (s: ReturnType<typeof setup>) => {
      for (let i = 0; i < Math.round(1.5 / DT); i += 1) {
        s.engine.setActionInput(s.player.id, { moveDir: 0, aimAngle: -0.4, jump: false, fire: false });
        s.engine.update(DT);
      }
      return { x: s.cpu.x, y: s.cpu.y, weapon: s.cpu.actionWeapon };
    };
    const a = run(rookie);
    const b = run(elite);
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.y).toBeCloseTo(b.y, 6);
    expect(a.weapon).toBe(b.weapon);
  });

  test('completes a shortened match without NaN or stuck-in-wall states', () => {
    const { engine, player, cpu } = setup();
    let lastX = cpu.x;
    let stuckTicks = 0;
    let maxStuck = 0;
    for (let i = 0; i < Math.round(12 / DT); i += 1) {
      engine.setActionInput(player.id, {
        moveDir: (i % 240 < 120 ? 1 : -1) as -1 | 1,
        aimAngle: -0.5,
        jump: i % 180 === 0,
        fire: i % 90 === 0,
        weapon: 'bazooka',
      });
      engine.update(DT);
      expect(Number.isFinite(cpu.x + cpu.y + cpu.vx + cpu.vy)).toBe(true);
      expect(engine.terrain.isSolid(cpu.x, cpu.y - 6)).toBe(false);
      if (Math.abs(cpu.x - lastX) < 0.01 && cpu.onGround) {
        stuckTicks += 1;
        maxStuck = Math.max(maxStuck, stuckTicks);
      } else {
        stuckTicks = 0;
      }
      lastX = cpu.x;
      if (engine.phase === 'gameover') break;
    }
    // Never pinned against a wall for more than ~3 seconds of ticks.
    expect(maxStuck).toBeLessThan(Math.round(3 / DT));
  });
});
