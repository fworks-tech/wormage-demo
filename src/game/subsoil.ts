import { WORLD_W } from './config';
import { readCssColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';
import { mulberry32, type Terrain } from './terrain';

/**
 * Dark rock painted on the sky canvas under the surface. Carved holes then read
 * as depth instead of showing the sky, and a blast that opens the ground
 * reveals rock. Cosmetic only: it never touches collision.
 */
export function paintSubsoilBackdrop(ctx: CanvasRenderingContext2D, terrain: Terrain): void {
  const palette = MAP_SCENE_TOKENS[terrain.theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;
  const waterY = terrain.waterY;
  const surface = (x: number): number => terrain.surfaceY(x);
  const top = readCssColor(palette.subsoil[0]);
  const mid = readCssColor(palette.subsoil[1]);
  const deep = readCssColor(palette.subsoil[2]);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, surface(0));
  for (let x = 4; x <= WORLD_W; x += 4) ctx.lineTo(x, surface(x));
  // Stop at the water line: the sea stays visible below it.
  ctx.lineTo(WORLD_W, waterY);
  ctx.lineTo(0, waterY);
  ctx.closePath();
  const depth = ctx.createLinearGradient(0, 140, 0, waterY);
  depth.addColorStop(0, top);
  depth.addColorStop(0.5, mid);
  depth.addColorStop(1, deep);
  ctx.fillStyle = depth;
  ctx.fill();
  ctx.clip();

  const rng = mulberry32((terrain.seed ^ 0x2f6e2b1d) >>> 0);
  // Layered rock: wavy strata in the map's own hue.
  for (let band = 0; band < 10; band += 1) {
    const base = 180 + band * 90 + rng() * 40;
    ctx.strokeStyle = band % 2 === 0 ? mid : deep;
    ctx.globalAlpha = 0.35 + rng() * 0.2;
    ctx.lineWidth = 6 + rng() * 10;
    ctx.beginPath();
    for (let x = 0; x <= WORLD_W; x += 24) {
      const y = base + Math.sin(x * 0.004 + band) * 14 + Math.sin(x * 0.011 + band * 2) * 5;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Cracks and mineral flecks give the rock a broken, dug feel.
  ctx.strokeStyle = deep;
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 40; i += 1) {
    let x = rng() * WORLD_W;
    let y = 220 + rng() * Math.max(0, waterY - 260);
    ctx.lineWidth = 1 + rng() * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 3 + Math.floor(rng() * 4); k += 1) {
      x += (rng() - 0.5) * 40;
      y += rng() * 26;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.fillStyle = top;
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 160; i += 1) {
    const x = rng() * WORLD_W;
    const y = surface(x) + rng() * Math.max(0, waterY - surface(x));
    ctx.fillRect(x, y, 2 + rng() * 3, 1 + rng() * 2);
  }
  ctx.restore();
}
