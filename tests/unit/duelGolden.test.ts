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
  mode: 'fort',
});

/**
 * Golden flag-off duel baseline (ADR 0013): a seeded duel driven by scripted
 * inputs must reach the same final state on every run. The hash pins the
 * duel path so action-mode work on shared engine code cannot silently drift
 * turn-based behaviour; regenerate it only with a deliberate duel change.
 */
function playScriptedDuel(): GameEngine {
  const engine = new GameEngine(config());
  // Bazooka-only CPU, as in replay.test: keeps the run on the unchanged spawn layout.
  engine.teams[1].ammo = { bazooka: Infinity, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 };
  let lastTurn = -1;
  let plan: { angle: number; power: number } | null = null;

  const tick = () => engine.update(DT);
  while (engine.phase !== 'gameover' && engine.tick < MAX_TICKS) {
    if (engine.phase === 'aim' && !engine.teams[engine.activeTeam].isAi) {
      if (engine.turn !== lastTurn) {
        lastTurn = engine.turn;
        plan = null;
        const shooter = engine.activeWorm;
        if (!shooter) {
          tick();
          continue;
        }
        plan = planAiShot(
          engine.terrain,
          shooter,
          engine.teams.flatMap((team) => team.worms).filter((worm) => worm.alive),
          engine.wind,
          { angleError: 0, powerError: 0 },
          () => 0.5,
        ) ?? { angle: -0.55, power: 0.7 };
        engine.record({ type: 'aim', delta: plan.angle - shooter.aimAngle });
        engine.record({ type: 'weapon', id: 'bazooka' });
        engine.record({ type: 'startCharge' });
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

function goldenHash(engine: GameEngine): number {
  const round = (v: number): number => Math.round(v * 1000);
  const parts: string[] = [
    `tick=${engine.tick}`,
    `winner=${engine.winnerTeam}`,
    `end=${engine.endReason}`,
    `kills=${engine.kills.join(',')}`,
  ];
  for (const team of engine.teams) {
    for (const worm of team.worms) {
      parts.push(`${worm.id}:${worm.alive ? 1 : 0}:${worm.hp}:${round(worm.x)},${round(worm.y)}`);
    }
  }
  for (const mob of engine.mobs) {
    parts.push(`mob:${mob.alive ? 1 : 0}:${mob.hp}:${round(mob.x)},${round(mob.y)}`);
  }
  const text = parts.join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

test('flag-off duel reaches the golden final state', () => {
  const engine = playScriptedDuel();
  expect(engine.phase).toBe('gameover');
  // Recorded from main (4044498) before the action roster change; see ADR 0013.
  // The pre-action commit (e3f6126) hashes differently (1705342493): duel
  // behaviour legitimately changed since (mob connectivity repair #518), so
  // this pins the duel forward from the shipped action mode instead.
  expect(goldenHash(engine)).toBe(2851195119);
}, 30_000);
