import { expect, test } from 'vitest';
import { planAiShot } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';
import type { MatchConfig } from '../../src/game/types';

const DT = 1 / 60;
const MAX_TICKS = 60 * 300;

const config = (): MatchConfig => ({
  turnSeconds: 30,
  wind: 'light',
  difficulty: 'veteran',
  seed: 777,
  wormsPerTeam: 3,
  // Keep the scripted wipeout on the unchanged spawn layout.
  mode: 'fort',
});

function replayEngine(): GameEngine {
  const engine = new GameEngine(config());
  // Start with bazookas so the CPU does not evaluate every weapon before its first pickup.
  engine.teams[1].ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  return engine;
}

/**
 * Play one match through recorded inputs: a walk, a low grenade that bounces,
 * then bazooka shots planned by the legacy solver until the match ends.
 */
function recordMatch(): GameEngine {
  const engine = replayEngine();
  let lastTurn = -1;
  let plan: { angle: number; power: number } | null = null;
  let grenadeThrown = false;

  const tick = () => engine.update(DT);

  while (engine.phase !== 'gameover' && engine.tick < MAX_TICKS) {
    if (engine.phase === 'aim' && !engine.teams[engine.activeTeam].isAi) {
      if (engine.turn !== lastTurn) {
        lastTurn = engine.turn;
        const shooter = engine.activeWorm;
        if (!shooter) {
          tick();
          continue;
        }
        if (!grenadeThrown) {
          grenadeThrown = true;
          engine.record({ type: 'move', dir: 1 });
          for (let i = 0; i < 20; i += 1) tick();
          engine.record({ type: 'move', dir: 0 });
          engine.record({ type: 'weapon', id: 'grenade' });
          engine.record({ type: 'aim', delta: -0.1 - shooter.aimAngle });
          engine.record({ type: 'startCharge' });
          for (let i = 0; i < 10; i += 1) tick();
          engine.record({ type: 'releaseCharge' });
          continue;
        }
        const target = engine.teams[1].worms
          .filter((worm) => worm.alive)
          .sort(
            (a, b) =>
              Math.hypot(a.x - shooter.x, a.y - shooter.y) - Math.hypot(b.x - shooter.x, b.y - shooter.y),
          )[0];
        if (target) {
          plan = planAiShot(
            engine.terrain,
            shooter,
            engine.teams.flatMap((team) => team.worms).filter((worm) => worm.alive),
            engine.wind,
            { angleError: 0, powerError: 0 },
            () => 0.5,
          );
          // The replay driver may miss deliberately; it only needs a deterministic action log.
          plan ??= { angle: -0.55, power: 0.7 };
          engine.record({ type: 'aim', delta: plan.angle - shooter.aimAngle });
          engine.record({ type: 'weapon', id: 'bazooka' });
          engine.record({ type: 'startCharge' });
        }
        continue;
      }
      if (plan && engine.charging && engine.power >= plan.power) {
        engine.record({ type: 'releaseCharge' });
        plan = null;
      }
    }
    tick();
  }

  return engine;
}

test('the dispatcher covers jump and end turn', () => {
  const engine = new GameEngine(config());
  const worm = engine.activeWorm;
  expect(worm).not.toBeNull();

  engine.applyAction({ type: 'jump' });
  expect(worm!.vy).toBeLessThan(0);
  expect(engine.events.some((event) => event.type === 'jump')).toBe(true);

  engine.applyAction({ type: 'endTurn' });
  expect(engine.activeTeam).toBe(1);
});

test('a recorded match replays to the same final snapshot', () => {
  const live = recordMatch();

  expect(live.phase).toBe('gameover');
  expect(live.endReason).toBe('wipeout');
  expect(live.log.some((entry) => entry.action.type === 'move')).toBe(true);
  expect(live.events.some((event) => event.type === 'bounce')).toBe(true);
  // The CPU engages adjacent mobs when they are the closer threat (#125, #332),
  // so worm kills are emergent: combat is proven by kills, blast-killed mobs
  // (a drowned mob sets alive = false with no combat entry) or mob bites.
  expect(
    live.kills[0] + live.kills[1] > 0 ||
      live.debugLog.some((entry) => entry.category === 'combat.mobDeath') ||
      live.events.some((event) => event.type === 'hurt' && event.source === 'mob'),
  ).toBe(true);

  const replay = replayEngine();
  let cursor = 0;
  while (replay.phase !== 'gameover' && replay.tick < MAX_TICKS) {
    while (cursor < live.log.length && live.log[cursor].tick === replay.tick) {
      replay.applyAction(live.log[cursor].action);
      cursor += 1;
    }
    replay.update(DT);
  }

  expect(cursor).toBe(live.log.length);
  expect(replay.tick).toBe(live.tick);
  expect(replay.snapshot()).toEqual(live.snapshot());
  expect(replay.winnerTeam).toBe(live.winnerTeam);
  expect(replay.endReason).toBe(live.endReason);
  expect(replay.kills).toEqual(live.kills);
  expect(replay.elapsed).toBeCloseTo(live.elapsed, 10);
}, 15_000);
