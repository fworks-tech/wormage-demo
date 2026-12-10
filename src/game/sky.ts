import { WORLD_H, WORLD_W } from './config';
import { readCssColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';
import { mulberry32, type Terrain } from './terrain';

/** Sun/moon anchor for a world: seeded horizon and elevation, kept above the water line. */
export function sunCenter(seed: number, waterY: number): { x: number; y: number; elevation: number } {
  const drift = mulberry32((seed ^ 0x51f15e) >>> 0)();
  const elevation = mulberry32((seed ^ 0x656c6576) >>> 0)();
  return { x: WORLD_W * (0.16 + drift * 0.68), y: waterY - (190 + elevation * 170), elevation };
}

/** One in four worlds is painted at night; the same seed decides it in the menu and the match. */
export function isNight(seed: number): boolean {
  return mulberry32((seed ^ 0x6e696768) >>> 0)() < 0.25;
}

const NIGHT_SKY_TOKENS = ['--night-sky-top', '--night-sky-mid', '--night-sky-horizon', '--night-sky-sunset'] as const;
const DAY_WATER_TOKENS = ['--water-top', '--water-mid', '--water-deep'] as const;
const NIGHT_WATER_TOKENS = ['--night-water-top', '--night-water-mid', '--night-water-deep'] as const;

/**
 * Light center that stays above the opaque foreground: the terrain sprite is
 * painted over the sky, so a disc below the surface would light nothing.
 * Only the height moves; the seeded x (and its reflection) is preserved.
 */
export function lightCenter(
  seed: number,
  waterY: number,
  surfaceAt: (x: number) => number,
): { x: number; y: number; elevation: number } {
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

function paintSkyGradient(ctx: CanvasRenderingContext2D, skyTokens: readonly string[], waterY: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, waterY);
  sky.addColorStop(0, readCssColor(skyTokens[0]));
  sky.addColorStop(0.38, readCssColor(skyTokens[1]));
  sky.addColorStop(0.7, readCssColor(skyTokens[2]));
  sky.addColorStop(1, readCssColor(skyTokens[3]));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);
}

/** Stars avoid the moon and never sink into the sea. */
function paintStars(ctx: CanvasRenderingContext2D, seed: number, waterY: number, moonX: number, moonY: number): void {
  const rng = mulberry32((seed ^ 0x5f356495) >>> 0);
  ctx.fillStyle = readCssColor('--star');
  for (let i = 0; i < 90; i += 1) {
    const x = rng() * WORLD_W;
    const y = rng() * Math.max(0, waterY - 300);
    const dx = x - moonX;
    const dy = y - moonY;
    if (dx * dx + dy * dy < 140 * 140) continue;
    ctx.globalAlpha = 0.25 + rng() * 0.65;
    const size = 0.6 + rng() * 1.3;
    ctx.fillRect(x, y, size, size);
  }
  ctx.globalAlpha = 1;
}

