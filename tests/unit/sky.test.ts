import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sunCenter } from '../../src/game/sky';
import { WATER_BY_MAP, WORLD_W } from '../../src/game/config';
import type { MapId } from '../../src/game/types';

const THEMES = Object.keys(WATER_BY_MAP) as MapId[];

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
