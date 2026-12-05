import { expect, test, vi } from 'vitest';
import type { AiTurnPlan } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';

// A fallback shot that always exists but never validates: without a retry
// bound the CPU would retarget in place forever, burning the turn without
// moving. One in-place retarget, then it must walk.
let planCalls = 0;
vi.mock('../../src/game/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/game/ai')>();
  return {
    ...actual,
    planAiTurn: (input: { worm: { x: number; y: number } }): AiTurnPlan | null => {
      planCalls += 1;
      if (planCalls > 1) return null;
      return {
        kind: 'attack',
        weapon: 'bazooka',
        fireX: input.worm.x,
        fireY: input.worm.y,
        angle: 0,
        power: 0.5,
        retreatX: input.worm.x,
      };
    },
    isUsefulAiShot: () => false,
    planAiShot: () => ({ angle: 0, power: 0.5 }),
  };
});

const DT = 1 / 60;

test(
  'salvage retargets once in place, then moves instead of looping',
  () => {
    planCalls = 0;
    const engine = new GameEngine({
      turnSeconds: 10,
      wind: 'light',
      difficulty: 'veteran',
      seed: 321884985,
      wormsPerTeam: 1,
    });
    let guard = 0;
    while (
      engine.phase !== 'gameover' &&
      !(engine.phase === 'aim' && engine.teams[engine.activeTeam]?.isAi === true) &&
      guard < 8000
    ) {
      engine.update(DT);
      guard += 1;
    }
    expect(engine.phase).not.toBe('gameover');
    const turnAtStart = engine.turn;
    const wormId = engine.activeWorm?.id;
    const startX = engine.activeWorm?.x ?? 0;
    while (engine.turn === turnAtStart && engine.phase !== 'gameover' && guard < 8000) {
      engine.update(DT);
      guard += 1;
    }
    expect(engine.phase).not.toBe('gameover');
    // The loop is broken only if the worm actually moved.
    const ended = engine.teams.flatMap((t) => t.worms).find((w) => w.id === wormId);
    expect(Math.abs((ended?.x ?? startX) - startX)).toBeGreaterThan(5);
  },
  30000,
);
