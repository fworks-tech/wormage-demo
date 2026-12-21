import { describe, expect, test } from 'vitest';
import { WEAPONS } from '../../src/content/weapons';
import { previewFlight, simulateShot } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';
import type { ActionInput, MatchConfig, Worm } from '../../src/game/types';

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
  // Far east so CPU return fire cannot launch the player mid-assertions.
  cpu.x = 3200; cpu.y = groundAt(3200); cpu.vx = 0; cpu.vy = 0; cpu.onGround = true;
  engine.mobs.forEach((m) => { m.alive = false; });
  engine.events.splice(0);
  return { engine, player, cpu };
}

const idle: ActionInput = { moveDir: 0, aimAngle: null, jump: false, fire: false };

const surfaceY = (engine: GameEngine, x: number) => engine.terrain.surfaceGroundY(x) ?? 500;

function step(engine: GameEngine, seconds: number, input?: ActionInput, wormId?: string) {
  const target = wormId ?? engine.teams[0].worms[0].id;
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    if (input) engine.setActionInput(target, input);
    engine.update(DT);
  }
}

const fireEvents = (engine: GameEngine, teamId?: number) =>
  engine.events.filter((e) => e.type === 'fire' && (teamId === undefined || e.teamId === teamId));

describe('action mode continuous loop (#509)', () => {
  test('snapshot reports actionMode off by default in duel mode', () => {
    const duel = new GameEngine({ ...config, actionMode: false });
    expect(duel.snapshot().actionMode).toBe(false);
    expect(duel.snapshot().turnSeconds).toBe(config.turnSeconds);
    const { engine } = setup();
    expect(engine.snapshot().actionMode).toBe(true);
  });

  test('player walks, jumps and fires with a cooldown, no turns', () => {
    const { engine, player } = setup();
    const startX = player.x;
    step(engine, 0.5, { moveDir: 1, aimAngle: -0.4, jump: false, fire: false }, player.id);
    expect(player.x).toBeGreaterThan(startX + 20);

    step(engine, 0.1, { moveDir: 1, aimAngle: -0.4, jump: true, fire: false }, player.id);
    expect(player.onGround).toBe(false);

    engine.setActionInput(player.id, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'bazooka' });
    engine.update(DT);
    expect(fireEvents(engine, 0)).toHaveLength(1);
    expect(engine.projectilesInFlight.length).toBeGreaterThan(0);

    // Held fire during cooldown does not refire.
    step(engine, 0.5, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'bazooka' }, player.id);
    expect(fireEvents(engine, 0)).toHaveLength(1);
    expect(engine.snapshot().teams[0].worms[0].cooldown).toBeGreaterThan(0);

    // After the 1.5s cooldown it fires again.
    step(engine, 1.2, { ...idle }, player.id);
    step(engine, 0.1, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'bazooka' }, player.id);
    expect(fireEvents(engine, 0).length).toBeGreaterThanOrEqual(2);
  });

  test('aim is full-circle: shotgun can fire downward', () => {
    const { engine, player } = setup();
    engine.setActionInput(player.id, { moveDir: 0, aimAngle: 1.2, jump: false, fire: true, weapon: 'shotgun' });
    engine.update(DT);
    // Pellets spawn downward and die on the ground in the same step; the
    // fire event with the downward angle is the observable proof.
    const fired = fireEvents(engine, 0);
    expect(fired).toHaveLength(1);
    expect((fired[0] as { angle: number }).angle).toBeCloseTo(1.2);
  });

  test('grenade cooks in hand: release throws with a shortened fuse', () => {
    const { engine, player } = setup();
    step(engine, 1, { moveDir: 0, aimAngle: -0.9, jump: false, fire: true, weapon: 'grenade' }, player.id);
    expect(player.litFuse).not.toBeNull();
    expect(player.litFuse!).toBeLessThan(3);
    step(engine, DT, { moveDir: 0, aimAngle: -0.9, jump: false, fire: false, weapon: 'grenade' }, player.id);
    const grenade = engine.projectilesInFlight.find((p) => p.weapon === 'grenade');
    expect(grenade).toBeDefined();
    expect(grenade!.fuse!).toBeLessThan(3);
  });

  test('holding a lit grenade past its fuse detonates in hand', () => {
    const { engine, player } = setup();
    const hp = player.hp;
    step(engine, 3.4, { moveDir: 0, aimAngle: -0.9, jump: false, fire: true, weapon: 'grenade' }, player.id);
    expect(player.hp).toBeLessThan(hp);
    expect(player.litFuse).toBeNull();
  });

  test('CPU fires on its own, gated by the weapon cooldown', () => {
    const { engine, player, cpu } = setup();
    // Open pair 200px apart so the CPU stands still (inside its stop range)
    // with line of sight from the first tick.
    let spot: number | null = null;
    for (let x = 600; x < 3000 && spot === null; x += 10) {
      const a = surfaceY(engine, x);
      const b = surfaceY(engine, x + 200);
      if (Math.abs(a - b) <= 80 && engine.terrain.lineOfSight(x, a - 14, x + 200, b - 14)) spot = x;
    }
    expect(spot).not.toBeNull();
    player.x = spot!; player.y = surfaceY(engine, spot!); player.onGround = true; player.vx = 0; player.vy = 0;
    cpu.x = spot! + 200; cpu.y = surfaceY(engine, spot! + 200); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    engine.events.splice(0);
    step(engine, 1, { ...idle }, player.id);
    // The #508 bot may swap weapons as range closes; the cooldown contract is
    // per weapon: no second bazooka within its 1.5s cooldown.
    const bazookaFires = fireEvents(engine, 1).filter((e) => (e as { weapon?: string }).weapon === 'bazooka');
    expect(bazookaFires.length).toBeLessThanOrEqual(1);
    expect(fireEvents(engine, 1).length).toBeGreaterThanOrEqual(1);
    // Fresh intact pair further east: the first blast scars the terrain
    // around the original spot and can mask the second shot's line of
    // sight, which is not what this test measures.
    let spot2: number | null = null;
    for (let x = spot! + 400; x < 3000 && spot2 === null; x += 10) {
      const a = surfaceY(engine, x);
      const b = surfaceY(engine, x + 200);
      if (Math.abs(a - b) <= 80 && engine.terrain.lineOfSight(x, a - 14, x + 200, b - 14)) spot2 = x;
    }
    expect(spot2).not.toBeNull();
    player.x = spot2!; player.y = surfaceY(engine, spot2!); player.hp = player.maxHp;
    player.onGround = true; player.vx = 0; player.vy = 0; player.launched = false;
    cpu.x = spot2! + 200; cpu.y = surfaceY(engine, spot2! + 200); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0; cpu.launched = false;
    step(engine, 1.2, { ...idle }, player.id);
    expect(fireEvents(engine, 1).length).toBeGreaterThanOrEqual(2);
  });

  test('CPU jumps when its path is blocked', () => {
    const { engine, player, cpu } = setup();
    // A rising face east of the CPU: solid at chest height 30px ahead.
    let spot: number | null = null;
    for (let x = 300; x < 3000 && spot === null; x += 5) {
      const gy = surfaceY(engine, x);
      if (engine.terrain.isSolid(x + 30, gy - 12)) spot = x;
    }
    expect(spot).not.toBeNull();
    cpu.x = spot!; cpu.y = surfaceY(engine, spot!); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    player.x = spot! + 400; player.y = surfaceY(engine, spot! + 400); player.onGround = true; player.vx = 0; player.vy = 0;
    let airborne = false;
    for (let i = 0; i < 120; i += 1) {
      engine.setActionInput(player.id, { ...idle });
      engine.update(DT);
      if (!cpu.onGround || cpu.vy < -20) airborne = true;
    }
    expect(airborne).toBe(true);
  });

  test('legacy turn APIs are inert in action mode', () => {
    const { engine } = setup();
    engine.endTurn();
    engine.startCharge();
    engine.selectWeapon('shotgun');
    engine.fire();
    expect(engine.phase).toBe('aim');
    expect(engine.activeTeam).toBe(0);
    expect(engine.charging).toBe(false);
    expect(engine.weapon).toBe('bazooka');
    expect(engine.projectilesInFlight).toHaveLength(0);
  });

  test('action mode fields one worm for the human and individual bots per CPU team', () => {
    // ADR 0013 roster: the human is a single avatar worm even when the duel
    // setting asks for more; CPU sides keep individual bots (here three per
    // team across two CPU teams, the deathmatch-squad shape).
    const { engine } = setup({ ...config, wormsPerTeam: 3, teamCount: 3 });
    expect(engine.teams[0].isAi).toBe(false);
    expect(engine.teams[0].worms).toHaveLength(1);
    expect(engine.teams[1].worms).toHaveLength(3);
    expect(engine.teams[2].worms).toHaveLength(3);
    expect(engine.teams[1].isAi).toBe(true);
    expect(engine.teams[2].isAi).toBe(true);
  });

  test('finite ammo is per individual worm in action mode', () => {
    const { engine, player } = setup({ ...config, wormsPerTeam: 2 });
    const [bot, otherBot] = engine.teams[1].worms;
    player.actionAmmo!.shotgun = 1;
    engine.setActionInput(player.id, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'shotgun' });
    engine.update(DT);
    expect(player.actionAmmo?.shotgun).toBe(0);
    expect(bot.actionAmmo?.shotgun).toBe(WEAPONS.shotgun.ammo);
    engine.setActionInput(bot.id, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'shotgun' });
    engine.update(DT);
    expect(fireEvents(engine, 0)).toHaveLength(1);
    expect(fireEvents(engine, 1)).toHaveLength(1);
    expect(bot.actionAmmo?.shotgun).toBe((WEAPONS.shotgun.ammo ?? 0) - 1);
    expect(otherBot.actionAmmo?.shotgun).toBe(WEAPONS.shotgun.ammo);
  });

  test('switching weapon while cooking does not strand the lit grenade', () => {
    const { engine, player } = setup();
    step(engine, 0.5, { moveDir: 0, aimAngle: -0.9, jump: false, fire: true, weapon: 'grenade' }, player.id);
    expect(player.litFuse).not.toBeNull();
    step(engine, DT, { moveDir: 0, aimAngle: -0.9, jump: false, fire: false, weapon: 'bazooka' }, player.id);
    expect(player.litFuse).toBeNull();
    expect(engine.projectilesInFlight.find((p) => p.weapon === 'grenade')).toBeDefined();
  });

  test('a launched worm keeps its lit grenade until it can throw', () => {
    const { engine, player } = setup();
    step(engine, 0.3, { moveDir: 0, aimAngle: -0.9, jump: false, fire: true, weapon: 'grenade' }, player.id);
    expect(player.litFuse).not.toBeNull();
    player.launched = true;
    step(engine, DT, { moveDir: 0, aimAngle: -0.9, jump: false, fire: false, weapon: 'grenade' }, player.id);
    expect(player.litFuse).not.toBeNull();
    expect(engine.projectilesInFlight.find((p) => p.weapon === 'grenade')).toBeUndefined();
    player.launched = false;
    step(engine, DT, { moveDir: 0, aimAngle: -0.9, jump: false, fire: false, weapon: 'grenade' }, player.id);
    expect(player.litFuse).toBeNull();
    expect(engine.projectilesInFlight.find((p) => p.weapon === 'grenade')).toBeDefined();
  });

  test('a mine armed by a dying CPU worm credits no player kill', () => {
    const { engine, player, cpu } = setup();
    cpu.hp = 10;
    engine.loot.push({ id: 9999, x: cpu.x, y: cpu.y - 12, vx: 0, vy: 0, kind: 'mine', armed: true, fuse: 0.05, ammoGrant: 0, armedByTeam: cpu.teamId });
    step(engine, 0.3, { ...idle }, player.id);
    expect(cpu.alive).toBe(false);
    expect(engine.snapshot().kills[0]).toBe(0);
  });

  test('launch immunity excludes the shooter, so a point-blank enemy shot lands', () => {
    const { engine, player, cpu } = setup();
    // Flat pair 60px apart with open ground behind the player: at 830px/s the
    // rocket reaches the player well inside the 0.14s immunity window.
    let spot: number | null = null;
    for (let x = 800; x < 2600 && spot === null; x += 10) {
      const y = surfaceY(engine, x);
      if (Math.abs(y - surfaceY(engine, x + 60)) > 6) continue;
      let flat = true;
      for (let bx = x - 300; bx < x; bx += 25) {
        if (Math.abs(surfaceY(engine, bx) - y) > 8) { flat = false; break; }
      }
      if (flat) spot = x;
    }
    expect(spot).not.toBeNull();
    const x = spot!;
    player.x = x; player.y = surfaceY(engine, x); player.vx = 0; player.vy = 0; player.onGround = true;
    cpu.x = x + 60; cpu.y = surfaceY(engine, x + 60); cpu.vx = 0; cpu.vy = 0; cpu.onGround = true;
    const hp = player.hp;
    engine.setActionInput(cpu.id, {
      moveDir: 0,
      aimAngle: Math.atan2((player.y - 14) - (cpu.y - 14), player.x - cpu.x),
      jump: false,
      fire: true,
      weapon: 'bazooka',
    });
    engine.update(DT);
    expect(fireEvents(engine, 1)).toHaveLength(1);
    step(engine, 0.12, { ...idle }, player.id);
    expect(player.hp).toBeLessThan(hp);
  });

  test('CPU does not fire at a subsoil player its worm cannot see', () => {
    const { engine, player, cpu } = setup({ ...config, map: 'highlands' });
    // Search for a discriminating pair: terrain line of sight open, but the
    // sight rule denies it (surface CPU, subsoil player near a cave floor).
    const internals = engine as unknown as {
      isSubsoil(x: number, y: number): boolean;
      canWormSee(worm: Worm, x: number, y: number): boolean;
    };
    let placed: { px: number; y: number; cx: number; cy: number } | null = null;
    for (let px = 300; px < 3400 && !placed; px += 10) {
      const base = engine.terrain.surfaceY(px);
      for (let y = base + 40; y < base + 520 && !placed; y += 10) {
        if (engine.terrain.isSolid(px, y) || engine.terrain.isSolid(px, y - 14)) continue;
        if (!engine.terrain.isSolid(px, y + 8)) continue;
        if (!internals.isSubsoil(px, y)) continue;
        for (let off = -200; off <= 200 && !placed; off += 20) {
          const cx = px + off;
          const cy = surfaceY(engine, cx);
          if (internals.isSubsoil(cx, cy)) continue;
          if (Math.hypot(px - cx, y - cy) >= 550) continue;
          if (!engine.terrain.lineOfSight(cx, cy - 14, px, y - 14)) continue;
          cpu.x = cx; cpu.y = cy; cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
          if (internals.canWormSee(cpu, px, y - 14)) continue;
          placed = { px, y, cx, cy };
        }
      }
    }
    expect(placed).not.toBeNull();
    cpu.x = placed!.cx; cpu.y = placed!.cy; cpu.vx = 0; cpu.vy = 0; cpu.onGround = true;
    player.x = placed!.px; player.y = placed!.y; player.vx = 0; player.vy = 0; player.onGround = true;
    // The shot is geometrically available; only the sight rule can hold it.
    expect(engine.terrain.lineOfSight(cpu.x, cpu.y - 14, player.x, player.y - 14)).toBe(true);
    engine.events.splice(0);
    step(engine, 1.5, { ...idle }, player.id);
    expect(fireEvents(engine, 1)).toHaveLength(0);
  });

  test('CPU aim compensates gravity through the shared simulation', () => {
    const { engine, player, cpu } = setup();
    let spot: number | null = null;
    for (let x = 600; x < 2600 && spot === null; x += 10) {
      const a = surfaceY(engine, x);
      const b = surfaceY(engine, x + 500);
      if (Math.abs(a - b) <= 40 && engine.terrain.lineOfSight(x, a - 14, x + 500, b - 14)) spot = x;
    }
    expect(spot).not.toBeNull();
    player.x = spot!; player.y = surfaceY(engine, spot!); player.onGround = true; player.vx = 0; player.vy = 0;
    cpu.x = spot! + 500; cpu.y = surfaceY(engine, spot! + 500); cpu.onGround = true; cpu.vx = 0; cpu.vy = 0;
    const cpuInput = (engine as unknown as { actionCpuInput(worm: Worm): ActionInput }).actionCpuInput(cpu);
    const angle = cpuInput.aimAngle!;
    const end = simulateShot(
      engine.terrain,
      cpu.x + Math.cos(angle) * 18,
      cpu.y - 14 + Math.sin(angle) * 18,
      angle,
      1,
      'bazooka',
      0,
      1.5,
    );
    expect(Math.hypot(end.x - player.x, end.y - (player.y - 14))).toBeLessThan(40);
  });

  test('action processing stops when an explosion finishes the match', () => {
    const { engine, player, cpu } = setup();
    player.hp = 10;
    cpu.hp = 10;
    // One life left (#512): the first death must end the match for the guard.
    player.lives = 1;
    cpu.lives = 1;
    player.litFuse = 0.01;
    cpu.litFuse = 0.01;
    player.actionFireHeld = true;
    cpu.actionFireHeld = true;
    engine.update(DT);
    expect(player.alive).toBe(false);
    // The CPU fuse must not be processed after the match already ended.
    expect(cpu.alive).toBe(true);
    expect(engine.phase).toBe('gameover');
    expect(engine.winnerTeam).toBe(1);
  });

  test('worm stepping stops when a fall death ends the match', () => {
    const { engine, player, cpu } = setup();
    player.lives = 1;
    cpu.lives = 1;
    // Both worms land lethally this tick; the player is stepped first.
    for (const worm of [player, cpu]) {
      worm.hp = 10;
      worm.y = surfaceY(engine, worm.x) - 30;
      worm.vx = 0;
      worm.vy = 2000;
      worm.onGround = false;
      worm.fallDistance = 1000;
    }
    engine.setActionInput(player.id, { ...idle });
    engine.setActionInput(cpu.id, { ...idle });
    engine.update(DT);
    expect(player.alive).toBe(false);
    // The winner must not be stepped (and killed) after the match ended.
    expect(cpu.alive).toBe(true);
    expect(engine.phase).toBe('gameover');
    expect(engine.winnerTeam).toBe(1);
  });

  test('loot processing stops when a mine detonation finishes the match', () => {
    const { engine, player, cpu } = setup();
    player.hp = 10;
    cpu.hp = 10;
    player.lives = 1;
    cpu.lives = 1;
    engine.loot.push({ id: 9998, x: player.x, y: player.y - 12, vx: 0, vy: 0, kind: 'mine', armed: true, fuse: 0.01, ammoGrant: 0, armedByTeam: player.teamId });
    engine.loot.push({ id: 9999, x: cpu.x, y: cpu.y - 12, vx: 0, vy: 0, kind: 'mine', armed: true, fuse: 0.01, ammoGrant: 0, armedByTeam: cpu.teamId });
    engine.update(DT);
    expect(player.alive).toBe(false);
    expect(cpu.alive).toBe(true);
    expect(engine.phase).toBe('gameover');
    expect(engine.winnerTeam).toBe(1);
  });

  test('snapshot timeLeft counts down the action match', () => {
    const { engine, player } = setup();
    expect(engine.snapshot().timeLeft).toBeCloseTo(300);
    // The HUD divides timeLeft by turnSeconds; both must use the match duration.
    expect(engine.snapshot().turnSeconds).toBe(300);
    step(engine, 2, { ...idle }, player.id);
    expect(engine.snapshot().timeLeft).toBeCloseTo(298);
    expect(engine.snapshot().turnSeconds).toBe(300);
  });

  test('grenade preview can use the remaining lit fuse', () => {
    const { engine, player } = setup();
    const sx = player.x;
    const sy = player.y - 14;
    const pathLength = (pts: ReadonlyArray<{ x: number; y: number }>) =>
      pts.reduce((sum, pt, i) => (i === 0 ? sum : sum + Math.hypot(pt.x - pts[i - 1].x, pt.y - pts[i - 1].y)), 0);
    const full = previewFlight(engine.terrain, sx, sy, -0.9, 1, 'grenade', 0);
    const cooked = previewFlight(engine.terrain, sx, sy, -0.9, 1, 'grenade', 0, 16, 0.5);
    expect(pathLength(cooked)).toBeLessThan(pathLength(full));
  });

  test('player anchors, swings, reels and releases the rope in action mode (#517)', () => {
    const { engine, player } = setup();
    // Flat ground mock (see rope.test.ts): ceiling above gives a vertical
    // 360° anchor for a straight-down hang.
    Object.assign(engine.terrain, {
      isSolid: (x: number, y: number) => y >= 500 || (x >= 300 && x <= 500 && y <= 300),
      groundY: (_x: number, fromY: number, maxDown = 260) => (fromY <= 500 && fromY + maxDown >= 500 ? 500 : null),
      waterY: 900,
    });
    player.x = 400;
    player.y = 500;
    player.onGround = true;
    player.vx = 0;
    player.vy = 0;
    player.fallDistance = 0;
    player.aimAngle = -Math.PI / 2;

    step(engine, 0.05, { moveDir: 0, aimAngle: -Math.PI / 2, jump: false, fire: false, rope: true }, player.id);
    expect(player.rope).not.toBeNull();
    const anchor = { x: player.rope!.anchorX, y: player.rope!.anchorY };
    expect(engine.terrain.isSolid(anchor.x, anchor.y)).toBe(true);

    // Reeling in shortens the rope (W held = reel in).
    const lenBefore = player.rope!.length;
    step(engine, 0.5, { moveDir: 1, aimAngle: -Math.PI / 2, jump: false, fire: false, rope: true, reel: -1 }, player.id);
    expect(player.rope).not.toBeNull();
    expect(player.rope!.length).toBeLessThan(lenBefore);
    // No NaN while swinging against rock.
    expect(Number.isFinite(player.x)).toBe(true);
    expect(Number.isFinite(player.y)).toBe(true);
    expect(engine.terrain.isSolid(player.x, player.y - 6)).toBe(false);

    // Releasing the rope key detaches.
    step(engine, 0.05, { ...idle, rope: false }, player.id);
    expect(player.rope).toBeNull();
  });

  test('jump releases the rope in action mode (#517)', () => {
    const { engine, player } = setup();
    Object.assign(engine.terrain, {
      isSolid: (x: number, y: number) => y >= 500 || (x >= 300 && x <= 500 && y <= 300),
      groundY: (_x: number, fromY: number, maxDown = 260) => (fromY <= 500 && fromY + maxDown >= 500 ? 500 : null),
      waterY: 900,
    });
    player.x = 400;
    player.y = 500;
    player.onGround = true;
    player.vx = 0;
    player.vy = 0;
    player.fallDistance = 0;
    player.aimAngle = -Math.PI / 2;
    step(engine, 0.05, { moveDir: 0, aimAngle: -Math.PI / 2, jump: false, fire: false, rope: true }, player.id);
    expect(player.rope).not.toBeNull();
    step(engine, 0.05, { ...idle, jump: true, rope: true }, player.id);
    expect(player.rope).toBeNull();
  });

  test('mobs receive continuous orders with no turns involved', () => {
    const { engine } = setup();
    engine.mobs.forEach((m) => { m.alive = true; });
    const starts = engine.mobs.map((m) => ({ x: m.x }));
    step(engine, 4, { ...idle }, engine.teams[0].worms[0].id);
    const moved = engine.mobs.some((m, i) => Math.abs(m.x - starts[i].x) > 5);
    expect(moved).toBe(true);
    expect(engine.phase).not.toBe('gameover');
  });
});
