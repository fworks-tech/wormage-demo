import { describe, expect, it } from 'vitest';
import { menuCamera } from '../../src/ui/menuCamera';
import { Terrain } from '../../src/game/terrain';
import type { MapId } from '../../src/game/types';

const THEMES: MapId[] = ['island', 'mesa', 'canyon', 'desert', 'arctic'];
const WIDTH = 1280;
const HEIGHT = 520;

describe('menu camera', () => {
  it('keeps the light inside the viewport on every map', () => {
    for (const theme of THEMES) {
      for (let seed = 1; seed <= 10; seed += 1) {
        const ground = new Terrain(seed, theme);
        const { camX, camY, scale, light } = menuCamera(ground, WIDTH, HEIGHT);
        const viewW = WIDTH / scale;
        const viewH = HEIGHT / scale;
        expect(light.x, `${theme} ${seed} x`).toBeGreaterThanOrEqual(camX);
        expect(light.x, `${theme} ${seed} x`).toBeLessThanOrEqual(camX + viewW);
        expect(light.y, `${theme} ${seed} y`).toBeGreaterThanOrEqual(camY);
        expect(light.y, `${theme} ${seed} y`).toBeLessThanOrEqual(camY + viewH);
      }
    }
  });
});
