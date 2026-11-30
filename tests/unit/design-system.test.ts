import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GAMEPLAY_COLOR_TOKENS, MAP_SCENE_TOKENS, TEAM_COLOR_TOKENS, cssColorToNumber } from '../../src/game/palette';
import { clearDesignTokenCaches, readCssColor, readPixiColor } from '../../src/game/canvasPalette';

// The cascade is split for reviewability; tokens still own every value.
const STYLE_PARTS = [
  'tokens.css',
  'base.css',
  'menu.css',
  'tables.css',
  'hud.css',
  'controls.css',
  'dialogs.css',
  'screens.css',
  'responsive.css',
  'preferences.css',
];
const styles = STYLE_PARTS.map((part) =>
  readFileSync(new URL(`../../src/styles/${part}`, import.meta.url), 'utf8'),
).join('\n');

const rootTokens = styles.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
const stylesWithoutTokens = styles.replace(/:root\s*\{[\s\S]*?\}/, '');

describe('design system source of truth', () => {
  test('keeps literal hex colors inside the canonical token block', () => {
    expect(stylesWithoutTokens.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  test('defines the shared teams, semantic states, and layout scales', () => {
    for (const token of [
      '--team-a',
      '--team-b',
      '--team-c',
      '--team-d',
      '--signal-damage',
      '--signal-danger',
      '--signal-success',
      '--space-',
      '--radius-',
      '--shadow-',
      '--z-',
      '--font-size-',
    ]) {
      expect(rootTokens).toContain(token);
    }
  });

  test('maps team, signal, and every existing terrain preset to canonical CSS colors', () => {
    const tokens = [
      ...TEAM_COLOR_TOKENS,
      ...Object.values(GAMEPLAY_COLOR_TOKENS),
      ...Object.values(MAP_SCENE_TOKENS).flatMap((scene) => Object.values(scene).flat()),
    ];

    for (const token of new Set(tokens)) {
      expect(rootTokens).toContain(`${token}:`);
    }

    expect(TEAM_COLOR_TOKENS).toEqual(['--team-a', '--team-b', '--team-c', '--team-d']);
    expect(Object.keys(MAP_SCENE_TOKENS)).toEqual(['island', 'mesa', 'canyon', 'desert', 'arctic']);
  });

  test('converts resolved CSS hex colors into Pixi color numbers', () => {
    expect(cssColorToNumber('#f05d8f')).toBe(0xf05d8f);
    expect(() => cssColorToNumber('rgb(240 93 143)')).toThrow('six-digit CSS hex color');
  });
});

describe('canvas palette boundary', () => {
  const values = new Map([['--amber', '#e8ad68']]);

  beforeEach(() => {
    clearDesignTokenCaches();
    values.set('--amber', '#e8ad68');
    vi.stubGlobal('document', { documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: (name: string) => values.get(name) ?? '',
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearDesignTokenCaches();
  });

  test('reads a token once, then serves the cached value', () => {
    expect(readPixiColor('--amber')).toBe(0xe8ad68);
    values.set('--amber', '#ffffff');
    expect(readCssColor('--amber')).toBe('#e8ad68');
  });

  test('throws on a missing token after the cache is cleared', () => {
    values.delete('--amber');
    expect(() => readCssColor('--amber')).toThrow('Missing design token "--amber"');
  });
});
