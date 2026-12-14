import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import type { ActionInput, MatchConfig } from '../../src/game/types';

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

function setup() {
  const engine = new GameEngine(config);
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

  test('CPU worm drives itself without external input', () => {
    const { engine, cpu } = setup();
    const startX = cpu.x;
    step(engine, 6, { ...idle }, engine.teams[0].worms[0].id);
    const moved = Math.abs(cpu.x - startX) > 10;
    expect(moved || fireEvents(engine, 1).length > 0).toBe(true);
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
