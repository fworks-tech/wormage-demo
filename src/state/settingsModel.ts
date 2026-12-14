import { sanitizeSettings } from '../game/config';
import type { GameSettings } from '../game/types';

export const SETTINGS_V1_KEY = 'wormage.settings.v1';
export const SETTINGS_V2_KEY = 'wormage.settings.v2';
export const SETTINGS_SCHEMA_VERSION = 2;

/** Rules of one match. Chosen before each game. */
export type MatchSettings = Pick<
  GameSettings,
  | 'humanCount'
  | 'teamCount'
  | 'difficulty'
  | 'cpuProfile'
  | 'cpuProfiles'
  | 'map'
  | 'mode'
  | 'loadout'
  | 'actionMode'
  | 'turnSeconds'
  | 'wind'
  | 'wormsPerTeam'
  | 'teamNames'
  | 'teamColors'
>;

/** App-wide preferences. */
export type Preferences = Pick<GameSettings, 'sound' | 'hudDensity'>;

export interface StoredSettings {
  version: typeof SETTINGS_SCHEMA_VERSION;
  match: MatchSettings;
  preferences: Preferences;
}

const MATCH_KEYS = [
  'humanCount',
  'teamCount',
  'difficulty',
  'cpuProfile',
  'cpuProfiles',
  'map',
  'mode',
  'loadout',
  'actionMode',
  'turnSeconds',
  'wind',
  'wormsPerTeam',
  'teamNames',
  'teamColors',
] as const satisfies readonly (keyof GameSettings)[];

const PREFERENCE_KEYS = ['sound', 'hudDensity'] as const satisfies readonly (keyof GameSettings)[];

function pick<K extends keyof GameSettings>(source: GameSettings, keys: readonly K[]): Pick<GameSettings, K> {
  const out = {} as Pick<GameSettings, K>;
  for (const key of keys) out[key] = source[key];
  return out;
}

/** Splits a validated flat GameSettings into the two groups. */
export function splitSettings(flat: GameSettings): StoredSettings {
  return {
    version: SETTINGS_SCHEMA_VERSION,
    match: pick(flat, MATCH_KEYS) as MatchSettings,
    preferences: pick(flat, PREFERENCE_KEYS) as Preferences,
  };
}

/** Recombines the groups into the flat shape the engine and UI read. Invalid values fall back to defaults. */
export function flattenSettings(stored: StoredSettings): GameSettings {
  return sanitizeSettings({ ...stored.match, ...stored.preferences });
}

/**
 * Reads any saved format and returns a validated v2 object.
 * - v2: validates each group.
 * - v1 or unversioned: treats the object as the old flat format and splits it.
 * - Anything else: defaults.
 */
export function migrateSettings(raw: unknown): StoredSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return splitSettings(sanitizeSettings(null));
  }
  const record = raw as Record<string, unknown>;
  if (record.version === SETTINGS_SCHEMA_VERSION) {
    const merged = {
      ...((record.match as object | undefined) ?? {}),
      ...((record.preferences as object | undefined) ?? {}),
    } as Partial<GameSettings>;
    return splitSettings(sanitizeSettings(merged));
  }
  return splitSettings(sanitizeSettings(record as Partial<GameSettings>));
}

/** Loads v2 when present and readable, otherwise migrates v1. v1 is a one-way rollback snapshot: a rolled-back build may edit it, but re-upgrade cannot tell those edits from the pre-upgrade snapshot, so v1 edits are not reconciled and v2 wins. */
export function loadStoredSettings(store: Pick<Storage, 'getItem'>): StoredSettings {
  // A corrupt v2 record must not block the intact v1 snapshot.
  for (const key of [SETTINGS_V2_KEY, SETTINGS_V1_KEY]) {
    try {
      const raw = store.getItem(key);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      // A parseable non-record (null, [], 42) is as unusable as bad JSON.
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
      return migrateSettings(parsed);
    } catch {
      // unreadable record or unavailable storage: try the next saved format
    }
  }
  return migrateSettings(null);
}

/** Always writes v2. Storage failures do not interrupt play. */
export function saveStoredSettings(store: Pick<Storage, 'setItem'>, stored: StoredSettings): void {
  try {
    store.setItem(SETTINGS_V2_KEY, JSON.stringify(stored));
  } catch {
    // private mode or quota exceeded
  }
}
