import { expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { pickAiDecision } from '../../src/ui/AiDecisionOverlay';
import type { MatchConfig } from '../../src/game/types';

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 30,
  wind: 'light',
  difficulty: 'veteran',
  seed: 4242,
  wormsPerTeam: 3,
  ...overrides,
});

const DT = 1 / 60;

test('pickAiDecision reads the latest ai.plan entry', () => {
  expect(pickAiDecision([])).toBeNull();
  expect(pickAiDecision([{ category: 'ai.fire', data: {} }])).toBeNull();
  expect(
    pickAiDecision([
      { category: 'ai.plan', data: { kind: 'attack', weapon: 'bazooka', fireX: 1, fireY: 2, profile: 'textbook', mood: 'normal' } },
      { category: 'ai.fire', data: {} },
      { category: 'ai.plan', data: { kind: 'rope', weapon: 'grenade', fireX: 3, fireY: 4, profile: 'devil', mood: 'revenge' } },
    ]),
  ).toEqual({ kind: 'rope', weapon: 'grenade', fireX: 3, fireY: 4, profile: 'devil', mood: 'revenge' });
});

test('pickAiDecision skips malformed plan entries', () => {
  expect(pickAiDecision([{ category: 'ai.plan', data: { kind: 'attack' } }])).toBeNull();
  expect(pickAiDecision([{ category: 'ai.plan' }])).toBeNull();
});

test('a real CPU turn logs its kind and profile', () => {
  for (const profile of [undefined, 'devil'] as const) {
    const engine = new GameEngine(config(profile === undefined ? {} : { cpuProfile: profile }));
    engine.endTurn();
    let guard = 0;
    while (guard++ < 60 * 20 && !engine.debugLog.some((e) => e.category === 'ai.plan')) engine.update(DT);
    const entry = engine.debugLog.filter((e) => e.category === 'ai.plan').at(-1);
    expect(entry).toBeDefined();
    expect(typeof entry?.data?.kind).toBe('string');
    expect(entry?.data?.profile).toBe(profile ?? 'textbook');
  }
});
