import { expect, test } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/game/config';
import { configKey } from '../../src/game/types';
import { validateBody } from '../../src/api/validation';

test('action mode is opt-in and does not change the duel key', () => {
  expect(DEFAULT_SETTINGS.actionMode).toBe(false);
  expect(sanitizeSettings({}).actionMode).toBe(false);
  expect(sanitizeSettings({ actionMode: true }).actionMode).toBe(true);
  const duel = {
    turnSeconds: 45,
    wind: 'light',
    difficulty: 'veteran',
    map: 'island',
    mode: 'deathmatch',
    loadout: 'default',
  } as const;
  // Existing board rows keep matching: the suffix only appears for action.
  expect(configKey(duel)).toBe('45s-light-veteran-island-deathmatch-default');
  expect(configKey({ ...duel, actionMode: false })).toBe(configKey(duel));
  expect(configKey({ ...duel, actionMode: true })).not.toBe(configKey(duel));
});

test('match registration accepts a boolean actionMode only', () => {
  const body = { clientMatchId: 'c', playerId: 'p', playerName: 'n', teamName: 't' };
  expect(validateBody(body)).toBeNull();
  expect(validateBody({ ...body, actionMode: true })).toBeNull();
  expect(validateBody({ ...body, actionMode: 'yes' })).toBe('invalid actionMode');
});
