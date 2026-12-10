import { describe, expect, test } from 'vitest';
import { HUD_DENSITIES, sanitizeSettings } from '../../src/game/config';
import type { GameSnapshot, GameSettings } from '../../src/game/types';
import { aliveCounts, killCount } from '../../src/ui/hudTeams';

const snapshot = (kills: number[]): GameSnapshot =>
  ({
    teams: [
      {
        id: 0,
        worms: [
          { alive: true },
          { alive: false },
          { alive: true },
        ],
      },
      {
        id: 1,
        worms: [{ alive: true }, { alive: false }],
      },
      {
        id: 2,
        worms: [{ alive: false }],
      },
    ],
    kills,
  }) as unknown as GameSnapshot;

describe('hud density settings', () => {
  test('defaults to minimal and sanitizes invalid values', () => {
    expect(sanitizeSettings({}).hudDensity).toBe('minimal');
    expect(sanitizeSettings({ hudDensity: 'full' }).hudDensity).toBe('full');
    expect(sanitizeSettings({ hudDensity: 'compact' }).hudDensity).toBe('compact');
    expect(sanitizeSettings({ hudDensity: 'ultra' } as unknown as Partial<GameSettings>).hudDensity).toBe('minimal');
    expect(sanitizeSettings({ hudDensity: 42 } as unknown as Partial<GameSettings>).hudDensity).toBe('minimal');
  });

  test('density levels cycle in a fixed order', () => {
    expect(HUD_DENSITIES).toEqual(['full', 'compact', 'minimal']);
  });
});

describe('status badge derivation', () => {
  test('kill count reads the snapshot and ignores unknown teams', () => {
    const snap = snapshot([3, 1, 0]);
    expect(killCount(snap, 0)).toBe(3);
    expect(killCount(snap, 1)).toBe(1);
    expect(killCount(snap, 99)).toBe(0);
    expect(killCount(snap, undefined)).toBe(0);
  });

  test('alive counts split the player team from the total', () => {
    const snap = snapshot([0, 0, 0]);
    expect(aliveCounts(snap, 0)).toEqual({ mine: 2, total: 3 });
    expect(aliveCounts(snap, 1)).toEqual({ mine: 1, total: 3 });
    expect(aliveCounts(snap, undefined)).toEqual({ mine: 0, total: 3 });
  });
});
