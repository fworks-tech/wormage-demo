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

// Extract the declaration block of the exact CSS rule so tests guard the
// owning selector instead of passing on any coincidental global match.
const ruleBody = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bodies = [...stylesWithoutTokens.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map(
    (m) => m[1],
  );
  expect(bodies.length).toBeGreaterThan(0);
  return bodies.join('\n');
};

describe('design system source of truth', () => {
  test('keeps literal hex colors inside the canonical token block', () => {
    expect(stylesWithoutTokens.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  test('defines the prototype control, team and status tokens', () => {
    for (const token of [
      '--primary-fill',
      '--ghost-rest-border',
      '--danger-fill',
      '--danger-outline',
      '--fire-fill',
      '--glow-active',
      '--border-bone',
      '--success-fill',
      '--progress-fill',
      '--progress-track',
      '--slider-thumb',
      '--spinner-arm',
      '--option-hover',
      '--radius-2xl',
    ]) {
      expect(rootTokens).toContain(`${token}:`);
    }
  });

  test('maps every prototype section to shared tokens (no one-off styling)', () => {
    // Buttons: rest fills + amber halo on hover/focus.
    expect(ruleBody('.danger-btn.outline')).toContain('var(--danger-outline)');
    expect(ruleBody('.danger-btn.outline')).toContain('var(--signal-danger-soft)');
    expect(ruleBody('.primary-btn')).toContain('var(--primary-fill)');
    expect(ruleBody('.ghost-btn')).toContain('var(--ghost-rest-border)');
    expect(ruleBody('.danger-btn')).toContain('var(--danger-fill)');
    expect(ruleBody('.fire-btn')).toContain('var(--fire-fill)');
    expect(ruleBody('.fire-label')).toContain('flex');
    expect(ruleBody('.primary-btn:hover:not(:disabled)')).toContain('var(--spinner-arm)');
    // Team: solid panel, pill bar, banner active pip.
    expect(ruleBody('.team-panel')).toContain('var(--panel-solid)');
    expect(ruleBody('.team-bar')).toContain('10px');
    expect(ruleBody('.pip-active')).toContain('var(--team-accent)');
    expect(ruleBody('.pip-active')).toContain('clip-path');
    // Inputs/selects: bone rest, amber glow focus, themed options.
    expect(styles).toContain('var(--border-bone)');
    expect(styles).toContain('var(--option-hover)');
    expect(ruleBody('.range-field input::-webkit-slider-thumb')).toContain('var(--slider-thumb)');
    // Status: green pill, segmented spinner, pill progress, amber slider.
    expect(ruleBody('.banner-success')).toContain('var(--success-fill)');
    expect(ruleBody('.loader::before')).toContain('var(--spinner-arm)');
    expect(ruleBody('.timer-bar')).toContain('var(--progress-track)');
    expect(ruleBody('.timer-fill')).toContain('var(--progress-fill)');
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

  test('wires the leftover prototype status variants to live UI', () => {
    const dialog = readFileSync(new URL('../../src/ui/OnlineMatchDialog.tsx', import.meta.url), 'utf8');
    const readyLine = dialog.split('\n').find((line) => line.includes('online-ready-msg'));
    expect(readyLine).toContain('banner-success');
    const resultScreen = readFileSync(new URL('../../src/ui/ResultScreen.tsx', import.meta.url), 'utf8');
    expect(resultScreen).toContain('result-standings');
    expect(resultScreen).toContain('team-bar-fill');
    expect(ruleBody('.standings-row .team-bar')).toContain('10px');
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
