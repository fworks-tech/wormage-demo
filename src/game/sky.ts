import { WORLD_H, WORLD_W } from './config';
import { readCssColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';
import { mulberry32, type Terrain } from './terrain';

/** Sun disc center for a world: seeded horizontally, a fixed height above the water line. */
export function sunCenter(seed: number, waterY: number): { x: number; y: number } {
  const drift = mulberry32((seed ^ 0x51f15e) >>> 0)();
  return { x: WORLD_W * (0.16 + drift * 0.68), y: waterY - 296 };
}

/**
 * Light center that stays above the opaque foreground: the terrain sprite is
 * painted over the sky, so a disc below the surface would light nothing.
 * Only the height moves; the seeded x (and its reflection) is preserved.
 */
export function lightCenter(seed: number, waterY: number, surfaceAt: (x: number) => number): { x: number; y: number } {
  const light = sunCenter(seed, waterY);
  return { ...light, y: Math.max(70, Math.min(light.y, surfaceAt(light.x) - 70)) };
}

/**
 * Thin bands for the static sky. The match animates its own clouds in the
 * renderer, so only the menu backdrop asks for them.
 */
function paintCloudBands(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = readCssColor('--cloud-band');
  for (let i = 0; i < 6; i += 1) {
    const x = 90 + i * 213;
    const y = 170 + (i % 3) * 43;
    ctx.beginPath();
    ctx.ellipse(x, y, 62 + (i % 2) * 28, 4 + (i % 3), -0.035, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x + 34, y + 8, 30, 2.5, -0.035, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Paints the arena sky, sun, distant hills and water into a
 * world-sized context. Shared by the match renderer and the menu backdrop, so
 * both show the same world for the same terrain. Scenery is anchored to the
 * map's sea level and the sun is placed from the world seed.
 */
export function paintSky(ctx: CanvasRenderingContext2D, terrain: Terrain): void {
  ctx.save();
  const theme = terrain.theme;
  const waterY = terrain.waterY;
  const palette = MAP_SCENE_TOKENS[theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;

  const sky = ctx.createLinearGradient(0, 0, 0, waterY);
  sky.addColorStop(0, readCssColor(palette.sky[0]));
  sky.addColorStop(0.38, readCssColor(palette.sky[1]));
  sky.addColorStop(0.7, readCssColor(palette.sky[2]));
  sky.addColorStop(1, readCssColor(palette.sky[3]));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  // The sun keeps its height above the water line on every map and drifts
  // horizontally per seed; its reflection follows it.
  const { x: sunX, y: sunY } = lightCenter(terrain.seed, waterY, (x) => terrain.surfaceY(x));

  const sunGlow = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 230);
  sunGlow.addColorStop(0, readCssColor('--sun-glow-core'));
  sunGlow.addColorStop(0.22, readCssColor('--sun-glow-mid'));
  sunGlow.addColorStop(1, readCssColor('--sun-glow-end'));
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  ctx.beginPath();
  ctx.arc(sunX, sunY, 46, 0, Math.PI * 2);
  ctx.fillStyle = readCssColor('--sun-fill');
  ctx.fill();
  ctx.beginPath();
  ctx.arc(sunX - 14, sunY - 15, 35, Math.PI * 1.05, Math.PI * 1.55);
  ctx.strokeStyle = readCssColor('--sun-outline');
  ctx.lineWidth = 2;
  ctx.stroke();

  // Distant hills establish depth behind the destructible island. Their bases
  // ride the sea level, so the horizon matches the map instead of island's.
  const hill = (color: string, base: number, amp: number, phase: number) => {
    ctx.beginPath();
    ctx.moveTo(0, WORLD_H);
    for (let x = 0; x <= WORLD_W; x += 12) {
      const y = base + Math.sin(x * 0.004 + phase) * amp + Math.sin(x * 0.011 + phase * 2) * amp * 0.35;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(WORLD_W, WORLD_H);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  hill(readCssColor('--hill-far'), waterY - 198, 26, 1.2);
  hill(readCssColor('--hill-mid'), waterY - 148, 20, 2.6);
  hill(readCssColor('--hill-near'), waterY - 102, 14, 0.4);

  // Water body and subtle sunset reflections.
  const water = ctx.createLinearGradient(0, waterY, 0, WORLD_H);
  water.addColorStop(0, readCssColor('--water-top'));
  water.addColorStop(0.4, readCssColor('--water-mid'));
  water.addColorStop(1, readCssColor('--water-deep'));
  ctx.fillStyle = water;
  ctx.fillRect(0, waterY, WORLD_W, WORLD_H - waterY);

  const reflection = ctx.createLinearGradient(sunX - 210, 0, sunX + 210, 0);
  reflection.addColorStop(0, 'transparent');
  reflection.addColorStop(0.5, readCssColor('--sun-reflection'));
  reflection.addColorStop(1, 'transparent');
  ctx.fillStyle = reflection;
  ctx.fillRect(0, waterY, WORLD_W, WORLD_H - waterY);

  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 26; i += 1) {
    const y = waterY + 6 + i * 2.2;
    ctx.strokeStyle = i % 3 === 0 ? readCssColor('--water-spark') : readCssColor('--water-glint');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= WORLD_W; x += 16) ctx.lineTo(x, y + Math.sin(x * 0.02 + i) * 1.6);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The world backdrop for one terrain: sky, sun, hills, water and the rock
 * under the surface. The menu and the match both paint through here, so the
 * two views cannot drift apart; only the clouds differ (the menu draws static
 * bands, the match animates screen-space ones).
 */
export function paintBackdrop(ctx: CanvasRenderingContext2D, terrain: Terrain, { clouds = false } = {}): void {
  paintSky(ctx, terrain);
  if (clouds) paintCloudBands(ctx);
  paintSubsoilBackdrop(ctx, terrain);
}

/**
 * Dark rock painted on the sky canvas under the surface. Carved holes then read
 * as depth instead of showing the sky, and a blast that opens the ground
 * reveals rock. Cosmetic only: it never touches collision.
 */
function paintSubsoilBackdrop(ctx: CanvasRenderingContext2D, terrain: Terrain): void {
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
