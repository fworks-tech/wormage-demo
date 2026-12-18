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

function stepTicks(engine: GameEngine, seconds: number) {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) engine.update(DT);
}

describe('action lives, vest and parachute respawn (#512)', () => {
  test('snapshot expires lives and vest only in action mode', () => {
    const { engine } = setup();
    const snap = engine.snapshot();
    expect(snap.teams[0].worms[0].lives).toBe(ACTION.lives);
    expect(snap.teams[0].worms[0].vest).toBe(0);
    const duel = new GameEngine({ ...config, actionMode: false });
    const duelSnap = duel.snapshot();
    expect('lives' in duelSnap.teams[0].worms[0]).toBe(false);
    expect('vest' in duelSnap.teams[0].worms[0]).toBe(false);
  });

  test('first death schedules a parachute respawn and the match continues', () => {
    const { engine, player } = setup();
    const blast = (engine as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
    }).blast.bind(engine);
    engine.events.splice(0);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    expect(player.alive).toBe(false);
    expect(player.lives).toBe(ACTION.lives - 1);
    expect(player.respawnLeft).toBeGreaterThan(0);
    expect(engine.phase).not.toBe('gameover');

    stepTicks(engine, ACTION.respawnDelay + 0.05);
    expect(player.alive).toBe(true);
    expect(player.hp).toBe(player.maxHp);
    expect(player.parachuting).toBe(true);
    expect(player.vy).toBeLessThanOrEqual(ACTION.parachuteSpeed + 1);
    expect(player.vest).toBe(0);
    expect(player.respawnLeft).toBeNull();
  });

  test('held input submitted on the revival tick is cleared, fresh input then fires', () => {
    const { engine, player } = setup();
    const blast = (engine as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
    }).blast.bind(engine);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    expect(player.alive).toBe(false);
    expect(player.respawnLeft).not.toBeNull();

    // Held fire/move/rope every tick, including the tick respawnLeft crosses
    // zero: stepRespawns must clear it before the revived worm acts.
    const held = { moveDir: 1 as const, aimAngle: -0.4, jump: false, fire: true, weapon: 'shotgun' as const, rope: true, reel: 0 as const };
    let guard = 0;
    while (!player.alive && guard < 600) {
      engine.setActionInput(player.id, held);
      engine.update(DT);
      guard += 1;
    }
    expect(player.alive).toBe(true);
    expect(player.parachuting).toBe(true);
    expect(engine.events.filter((e) => e.type === 'fire' && e.teamId === 0)).toHaveLength(0);
    expect(engine.projectilesInFlight.filter((p) => p.shooterId === player.id)).toHaveLength(0);
    expect(player.actionAmmo?.shotgun).toBeGreaterThan(0);
    expect(player.rope).toBeNull();
    expect(player.vx).toBe(0);

    // The stored input stays neutral: one more tick without submitting must
    // not move the worm sideways (still parachuting, straight down).
    const reviveX = player.x;
    engine.update(DT);
    expect(player.x).toBe(reviveX);
    expect(engine.projectilesInFlight.filter((p) => p.shooterId === player.id)).toHaveLength(0);

    // Fresh input on the revived worm takes effect immediately.
    const ammoBefore = player.actionAmmo?.shotgun ?? 0;
    engine.setActionInput(player.id, { moveDir: 0, aimAngle: -0.4, jump: false, fire: true, weapon: 'shotgun' });
    engine.update(DT);
    expect(engine.events.filter((e) => e.type === 'fire' && e.teamId === 0)).toHaveLength(1);
    expect(player.actionAmmo?.shotgun).toBe(ammoBefore - 1);
    expect(player.cooldowns?.shotgun ?? 0).toBeGreaterThan(0);
  });

  test('second death ends the match and credits the killer', () => {
    const { engine, player } = setup();
    const blast = (engine as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
    }).blast.bind(engine);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    stepTicks(engine, ACTION.respawnDelay + 0.05);
    expect(player.alive).toBe(true);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    expect(player.lives).toBe(0);
    expect(player.respawnLeft).toBeNull();
    expect(engine.phase).toBe('gameover');
    expect(engine.winnerTeam).toBe(1);
    expect(engine.kills[1]).toBe(2);
  });

  test('vest absorbs a fraction of damage before hp and splits across three plates', () => {
    const { engine, player } = setup();
    const maxVest = ACTION.maxVestPlates * ACTION.plateDurability;
    player.vest = maxVest;
    const hurt = (engine as unknown as {
      hurt(worm: typeof player, amount: number, x: number, y: number, sourceTeam: number | null, impulseScale?: number, source?: 'weapon'): void;
    }).hurt.bind(engine);
    hurt(player, 40, player.x, player.y - 13, 1, 0, 'weapon');
    // 50% absorbed by the vest, 50% to hp.
    expect(player.vest).toBeCloseTo(maxVest - 20, 5);
    expect(player.hp).toBeCloseTo(player.maxHp - 20, 5);
    const snap = engine.snapshot();
    // Three blue segments drawn in the renderer; the snapshot carries durability.
    expect(snap.teams[0].worms[0].vest).toBeCloseTo(maxVest - 20, 5);
  });

  test('plate pickup respects the three-plate cap and is ignored when full', () => {
    const { engine, player } = setup();
    const maxVest = ACTION.maxVestPlates * ACTION.plateDurability;
    player.vest = maxVest;
    const loot = engine.loot;
    loot.push({ id: 999001, x: player.x, y: player.y - 12, vx: 0, vy: 0, kind: 'plate', armed: false, fuse: 0, ammoGrant: 0 });
    stepTicks(engine, 0.1);
    expect(player.vest).toBe(maxVest);
    expect(engine.loot.some((l) => l.id === 999001)).toBe(true);

    // Remove the ignored full-vest plate so only the second pickup is in range.
    engine.loot = engine.loot.filter((l) => l.id !== 999001);
    player.vest = ACTION.plateDurability;
    // engine.loot is replaced by updateLoot's filter, so push on the live array.
    engine.loot.push({ id: 999002, x: player.x, y: player.y - 12, vx: 0, vy: 0, kind: 'plate', armed: false, fuse: 0, ammoGrant: 0 });
    stepTicks(engine, 0.1);
    expect(player.vest).toBe(ACTION.plateDurability * 2);
    // Consumed items are filtered from the live loot list on the same update.
    expect(engine.loot.some((l) => l.id === 999002)).toBe(false);
  });

  test('parachute landing deals no fall damage and clears the chute', () => {
    const { engine, player } = setup();
    const blast = (engine as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
    }).blast.bind(engine);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    stepTicks(engine, ACTION.respawnDelay + 0.1);
    expect(player.parachuting).toBe(true);
    const hpAtSpawn = player.hp;
    stepTicks(engine, 6);
    expect(player.onGround).toBe(true);
    expect(player.parachuting).toBe(false);
    expect(player.hp).toBe(hpAtSpawn);
  });

  test('duel mode is unchanged: death is final and no respawn is scheduled', () => {
    const duel = new GameEngine({ ...config, actionMode: false });
    const player = duel.teams[0].worms[0];
    const blast = (duel as unknown as {
      blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
    }).blast.bind(duel);
    blast(player.x, player.y - 13, 500, 90, 0, 1, 'explosion');
    expect(player.alive).toBe(false);
    expect(player.respawnLeft).toBeNull();
    expect(player.parachuting).toBe(false);
  });
});
