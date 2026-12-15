import { describe, expect, test } from 'vitest';
import { ACTION } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { actionHudModel } from '../../src/ui/actionHud';
import type { MatchConfig } from '../../src/game/types';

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

describe('action HUD model (#510)', () => {
  test('derives player hp, lives, vest segments, weapon and cooldown from the snapshot', () => {
    const engine = new GameEngine(config);
    const snap = engine.snapshot();
    const model = actionHudModel(snap);
    expect(model).not.toBeNull();
    expect(model!.hp).toBe(100);
    expect(model!.lives).toBe(ACTION.lives);
    expect(model!.vestPlates).toHaveLength(ACTION.maxVestPlates);
    expect(model!.weapon).toBe('bazooka');
    expect(model!.cooldownRatio).toBe(0);
    expect(model!.matchSecondsLeft).toBe(ACTION.matchSeconds);
  });

  test('vest segments drain with durability', () => {
    const engine = new GameEngine(config);
    const worm = engine.teams[0].worms[0];
    worm.vest = ACTION.plateDurability + 25;
    const model = actionHudModel(engine.snapshot())!;
    expect(model.vestPlates[0]).toBe(1);
    expect(model.vestPlates[1]).toBeCloseTo(0.5, 5);
    expect(model.vestPlates[2]).toBe(0);
  });

  test('cooldown ratio follows the selected weapon cooldown', () => {
    const engine = new GameEngine(config);
    const worm = engine.teams[0].worms[0];
    worm.cooldowns = { bazooka: 0.75 };
    const model = actionHudModel(engine.snapshot())!;
    expect(model.cooldownRatio).toBeCloseTo(0.5, 5);
    expect(model.cooldownSeconds).toBeCloseTo(0.75, 5);
  });

  test('returns null in duel mode', () => {
    const duel = new GameEngine({ ...config, actionMode: false });
    expect(actionHudModel(duel.snapshot())).toBeNull();
  });
});
