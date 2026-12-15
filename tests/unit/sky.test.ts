import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isNight, lightCenter, sunCenter } from '../../src/game/sky';
import { WATER_BY_MAP, WORLD_W } from '../../src/game/config';
import { Terrain } from '../../src/game/terrain';
import type { MapId } from '../../src/game/types';

const THEMES = Object.keys(WATER_BY_MAP) as MapId[];

describe('night selection', () => {
  it('is deterministic per seed and only some worlds are night', () => {
    expect(isNight(42)).toBe(isNight(42));
    const nights = Array.from({ length: 200 }, (_, i) => isNight(i + 1)).filter(Boolean).length;
    // 1 in 4 worlds: generous bounds around 50 keep it seed-agnostic.
    expect(nights).toBeGreaterThan(20);
    expect(nights).toBeLessThan(80);
  });
});

describe('sun placement', () => {
  it('is deterministic per seed and drifts between seeds', () => {
    expect(sunCenter(42, 668)).toEqual(sunCenter(42, 668));
    const xs = new Set([7, 42, 4242, 999999].map((seed) => sunCenter(seed, 668).x));
    expect(xs.size).toBeGreaterThan(1);
  });

  it('stays inside the sky on every map', () => {
    for (const theme of THEMES) {
      const waterY = WATER_BY_MAP[theme];
      for (let seed = 1; seed <= 20; seed += 1) {
        const { x, y } = sunCenter(seed, waterY);
        expect(x, `${theme} seed ${seed}`).toBeGreaterThanOrEqual(WORLD_W * 0.16);
        expect(x, `${theme} seed ${seed}`).toBeLessThanOrEqual(WORLD_W * 0.84);
        // The disc (radius 46) stays below the top edge and above the hills.
        expect(y - 46, `${theme} seed ${seed}`).toBeGreaterThan(0);
        expect(y + 46, `${theme} seed ${seed}`).toBeLessThan(waterY - 102);
      }
    }
  });

  // Terrain generation for every map x 20 seeds is slow (mob connectivity
  // repair included, #495); the 5s default flakes under the full suite.
  it('keeps the disc above the opaque foreground on every map', { timeout: 60_000 }, () => {
    let clamped = 0;
    for (const theme of THEMES) {
      for (let seed = 1; seed <= 20; seed += 1) {
        const terrain = new Terrain(seed, theme);
        const light = lightCenter(seed, terrain.waterY, (x) => terrain.surfaceY(x));
        const surface = terrain.surfaceY(light.x);
        // The seed still owns the horizontal position (and so the reflection).
        expect(light.x, `${theme} seed ${seed}`).toBe(sunCenter(seed, terrain.waterY).x);
        expect(light.y, `${theme} seed ${seed}`).toBeGreaterThanOrEqual(70);
        expect(light.y + 46, `${theme} seed ${seed}`).toBeLessThanOrEqual(surface - 24);
        if (light.y !== sunCenter(seed, terrain.waterY).y) clamped += 1;
      }
    }
    // The clamp must actually engage, or this test proves nothing.
    expect(clamped).toBeGreaterThan(0);
  });
});

describe('backdrop composition', () => {
  it('is painted through the shared painter only', () => {
    // The menu and the match must never assemble the backdrop themselves:
    // that is how their horizons drifted apart before. Everything goes
    // through paintBackdrop in sky.ts.
    const offenders = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => file !== join('game', 'sky.ts'))
      .filter((file) => /\bpaint(Sky|SubsoilBackdrop)\s*\(/.test(readFileSync(join('src', file), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
