import { WORLD_H, WORLD_W, arenaScale } from '../game/config';
import { lightCenter } from '../game/sky';
import type { Terrain } from '../game/terrain';

/**
 * Camera fit for the menu backdrop: the same scale and clamp rules as
 * ArenaRenderer.resize. The light is clamped above the surface, which on tall
 * maps (canyon) sits far above the sea line, so framing the water alone can
 * crop the sun or moon out of view.
 */
export function menuCamera(ground: Terrain, width: number, height: number) {
  const scale = arenaScale(width, height);
  const viewW = width / scale;
  const viewH = height / scale;
  const light = lightCenter(ground.seed, ground.waterY, (x) => ground.surfaceY(x));
  const camX = Math.max(0, Math.min(WORLD_W - viewW, light.x - viewW / 2));
  const camY = Math.max(0, Math.min(WORLD_H - viewH, Math.min(ground.waterY - viewH * 0.62, light.y - viewH * 0.3)));
  return { scale, camX, camY, light };
}