/** Sun by day, moon by night; the halo widens as the light sinks toward the horizon. */
function paintLight(ctx: CanvasRenderingContext2D, light: { x: number; y: number; elevation: number }, night: boolean): void {
  if (night) {
    const halo = ctx.createRadialGradient(light.x, light.y, 6, light.x, light.y, 150);
    halo.addColorStop(0, readCssColor('--moon-glow-core'));
    halo.addColorStop(1, readCssColor('--moon-glow-end'));
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    ctx.beginPath();
    ctx.arc(light.x, light.y, 34, 0, Math.PI * 2);
    ctx.fillStyle = readCssColor('--moon-fill');
    ctx.fill();
    ctx.beginPath();
    ctx.arc(light.x - 9, light.y - 8, 26, Math.PI * 1.05, Math.PI * 1.55);
    ctx.strokeStyle = readCssColor('--moon-outline');
    ctx.lineWidth = 2;
    ctx.stroke();
    return;
  }
  const halo = ctx.createRadialGradient(light.x, light.y, 8, light.x, light.y, 150 + (1 - light.elevation) * 160);
  halo.addColorStop(0, readCssColor('--sun-glow-core'));
  halo.addColorStop(0.22, readCssColor('--sun-glow-mid'));
  halo.addColorStop(1, readCssColor('--sun-glow-end'));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  ctx.beginPath();
  ctx.arc(light.x, light.y, 46, 0, Math.PI * 2);
  ctx.fillStyle = readCssColor('--sun-fill');
  ctx.fill();
  ctx.beginPath();
  ctx.arc(light.x - 14, light.y - 15, 35, Math.PI * 1.05, Math.PI * 1.55);
  ctx.strokeStyle = readCssColor('--sun-outline');
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** Three hill ranges riding the sea level, each shaded away from the light. */
function paintHills(ctx: CanvasRenderingContext2D, waterY: number, lightX: number, night: boolean): void {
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
    // Directional shade: the slope away from the light falls darker.
    ctx.save();
    ctx.clip();
    const shade = ctx.createLinearGradient(lightX, 0, lightX < WORLD_W / 2 ? WORLD_W : 0, 0);
    shade.addColorStop(0, 'transparent');
    shade.addColorStop(1, readCssColor('--hill-shade'));
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    ctx.restore();
  };
  hill(readCssColor(night ? '--night-hill-far' : '--hill-far'), waterY - 198, 26, 1.2);
  hill(readCssColor(night ? '--night-hill-mid' : '--hill-mid'), waterY - 148, 20, 2.6);
  hill(readCssColor(night ? '--night-hill-near' : '--hill-near'), waterY - 102, 14, 0.4);
}

/** Sea body, a reflection under the light and the drifting glint lines. */
function paintWater(
  ctx: CanvasRenderingContext2D,
  waterY: number,
  lightX: number,
  elevation: number,
  night: boolean,
): void {
  const waterTokens = night ? NIGHT_WATER_TOKENS : DAY_WATER_TOKENS;
  const water = ctx.createLinearGradient(0, waterY, 0, WORLD_H);
  water.addColorStop(0, readCssColor(waterTokens[0]));
  water.addColorStop(0.4, readCssColor(waterTokens[1]));
  water.addColorStop(1, readCssColor(waterTokens[2]));
  ctx.fillStyle = water;
  ctx.fillRect(0, waterY, WORLD_W, WORLD_H - waterY);

  // A low light spreads a wider, brighter reflection.
  const half = 160 + (1 - elevation) * 260;
  ctx.globalAlpha = night ? 1 : 0.55 + (1 - elevation) * 0.45;
  const reflection = ctx.createLinearGradient(lightX - half, 0, lightX + half, 0);
  reflection.addColorStop(0, 'transparent');
  reflection.addColorStop(0.5, readCssColor(night ? '--moon-reflection' : '--sun-reflection'));
  reflection.addColorStop(1, 'transparent');
  ctx.fillStyle = reflection;
  ctx.fillRect(0, waterY, WORLD_W, WORLD_H - waterY);

  ctx.globalAlpha = night ? 0.35 : 0.5;
  for (let i = 0; i < 26; i += 1) {
    const y = waterY + 6 + i * 2.2;
    ctx.strokeStyle = i % 3 === 0 ? readCssColor('--water-spark') : readCssColor('--water-glint');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= WORLD_W; x += 16) ctx.lineTo(x, y + Math.sin(x * 0.02 + i) * 1.6);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/**
 * Paints the arena sky, light, distant hills and water into a world-sized
 * context. Shared by the match renderer and the menu backdrop, so both show
 * the same world - and the same day or night - for the same terrain.
 */
export function paintSky(ctx: CanvasRenderingContext2D, terrain: Terrain): void {
  ctx.save();
  const night = isNight(terrain.seed);
  const palette = MAP_SCENE_TOKENS[terrain.theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;
  const light = lightCenter(terrain.seed, terrain.waterY, (x) => terrain.surfaceY(x));

  paintSkyGradient(ctx, night ? NIGHT_SKY_TOKENS : palette.sky, terrain.waterY);
  if (night) paintStars(ctx, terrain.seed, terrain.waterY, light.x, light.y);
  paintLight(ctx, light, night);
  paintHills(ctx, terrain.waterY, light.x, night);
  paintWater(ctx, terrain.waterY, light.x, light.elevation, night);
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
