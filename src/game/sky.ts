import { WATER_Y, WORLD_H, WORLD_W } from './config';
import { readCssColor, readPixiColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';
import { mulberry32, type Terrain } from './terrain';

type SkylineRect = readonly [x: number, y: number, width: number, height: number];

/**
 * The sky canvas sits behind the terrain sprite, so the whole silhouette is
 * authored 120 px higher to clear the generated island surface. `sky.test.ts`
 * keeps that clearance honest across seeds.
 */
export const SKYLINE_OFFSET = -120;

/** Industrial blocks, tallest stacks at x 178 and x 1088. */
export const SKYLINE_BLOCKS: readonly SkylineRect[] = [
  [150, 587, 124, 86],
  [165, 565, 43, 108],
  [178, 526, 16, 147],
  [214, 548, 24, 125],
  [1006, 578, 142, 95],
  [1024, 548, 30, 125],
  [1088, 534, 17, 139],
  [1120, 560, 20, 113],
  [260, 610, 46, 63],
  [970, 605, 50, 68],
];

const SKYLINE_CAPS: readonly SkylineRect[] = [
  [201, 582, 57, 5],
  [1052, 574, 37, 5],
  [174, 523, 24, 5],
  [1084, 531, 25, 5],
];

const SKYLINE_LIGHTS: readonly SkylineRect[] = [
  [181, 553, 4, 5],
  [181, 568, 4, 5],
  [1032, 566, 5, 5],
  [1032, 582, 5, 5],
  [1094, 552, 5, 5],
];

/**
 * Thin bands for the static sky. The match animates its own clouds in the
 * renderer, so only the menu backdrop calls this.
 */
export function paintCloudBands(ctx: CanvasRenderingContext2D): void {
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
 * Paints the arena sky, sun, distant hills, skyline and water into a
 * world-sized context. Shared by the match renderer and the menu backdrop.
 */
export function paintSky(ctx: CanvasRenderingContext2D, theme = 'island', waterY = WATER_Y): void {
  ctx.save();
  const palette = MAP_SCENE_TOKENS[theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;

  const sky = ctx.createLinearGradient(0, 0, 0, waterY);
  sky.addColorStop(0, readCssColor(palette.sky[0]));
  sky.addColorStop(0.38, readCssColor(palette.sky[1]));
  sky.addColorStop(0.7, readCssColor(palette.sky[2]));
  sky.addColorStop(1, readCssColor(palette.sky[3]));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  const sunGlow = ctx.createRadialGradient(928, 372, 8, 928, 372, 230);
  sunGlow.addColorStop(0, readCssColor('--sun-glow-core'));
  sunGlow.addColorStop(0.22, readCssColor('--sun-glow-mid'));
  sunGlow.addColorStop(1, readCssColor('--sun-glow-end'));
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  ctx.beginPath();
  ctx.arc(928, 372, 46, 0, Math.PI * 2);
  ctx.fillStyle = readCssColor('--sun-fill');
  ctx.fill();
  ctx.beginPath();
  ctx.arc(914, 357, 35, Math.PI * 1.05, Math.PI * 1.55);
  ctx.strokeStyle = readCssColor('--sun-outline');
  ctx.lineWidth = 2;
  ctx.stroke();

  // Distant hills establish depth behind the destructible island.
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
  hill(readCssColor('--hill-far'), 470, 26, 1.2);
  hill(readCssColor('--hill-mid'), 520, 20, 2.6);
  hill(readCssColor('--hill-near'), 566, 14, 0.4);

  // A restrained Rustbelt skyline gives the arena a place-specific silhouette.
  ctx.save();
  ctx.translate(0, SKYLINE_OFFSET);
  ctx.fillStyle = readCssColor('--skyline');
  for (const [x, y, w, h] of [...SKYLINE_BLOCKS, ...SKYLINE_CAPS]) ctx.fillRect(x, y, w, h);
  // Lit windows keep the silhouette from reading as another terrain outline.
  ctx.fillStyle = readCssColor('--skyline-light');
  for (const [x, y, w, h] of SKYLINE_LIGHTS) ctx.fillRect(x, y, w, h);
  ctx.restore();

  // Water body and subtle sunset reflections.
  const water = ctx.createLinearGradient(0, waterY, 0, WORLD_H);
  water.addColorStop(0, readCssColor('--water-top'));
  water.addColorStop(0.4, readCssColor('--water-mid'));
  water.addColorStop(1, readCssColor('--water-deep'));
  ctx.fillStyle = water;
  ctx.fillRect(0, waterY, WORLD_W, WORLD_H - waterY);

  const reflection = ctx.createLinearGradient(690, 0, 1110, 0);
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

  // Interior light: every carved circle glows softly, so a tunnel reads as a
  // lit room instead of a flat dark hole. No RNG, so no seeded stream shifts.
  // One small glow canvas scaled per cut beats a gradient per cut.
  const mote = readPixiColor(palette.mote);
  const rgb = `${(mote >> 16) & 0xff}, ${(mote >> 8) & 0xff}, ${mote & 0xff}`;
  const light = document.createElement('canvas');
  light.width = 64;
  light.height = 64;
  const lightCtx = light.getContext('2d');
  if (lightCtx) {
    const glow = lightCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, `rgba(${rgb}, 0.16)`);
    glow.addColorStop(0.55, `rgba(${rgb}, 0.05)`);
    glow.addColorStop(1, `rgba(${rgb}, 0)`);
    lightCtx.fillStyle = glow;
    lightCtx.fillRect(0, 0, 64, 64);
    ctx.globalAlpha = 1;
    for (const cut of terrain.generationCuts) {
      if (cut.radius < 12) continue;
      const radius = cut.radius * 1.7;
      ctx.drawImage(light, cut.x - radius, cut.y - radius, radius * 2, radius * 2);
    }
  }
  ctx.restore();
}
