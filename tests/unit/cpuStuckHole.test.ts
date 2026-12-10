import { expect, test, vi } from 'vitest';
import type { AiTurnPlan } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';

// Regression test for #451: a CPU worm stuck in a hole kept re-planning,
// re-aiming and re-salvaging until the turn clock ran out. Every plan here
// succeeds to build but never validates at the firing pose, and every
// fallback shot does too — the cycle the salvage gait must not repeat
// forever. Movement between attempts must not reset the attempt budget.
vi.mock('../../src/game/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/game/ai')>();
  return {
    ...actual,
    planAiTurn: (input: { worm: { x: number; y: number } }): AiTurnPlan => ({
      kind: 'attack',
      weapon: 'bazooka',
      fireX: input.worm.x,
      fireY: input.worm.y,
      angle: 0,
      power: 0.5,
      retreatX: input.worm.x,
    }),
    isUsefulAiShot: () => false,
    planAiShot: () => ({ angle: 0, power: 0.5 }),
  };
});

const DT = 1 / 60;

test(
  'CPU stops re-planning after a bounded number of dead plans in one turn',
  () => {
    const engine = new GameEngine({
      turnSeconds: 20,
      wind: 'off',
      difficulty: 'rookie',
      seed: 321884985,
      wormsPerTeam: 1,
    });
    engine.endTurn();
    engine.loot.splice(0);
    engine.mobs.splice(0);

    const cpu = engine.activeWorm!;
    const enemy = engine.teams[0].worms[0];
    cpu.x = 400;
    cpu.y = engine.terrain.groundY(400, 120, engine.terrain.waterY - 120) ?? 500;
    cpu.onGround = true;
    enemy.x = 900;
    enemy.y = engine.terrain.groundY(900, 120, engine.terrain.waterY - 120) ?? 500;

    const turnAtStart = engine.turn;
    const startTick = engine.tick;
    let guard = 0;
    while (engine.turn === turnAtStart && engine.phase !== 'gameover' && guard < 20 * 60) {
      engine.update(DT);
      guard += 1;
    }

    expect(engine.phase).not.toBe('gameover');
    // The turn must end by decision, not by the 20 s clock.
    expect(engine.turn).toBeGreaterThan(turnAtStart);
    expect(engine.tick - startTick).toBeLessThan(12 * 60);
    // Bounded aim attempts: at most maxPlanAttemptsPerTurn adoptions total
    // (planner plans and fallback shots share the budget), so a fourth
    // adoption after a salvage walk must not sneak in.
    const invalidAims = engine.debugLog.filter(
      (entry) => entry.category === 'ai.planInvalid' && entry.turn === turnAtStart,
    ).length;
    expect(invalidAims).toBeLessThanOrEqual(3);
  },
  30000,
);
