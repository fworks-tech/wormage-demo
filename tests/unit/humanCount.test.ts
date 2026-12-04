import { expect, test } from 'vitest';
import { humanCountFor, sanitizeSettings } from '../../src/game/config';

test('sanitize keeps hotseat and humanCount aligned', () => {
  // humanCount wins when present, so a stale hotseat cannot reroute the match.
  expect(sanitizeSettings({ humanCount: 2, hotseat: false }).hotseat).toBe(true);
  expect(sanitizeSettings({ humanCount: 1, hotseat: true }).hotseat).toBe(false);
  // Out-of-range counts clamp first, so the flags still agree.
  expect(sanitizeSettings({ humanCount: 5 }).hotseat).toBe(true);
  expect(sanitizeSettings({ humanCount: 5 }).humanCount).toBe(2);
  // Legacy saves without humanCount keep the old hotseat mapping.
  expect(sanitizeSettings({ hotseat: true }).humanCount).toBe(2);
  expect(sanitizeSettings({ hotseat: false }).humanCount).toBe(1);
});

test('humanCountFor clamps to the match size', () => {
  expect(humanCountFor({ humanCount: 2, teamCount: 2 })).toBe(2);
  expect(humanCountFor({ humanCount: 2, teamCount: 1 })).toBe(1);
  expect(humanCountFor({ hotseat: true })).toBe(2);
  expect(humanCountFor({})).toBe(1);
});
