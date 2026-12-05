import { expect, test, vi } from 'vitest';
import type { AiTurnPlan } from '../../src/game/ai';
import { GameEngine } from '../../src/game/engine';

// A plan that never validates: fire in place, but the firing pose is always
// ruled useless. Without salvage the CPU aims briefly, then passes with the
// clock nearly full — the "walks, stops, aims, passes" give-up.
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
    planAiShot: () => null,
  };
});

const DT = 1 / 60;

function driveToCpuTurn(engine: GameEngine): void {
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
  expect(engine.teams[engine.activeTeam]?.isAi).toBe(true);
}

function runCpuTurn(engine: GameEngine): number {
  const turnAtStart = engine.turn;
  const startTick = engine.tick;
  let guard = 0;
  while (engine.turn === turnAtStart && engine.phase !== 'gameover' && guard < 8000) {
    engine.update(DT);
    guard += 1;
  }
  return engine.tick - startTick;
}

test(
  'CPU with a dead plan advances toward the enemy instead of passing early',
  () => {
    planCalls = 0;
    const engine = new GameEngine({
      turnSeconds: 10,
      wind: 'light',
      difficulty: 'veteran',
      seed: 321884985,
      wormsPerTeam: 1,
    });
    driveToCpuTurn(engine);
    const turnAtStart = engine.turn;
    const wormId = engine.activeWorm?.id;
    const startX = engine.activeWorm?.x ?? 0;
    expect(wormId).toBeDefined();

    const lasted = runCpuTurn(engine);
    // The turn must survive: gameover here is a failure, not a pass.
    expect(engine.phase).not.toBe('gameover');

    const logged = (category: string): boolean =>
      engine.debugLog.some((e) => e.category === category && e.turn === turnAtStart);
    expect(logged('ai.planInvalid')).toBe(true);
    expect(logged('ai.salvage')).toBe(true);
    // The core regression: the turn must outlive the aim-and-pass window...
    expect(lasted).toBeGreaterThan(90);
    // ...and the worm must have done something real: closed distance.
    const ended = engine.teams.flatMap((t) => t.worms).find((w) => w.id === wormId);
    expect(Math.abs((ended?.x ?? startX) - startX)).toBeGreaterThan(5);
  },
  30000,
);

test(
  'weak CPU crowded by an enemy backs off instead of passing',
  () => {
    planCalls = 0;
    const engine = new GameEngine({
      turnSeconds: 10,
      wind: 'light',
      difficulty: 'veteran',
      seed: 321884985,
      wormsPerTeam: 1,
    });
    driveToCpuTurn(engine);
    const turnAtStart = engine.turn;
    const worm = engine.activeWorm;
    expect(worm).toBeDefined();
    // Weak and crowded: under half HP with an enemy at melee range.
    worm!.hp = Math.floor(worm!.maxHp * 0.2);
    const foe = engine.teams
      .filter((t) => t.id !== worm!.teamId)
      .flatMap((t) => t.worms)
      .find((w) => w.alive);
    expect(foe).toBeDefined();
    foe!.x = worm!.x + 100;
    const startX = worm!.x;

    runCpuTurn(engine);
    // The turn must survive: gameover here is a failure, not a pass.
    expect(engine.phase).not.toBe('gameover');

    const salvage = engine.debugLog.find((e) => e.category === 'ai.salvage' && e.turn === turnAtStart);
    expect(salvage?.data?.['mode']).toBe('flee');
    const ended = engine.teams.flatMap((t) => t.worms).find((w) => w.id === worm!.id);
    // Backed off: further from the start than a step, away from the foe.
    expect((ended?.x ?? startX) < startX).toBe(true);
  },
  30000,
);
