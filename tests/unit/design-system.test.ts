import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { GAMEPLAY_COLOR_TOKENS, MAP_SCENE_TOKENS, TEAM_COLOR_TOKENS, cssColorToNumber } from '../../src/game/palette';

const styles = readFileSync(new URL('../../src/styles.css', import.meta.url), 'utf8');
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
