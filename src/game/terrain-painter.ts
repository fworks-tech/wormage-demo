import { WORLD_H, WORLD_W } from './config';
import { cosmeticRng, Terrain } from './terrain';
import { readCssColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';

/**
 * Canvas half of the terrain: paints the island once and punches craters into
 * the canvas whenever `Terrain.carve` changes the mask. Renderer-only.
 */
export class TerrainPainter {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly terrain: Terrain) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = WORLD_W;
    this.canvas.height = WORLD_H;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available in this browser');
    this.ctx = ctx;
    this.paint();
  }

  private paint(): void {
    const rng = cosmeticRng(this.terrain.seed);
    const ctx = this.ctx;
    const surface = (x: number): number => this.terrain.surfaceY(x);
    const palette = MAP_SCENE_TOKENS[this.terrain.theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;

    const dirt = ctx.createLinearGradient(0, 240, 0, WORLD_H);
    dirt.addColorStop(0, readCssColor(palette.soil[0]));
    dirt.addColorStop(0.28, readCssColor(palette.soil[1]));
    dirt.addColorStop(0.68, readCssColor(palette.soil[2]));
    dirt.addColorStop(1, readCssColor(palette.soil[3]));
    ctx.fillStyle = dirt;

    ctx.beginPath();
    ctx.moveTo(0, surface(0));
    for (let x = 0; x <= WORLD_W; x += 6) ctx.lineTo(x, surface(x));
    ctx.lineTo(WORLD_W, WORLD_H);
    ctx.lineTo(0, WORLD_H);
    ctx.closePath();
    ctx.fill();

    // Grass line, with a darker underside and a sunlit edge for stronger depth.
    ctx.lineJoin = 'round';
    ctx.strokeStyle = readCssColor(palette.grass[0]);
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.moveTo(0, surface(0) + 6);
    for (let x = 0; x <= WORLD_W; x += 6) ctx.lineTo(x, surface(x) + 6);
    ctx.stroke();
    ctx.strokeStyle = readCssColor(palette.grass[1]);
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.moveTo(0, surface(0) + 3);
    for (let x = 0; x <= WORLD_W; x += 6) ctx.lineTo(x, surface(x) + 3);
    ctx.stroke();
    ctx.strokeStyle = readCssColor(palette.grass[2]);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, surface(0));
    for (let x = 0; x <= WORLD_W; x += 6) ctx.lineTo(x, surface(x));
    ctx.stroke();

    for (const s of this.terrain.shelves) this.paintShelf(s, rng, palette);

    // Seeded grass tufts add a hand-painted edge without changing collision pixels.
    ctx.lineCap = 'round';
    for (let x = 8; x <= WORLD_W; x += 18) {
      const bladeX = x + (rng() - 0.5) * 8;
      const y = surface(bladeX) + 1;
      const height = 4 + rng() * 5;
      ctx.strokeStyle = readCssColor(rng() > 0.52 ? palette.grass[2] : palette.grass[1]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bladeX, y + 2);
      ctx.lineTo(bladeX - 2 - rng() * 2, y - height);
      ctx.moveTo(bladeX, y + 2);
      ctx.lineTo(bladeX + 1 + rng() * 3, y - height * 0.72);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';

    // Dirt texture: small pebbles, warm mineral flecks and layered strata.
    for (let i = 0; i < 900; i += 1) {
      const x = rng() * WORLD_W;
      const top = surface(x);
      const y = top + 14 + rng() * (WORLD_H - top - 14);
      if (!this.terrain.isSolid(x, y)) continue;
      const shade = rng();
      ctx.fillStyle = readCssColor(shade > 0.5 ? '--terrain-dust-light' : '--terrain-dust-shadow');
      ctx.beginPath();
      ctx.arc(x, y, 1 + rng() * 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 2;
    for (let band = 0; band < 6; band += 1) {
      const offset = 150 + band * 78;
      ctx.strokeStyle = readCssColor(band % 2 === 0 ? '--terrain-strata-shadow' : '--terrain-strata-light');
      ctx.beginPath();
      for (let x = 0; x <= WORLD_W; x += 24) {
        const y = surface(x) + offset + Math.sin(x * 0.012 + band) * 12;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Constructor-time carves (caverns, shafts) never pass through onCarve,
    // which attaches only after painting. Replay them here or tunnels paint
    // as solid dirt while collision treats them as open. The island meets the
    // water at the terrain sea level: clear the canvas below it so the sky's
    // water and the renderer's water layer show through. Opaque fill:
    // destination-out erases by source alpha, and the pebble fills are translucent.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    for (const cut of this.terrain.generationCuts) {
      ctx.beginPath();
      ctx.arc(cut.x, cut.y, cut.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillRect(0, this.terrain.waterY, WORLD_W, WORLD_H - this.terrain.waterY);
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Paint one airborne island with the same grass edge and layered earth as the main terrain. */
  private paintShelf(
    s: Terrain['shelves'][number],
    rng: () => number,
    palette: (typeof MAP_SCENE_TOKENS)[keyof typeof MAP_SCENE_TOKENS],
  ): void {
    const ctx = this.ctx;
    const soil = ctx.createLinearGradient(s.x, s.y - s.ry, s.x, s.y + s.ry);
    soil.addColorStop(0, readCssColor(palette.shelfSoil[0]));
    soil.addColorStop(0.52, readCssColor(palette.shelfSoil[1]));
    soil.addColorStop(1, readCssColor(palette.shelfSoil[2]));

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(s.x, s.y + 2, s.rx + 2, s.ry + 2, 0, 0, Math.PI * 2);
    ctx.fillStyle = readCssColor('--terrain-shelf-shadow');
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx, s.ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = soil;
    ctx.fill();
    ctx.strokeStyle = readCssColor('--soil-edge');
    ctx.lineWidth = 2;
    ctx.stroke();

    // Fine rock strata are clipped to the island silhouette.
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx - 1, s.ry - 1, 0, 0, Math.PI * 2);
    ctx.clip();
    for (let band = 0; band < 3; band += 1) {
      const y = s.y + 8 + band * Math.max(5, s.ry * 0.22);
      ctx.beginPath();
      ctx.moveTo(s.x - s.rx, y);
      ctx.bezierCurveTo(s.x - s.rx * 0.35, y + 3, s.x + s.rx * 0.35, y - 3, s.x + s.rx, y + 1);
      ctx.strokeStyle = readCssColor(band % 2 === 0 ? '--terrain-shelf-strata' : '--terrain-shelf-highlight');
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    // A curved grass cap follows the actual elliptical collision surface.
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx, s.ry, 0, Math.PI, Math.PI * 2);
    ctx.lineTo(s.x - s.rx, s.y);
    ctx.closePath();
    const grass = ctx.createLinearGradient(s.x, s.y - s.ry, s.x, s.y + 2);
    grass.addColorStop(0, readCssColor(palette.shelfGrass[0]));
    grass.addColorStop(0.72, readCssColor(palette.shelfGrass[1]));
    grass.addColorStop(1, readCssColor(palette.shelfGrass[2]));
    ctx.fillStyle = grass;
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx - 1, s.ry - 1, 0, Math.PI, Math.PI * 2);
    ctx.strokeStyle = readCssColor('--shelf-grass-edge');
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(s.x, s.y + 3, s.rx - 2, s.ry - 3, 0, Math.PI, Math.PI * 2);
    ctx.strokeStyle = readCssColor('--terrain-shelf-edge');
    ctx.lineWidth = 2;
    ctx.stroke();

    // Seeded blades make the airborne grass silhouette feel continuous with the island.
    ctx.lineCap = 'round';
    for (let dx = -s.rx + 9; dx < s.rx - 6; dx += 13) {
      const x = s.x + dx + (rng() - 0.5) * 3;
      const nx = (x - s.x) / s.rx;
      const y = s.y - s.ry * Math.sqrt(Math.max(0, 1 - nx * nx));
      const height = 3 + rng() * 4;
      ctx.strokeStyle = readCssColor(rng() > 0.5 ? palette.grass[2] : palette.grass[1]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y + 2);
      ctx.lineTo(x - 1.5, y - height);
      ctx.moveTo(x, y + 2);
      ctx.lineTo(x + 2, y - height * 0.65);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
    ctx.restore();
  }

  carve(x: number, y: number, radius: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    // Opaque: destination-out erases by source alpha, so an inherited translucent fill only tints.
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Scorched rim, clipped to remaining dirt.
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    ctx.strokeStyle = 'rgba(26, 16, 10, 0.55)';
    ctx.lineWidth = Math.max(4, radius * 0.14);
    ctx.beginPath();
    ctx.arc(x, y, radius - 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}
