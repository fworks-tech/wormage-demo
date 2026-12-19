import { describe, expect, test } from 'vitest';
import { ACTION, WEAPONS, WORM } from '../../src/game/config';
import { simulateShot } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';
import type { MatchConfig, WeaponId, Worm } from '../../src/game/types';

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
    // Start on shotgun so the assertion proves the controller switches weapons.
    const startWeapon = { id: 'shotgun' as WeaponId };
    cpu.actionWeapon = startWeapon.id;

    let sawBazooka = false;
    for (let i = 0; i < Math.round(2.5 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (cpu.actionWeapon === 'bazooka') sawBazooka = true;
    }
    expect(sawBazooka).toBe(true);
  });

  test('leads a moving target instead of aiming at its chest', () => {
    // Matched fixtures: identical seed/terrain/positions and the same first
    // decision tick, differing only in the target's held moveDir — so any aim
    // difference is velocity prediction, not arc correction or drift. The
    // player to the right walks right; the lead point sits ahead of his chest.
    const decisionAim = (moving: boolean) => {
      const { engine, player, cpu } = setup();
      // Near-flat pair so the arc search itself barely bends the aim.
      let spot: { x: number; y: number } | null = null;
      for (let x = 400; x < 3200; x += 8) {
        const aY = surfaceY(engine, x);
        const bY = surfaceY(engine, x + 300);
        if (Math.abs(aY - bY) <= 15 && engine.terrain.lineOfSight(x, aY - 14, x + 300, bY - 14)) { spot = { x, y: aY }; break; }
      }
      expect(spot).not.toBeNull();
      cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
      player.x = spot!.x + 300; player.y = surfaceY(engine, spot!.x + 300); player.onGround = true;
      player.hp = 10000;
      player.maxHp = 10000;
      const chestAim = Math.atan2(player.y - 14 - (cpu.y - 14), player.x - cpu.x);
      const flightTime = 300 / WEAPONS.bazooka.speedMax;
      const leadAim = Math.atan2(player.y - 14 - (cpu.y - 14), player.x + (moving ? WORM.walkSpeed : 0) * flightTime - cpu.x);
      // One tick: the bot's first decision runs with the target's input held.
      engine.setActionInput(player.id, { moveDir: moving ? 1 : 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      const sampledEnd = simulateShot(engine.terrain, cpu.x + Math.cos(cpu.aimAngle) * 18, cpu.y - 14 + Math.sin(cpu.aimAngle) * 18, cpu.aimAngle, 1, 'bazooka', engine.wind, 1.5);
      return { aim: cpu.aimAngle, chestAim, leadAim, sampledEnd };
    };
    const stationary = decisionAim(false);
    const moving = decisionAim(true);
    // The sampled trajectory is simulable...
    expect(moving.sampledEnd.valid).toBe(true);
    // ...and the moving-target aim shifts from the stationary baseline in the
    // same rotational direction as the lead shift (into the movement).
    expect(Math.sign(moving.aim - stationary.aim)).toBe(Math.sign(moving.leadAim - moving.chestAim));
    expect(Math.abs(moving.aim - stationary.aim)).toBeGreaterThan(0);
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
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(Math.ceil(1.2 / ACTION.cpuDecisionSeconds) + 2);
    // Aim holds steady between decisions (no per-tick drift).
    const firstChange = angles.findIndex((a, i) => i > 0 && a !== angles[0]);
    expect(firstChange).toBeGreaterThan(0);
    expect(angles.slice(0, firstChange).every((a) => a === angles[0])).toBe(true);
    // Spacing: changes land ~one decision apart (first decision may be
    // immediate), never on consecutive ticks.
    const changeIdx = angles.flatMap((a, i) => (i > 0 && a !== angles[i - 1] ? [i] : []));
    const cadence = Math.round(ACTION.cpuDecisionSeconds * 60);
    for (let k = 1; k < changeIdx.length; k += 1) {
      expect(Math.abs(changeIdx[k] - changeIdx[k - 1] - cadence)).toBeLessThanOrEqual(3);
    }
    if (changeIdx.length > 1) expect(changeIdx[0]).toBeLessThanOrEqual(cadence + 3);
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
      return { x: s.cpu.x, y: s.cpu.y, weapon: s.cpu.actionWeapon, aim: s.cpu.aimAngle, fires: s.engine.events.filter((e) => e.type === 'fire' && e.teamId === 1).length };
    };
    const a = run(rookie);
    const b = run(elite);
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.y).toBeCloseTo(b.y, 6);
    expect(a.weapon).toBe(b.weapon);
    expect(a.aim).toBeCloseTo(b.aim, 6);
    expect(a.fires).toBe(b.fires);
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

  test('walks to a health crate and picks it up when no shot is scheduled', () => {
    const { engine, player, cpu } = setup();
    // A flat run in the right half so the walk to the crate is terrain, not
    // climbing -- and the player sits the other way, so merely advancing on
    // him could never reach the crate.
    let spot: number | null = null;
    for (let x = 1600; x < 3000 && spot === null; x += 8) {
      const y0 = surfaceY(engine, x);
      if ([80, 160, 240].every((dx) => Math.abs(surfaceY(engine, x + dx) - y0) <= 12)) spot = x;
    }
    expect(spot).not.toBeNull();
    const x = spot!;
    cpu.x = x; cpu.y = surfaceY(engine, x); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    cpu.hp = 50;
    // Player 1200px to the left: no sight-fireable shot, so the bot loots.
    player.x = x - 1200;
    player.y = surfaceY(engine, player.x); player.onGround = true; player.vx = 0; player.vy = 0;
    engine.loot.splice(0);
    engine.loot.push({ id: 999001, x: x + 200, y: surfaceY(engine, x + 200) - 12, vx: 0, vy: 0, kind: 'secret', armed: false, fuse: 0, ammoGrant: 2 });

    const startX = cpu.x;
    let picked = false;
    for (let i = 0; i < Math.round(8 / DT) && !picked; i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      picked = cpu.hp > 50;
    }
    expect(cpu.x).toBeGreaterThan(startX + 100);
    // Secret crates heal +20 (updateLoot); nothing else can hurt the bot here.
    expect(cpu.hp).toBe(70);
    expect(engine.loot.some((l) => l.id === 999001)).toBe(false);
  });

  test('does not chase loot instead of firing on a visible target', () => {
    const { engine, player, cpu } = setup();
    const spot = findPair(engine, 300);
    expect(spot).not.toBeNull();
    cpu.x = spot!.x; cpu.y = spot!.y; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot!.x + 300; player.y = surfaceY(engine, spot!.x + 300); player.onGround = true;
    engine.loot.splice(0);
    const lootX = cpu.x - 250;
    engine.loot.push({ id: 999002, x: lootX, y: surfaceY(engine, lootX) - 12, vx: 0, vy: 0, kind: 'plate', armed: false, fuse: 0, ammoGrant: 0 });

    let sawFire = false;
    for (let i = 0; i < Math.round(1.2 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      if (engine.events.some((e) => e.type === 'fire' && e.teamId === 1)) sawFire = true;
    }
    expect(sawFire).toBe(true);
    // The beneficial plate behind the bot is untouched: firing won.
    expect(cpu.vest).toBe(0);
    expect(engine.loot.some((l) => l.id === 999002)).toBe(true);
    expect(cpu.x).toBeGreaterThan(lootX + 100);
  });

  test('keeps the loot goal while airborne in jump recovery', () => {
    const { engine, player, cpu } = setup();
    let spot: number | null = null;
    for (let x = 1600; x < 3000 && spot === null; x += 8) {
      const y0 = surfaceY(engine, x);
      if ([80, 160, 240].every((dx) => Math.abs(surfaceY(engine, x + dx) - y0) <= 12)) spot = x;
    }
    expect(spot).not.toBeNull();
    const x = spot!;
    cpu.x = x; cpu.y = surfaceY(engine, x); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    cpu.hp = 50;
    player.x = x - 1200;
    player.y = surfaceY(engine, player.x); player.onGround = true; player.vx = 0; player.vy = 0;
    engine.loot.splice(0);
    engine.loot.push({ id: 999003, x: x + 200, y: surfaceY(engine, x + 200) - 12, vx: 0, vy: 0, kind: 'secret', armed: false, fuse: 0, ammoGrant: 2 });
    // One grounded tick picks the goal; then simulate the bot leaving the
    // ground (jump recovery): the goal must keep guiding it to the crate.
    // Displacement before the cadence expires only repeats that grounded
    // held input, so assert the moveDir chosen at the first airborne
    // decision instead: with the goal forgotten it would fall back to
    // advancing on the player (-1); retained, it keeps steering +1.
    const internals = engine as unknown as { actionInputs: Map<string, { moveDir: number }> };
    engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
    engine.update(DT);
    const groundedDecisionTick = engine.tick;
    const decisionTicks = Math.round(ACTION.cpuDecisionSeconds / DT);
    let airborneDecisionMoveDir: number | null = null;
    for (let i = 0; i < decisionTicks + 2 && airborneDecisionMoveDir === null; i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      cpu.onGround = false;
      cpu.vy = -200;
      engine.update(DT);
      if (engine.tick >= groundedDecisionTick + decisionTicks) {
        airborneDecisionMoveDir = internals.actionInputs.get(cpu.id)?.moveDir ?? null;
      }
    }
    expect(airborneDecisionMoveDir).toBe(1);

    let picked = false;
    for (let i = 0; i < Math.round(8 / DT) && !picked; i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
      picked = cpu.hp > 50;
    }
    expect(cpu.hp).toBe(70);
    expect(engine.loot.some((l) => l.id === 999003)).toBe(false);
  });

  test('does not steer to a beneficial crate hidden in the subsoil', () => {
    const { engine, player, cpu } = setup({ ...config, map: 'highlands' });
    const internals = engine as unknown as {
      isSubsoil(x: number, y: number): boolean;
      canWormSee(worm: Worm, x: number, y: number): boolean;
      actionInputs: Map<string, { moveDir: number }>;
    };
    // Discriminating pair: a subsoil crate point (air pocket over a cave
    // floor) right of a surface bot, within seek range, that the bot's
    // worm cannot see. Player far left: advancing expects -1, while
    // seeking the hidden crate would steer +1.
    let placed: { px: number; y: number; cx: number; cy: number } | null = null;
    for (let px = 1600; px < 3400 && !placed; px += 10) {
      const base = engine.terrain.surfaceY(px);
      for (let y = base + 40; y < base + 520 && !placed; y += 10) {
        if (engine.terrain.isSolid(px, y) || engine.terrain.isSolid(px, y - 14)) continue;
        if (!engine.terrain.isSolid(px, y + 8)) continue;
        if (!internals.isSubsoil(px, y)) continue;
        for (let off = 20; off <= 200 && !placed; off += 20) {
          const cx = px - off;
          const cy = surfaceY(engine, cx);
          if (internals.isSubsoil(cx, cy)) continue;
          if (Math.hypot(px - cx, y - cy) >= 550) continue;
          cpu.x = cx; cpu.y = cy; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
          if (internals.canWormSee(cpu, px, y)) continue;
          placed = { px, y, cx, cy };
        }
      }
    }
    expect(placed).not.toBeNull();
    cpu.x = placed!.cx; cpu.y = placed!.cy; cpu.vx = 0; cpu.vy = 0; cpu.onGround = true;
    cpu.hp = 50;
    expect(internals.isSubsoil(placed!.px, placed!.y)).toBe(true);
    expect(internals.canWormSee(cpu, placed!.px, placed!.y)).toBe(false);
    expect(Math.hypot(placed!.px - cpu.x, placed!.y - cpu.y)).toBeLessThan(ACTION.cpuLootSeekRange);
    player.x = placed!.cx - 1200;
    player.y = surfaceY(engine, player.x); player.onGround = true; player.vx = 0; player.vy = 0;
    engine.loot.splice(0);
    engine.loot.push({ id: 999004, x: placed!.px, y: placed!.y, vx: 0, vy: 0, kind: 'secret', armed: false, fuse: 0, ammoGrant: 2 });

    const startX = cpu.x;
    engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
    engine.update(DT);
    expect(internals.actionInputs.get(cpu.id)?.moveDir).toBe(-1);
    for (let i = 0; i < Math.round(1.5 / DT); i += 1) {
      engine.setActionInput(player.id, { moveDir: 0, aimAngle: null, jump: false, fire: false });
      engine.update(DT);
    }
    // Never detours right toward the hidden crate; it stays unconsumed.
    expect(cpu.x).toBeLessThan(startX + 1);
    expect(cpu.hp).toBe(50);
    expect(engine.loot.some((l) => l.id === 999004)).toBe(true);
  });
});
