import { describe, expect, test } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/game/config';
import { configKey, type GameSettings } from '../../src/game/types';
import {
  SETTINGS_V1_KEY,
  SETTINGS_V2_KEY,
  flattenSettings,
  loadStoredSettings,
  migrateSettings,
  saveStoredSettings,
  splitSettings,
} from '../../src/state/settingsModel';

function fakeStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('migrateSettings', () => {
  test('v1 flat settings are split into match and preference groups', () => {
    const v1 = { turnSeconds: 60, wind: 'strong', sound: false, hudDensity: 'full', difficulty: 'elite' };
    const stored = migrateSettings(v1);

    expect(stored.version).toBe(2);
    expect(stored.match).toMatchObject({ turnSeconds: 60, wind: 'strong', difficulty: 'elite' });
    expect(stored.preferences).toEqual({ sound: false, hudDensity: 'full' });
    expect(stored.match).not.toHaveProperty('sound');
    expect(stored.preferences).not.toHaveProperty('wind');
  });

  test('legacy hotseat without humanCount still maps to two humans', () => {
    expect(migrateSettings({ hotseat: true }).match.humanCount).toBe(2);
  });

  test('a v2 payload round-trips unchanged', () => {
    // Compare against a sanitized flat value: the groups hold normalized fields.
    const original = splitSettings(sanitizeSettings({ ...DEFAULT_SETTINGS, turnSeconds: 30, sound: false }));
    const restored = migrateSettings(JSON.parse(JSON.stringify(original)));
    expect(restored).toEqual(original);
  });

  test('invalid values fall back per field', () => {
    const stored = migrateSettings({
      version: 2,
      match: { difficulty: 'godmode', turnSeconds: 45 },
      preferences: { hudDensity: 'ultra', sound: true },
    });
    expect(stored.match.difficulty).toBe(DEFAULT_SETTINGS.difficulty);
    expect(stored.match.turnSeconds).toBe(45);
    expect(stored.preferences.hudDensity).toBe('minimal');
    expect(stored.preferences.sound).toBe(true);
  });

  test.each([null, 'garbage', 42, [], true])('non-object %j yields defaults', (raw) => {
    const stored = migrateSettings(raw);
    expect(stored.match.turnSeconds).toBe(DEFAULT_SETTINGS.turnSeconds);
    expect(stored.preferences.sound).toBe(DEFAULT_SETTINGS.sound);
  });
});

describe('actionMode plumbing (#513)', () => {
  test('defaults off and only literal true enables it', () => {
    expect(sanitizeSettings({}).actionMode).toBe(false);
    expect(sanitizeSettings({ actionMode: true }).actionMode).toBe(true);
    expect(sanitizeSettings({ actionMode: 'yes' } as unknown as Partial<GameSettings>).actionMode).toBe(false);
  });

  test('round-trips through split/flatten as a match setting', () => {
    const stored = splitSettings(sanitizeSettings({ ...DEFAULT_SETTINGS, actionMode: true }));
    expect(stored.match.actionMode).toBe(true);
    expect(stored.preferences).not.toHaveProperty('actionMode');
    expect(flattenSettings(stored).actionMode).toBe(true);
    expect(migrateSettings(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  test('configKey separates action matches and keeps duel keys byte-identical', () => {
    const base = { turnSeconds: 45, wind: 'light' as const, difficulty: 'veteran' as const };
    expect(configKey(base)).toBe('45s-light-veteran-island-deathmatch-default');
    expect(configKey({ ...base, actionMode: false })).toBe(configKey(base));
    expect(configKey({ ...base, actionMode: true })).toBe(`${configKey(base)}-action`);
  });
});

describe('flattenSettings', () => {
  test('recombines groups into the flat shape', () => {
    const flat = flattenSettings(migrateSettings({ turnSeconds: 90, sound: false }));
    expect(flat.turnSeconds).toBe(90);
    expect(flat.sound).toBe(false);
    // hudDensity has no DEFAULT_SETTINGS entry; sanitizeSettings fills the HUD default.
    expect(flat.hudDensity).toBe('minimal');
  });
});

describe('loadStoredSettings and saveStoredSettings', () => {
  test('empty storage yields defaults', () => {
    expect(loadStoredSettings(fakeStore()).preferences.sound).toBe(DEFAULT_SETTINGS.sound);
  });

  test('reads v1 when v2 is absent and leaves v1 in place', () => {
    const store = fakeStore({ [SETTINGS_V1_KEY]: JSON.stringify({ wind: 'off', sound: false }) });
    const stored = loadStoredSettings(store);
    expect(stored.match.wind).toBe('off');
    expect(stored.preferences.sound).toBe(false);
    expect(store.data.has(SETTINGS_V1_KEY)).toBe(true);
  });

  test('v2 takes priority over v1', () => {
    const store = fakeStore({
      [SETTINGS_V1_KEY]: JSON.stringify({ wind: 'off' }),
      [SETTINGS_V2_KEY]: JSON.stringify(splitSettings({ ...DEFAULT_SETTINGS, wind: 'strong' })),
    });
    expect(loadStoredSettings(store).match.wind).toBe('strong');
  });

  test('corrupt JSON yields defaults', () => {
    const stored = loadStoredSettings(fakeStore({ [SETTINGS_V2_KEY]: '{bad' }));
    expect(stored.preferences.sound).toBe(DEFAULT_SETTINGS.sound);
  });

  test('an unreadable v2 record still recovers the intact v1 snapshot', () => {
    const store = fakeStore({
      [SETTINGS_V2_KEY]: '{bad',
      [SETTINGS_V1_KEY]: JSON.stringify({ wind: 'off', sound: false }),
    });
    const stored = loadStoredSettings(store);
    expect(stored.match.wind).toBe('off');
    expect(stored.preferences.sound).toBe(false);
  });

  test('a parseable non-record v2 also recovers v1', () => {
    const store = fakeStore({
      [SETTINGS_V2_KEY]: 'null',
      [SETTINGS_V1_KEY]: JSON.stringify({ wind: 'off' }),
    });
    expect(loadStoredSettings(store).match.wind).toBe('off');
  });

  test('save writes v2 and a failing store does not throw', () => {
    const store = fakeStore();
    saveStoredSettings(store, splitSettings(DEFAULT_SETTINGS));
    expect(JSON.parse(store.data.get(SETTINGS_V2_KEY)!).version).toBe(2);

    expect(() =>
      saveStoredSettings(
        {
          setItem: () => {
            throw new Error('quota');
          },
        },
        splitSettings(DEFAULT_SETTINGS),
      ),
    ).not.toThrow();
  });
});
