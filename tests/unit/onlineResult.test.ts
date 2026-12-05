import { expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import type { MatchConfig } from '../../src/game/types';
import {
  buildSessionResult,
  friendlyOnlineError,
  resolvePlayerWon,
  serverErrorMessage,
  terminalOnlineResult,
} from '../../src/ui/onlineResult';

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 30,
  wind: 'light',
  difficulty: 'veteran',
  seed: 4242,
  wormsPerTeam: 3,
  ...overrides,
});

test('maps known server rejections to human messages', () => {
  expect(friendlyOnlineError('not your turn')).toBe('Wait for your turn.');
  expect(friendlyOnlineError('match is full')).toBe('Room is full.');
  expect(friendlyOnlineError('stale action tick')).toBe('Syncing with the server…');
  expect(friendlyOnlineError('engine version mismatch: match uses different rules')).toBe(
    'This match was made with a different game version. Update the game.',
  );
});

test('never leaks raw technical errors for unknown messages', () => {
  expect(friendlyOnlineError('match not ready')).toBe('The match is not ready yet.');
  expect(friendlyOnlineError('some future 500 text')).toBe('Connection hiccup — retrying…');
  expect(friendlyOnlineError(null)).toBe('Connection hiccup — retrying…');
});

test('maps the mock join rejection codes too', () => {
  expect(friendlyOnlineError('full')).toBe('Room is full.');
  expect(friendlyOnlineError('not_found')).toBe('Match not found. Check the code.');
});

test('extracts the server message from axios-style rejections', () => {
  const live = { response: { data: { message: 'match is full' } }, message: 'Request failed with status code 409' };
  expect(serverErrorMessage(live)).toBe('match is full');
  expect(serverErrorMessage(new Error('match is full'))).toBeNull();
  expect(serverErrorMessage(null)).toBeNull();
});

test('resolves the win from the viewer team, not team 0', () => {
  expect(resolvePlayerWon(1, 1)).toBe(true);
  expect(resolvePlayerWon(0, 1)).toBe(false);
  expect(resolvePlayerWon(null, 0)).toBe(false);
});

test('builds a viewer-relative result from the engine', () => {
  const engine = new GameEngine(config({ seed: 7 }));
  const result = buildSessionResult(engine, 7, 1);
  expect(result.playerTeam).toBe(1);
  expect(result.playerWon).toBe(false);
  expect(result.config.seed).toBe(7);
  expect(result.config.wormsPerTeam).toBe(3);
  expect(result.recordedAt).toBeTruthy();
});

test('applies surrender overrides for the forfeit path', () => {
  const engine = new GameEngine(config());
  const result = buildSessionResult(engine, 4242, 1, { endReason: 'surrender', winnerTeam: 0 });
  expect(result.endReason).toBe('surrender');
  expect(result.winnerTeam).toBe(0);
  expect(result.playerWon).toBe(false);
});

test('builds the opponent result from the settled server record', () => {
  const engine = new GameEngine(config());
  const result = terminalOnlineResult({ winnerTeam: 0, endReason: 'surrender' }, engine, 4242, 1);
  expect(result?.winnerTeam).toBe(0);
  expect(result?.endReason).toBe('surrender');
  expect(result?.playerTeam).toBe(1);
  expect(result?.playerWon).toBe(false);
});

test('returns null while the server match is undecided', () => {
  const engine = new GameEngine(config());
  expect(terminalOnlineResult({ winnerTeam: null, endReason: null }, engine, 4242, 0)).toBeNull();
});

test('scores the surrendered win with the victory bonus', () => {
  const engine = new GameEngine(config());
  // Fresh engine: 300 survivor HP, no kills, zero elapsed.
  const result = buildSessionResult(engine, 4242, 0, { endReason: 'surrender', winnerTeam: 0 });
  expect(result.score).toBe(300 + 150 + 420);
});

test('logs the result the player saw, including forfeit overrides', () => {
  const engine = new GameEngine(config());
  buildSessionResult(engine, 4242, 1, { endReason: 'surrender', winnerTeam: 0 });
  const logged = engine.debugLog.find((entry) => entry.category === 'match.result');
  expect(logged?.data).toMatchObject({
    winnerTeam: 0,
    playerTeam: 1,
    playerWon: false,
    endReason: 'surrender',
    overridden: true,
  });
});

test('logs a non-overridden result as seen', () => {
  const engine = new GameEngine(config());
  buildSessionResult(engine, 4242, 0);
  const logged = engine.debugLog.find((entry) => entry.category === 'match.result');
  expect(logged?.data).toMatchObject({ overridden: false, mode: 'deathmatch' });
});
