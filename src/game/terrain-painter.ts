import { WORLD_H, WORLD_W } from './config';
import { cosmeticRng, mulberry32, Terrain } from './terrain';
import { readCssColor } from './canvasPalette';
import { MAP_SCENE_TOKENS } from './palette';

/**
 * Canvas half of the terrain: paints the island once and punches craters into
 * the canvas whenever `Terrain.carve` changes the mask. Renderer-only.
 */
export class TerrainPainter {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly terrain: Terrain, private readonly options: { solid?: boolean } = {}) {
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
    // Separate stream for the layers added later: reusing `rng` would shift
    // every existing pebble and tuft for the same seed.
    const detailRng = mulberry32((this.terrain.seed ^ 0x5bd1e995) >>> 0);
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
    // Skipped on the solid backdrop: through a trench mouth or crater the
    // strokes would read as a thin undemolished membrane sealing the hole.
    // The soil fill underneath stays, shaded like a tunnel interior.
    if (!this.options.solid) {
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
    }

    for (const s of this.terrain.shelves) this.paintShelf(s, rng, palette);

    // Seeded grass tufts add a hand-painted edge without changing collision pixels.
    ctx.lineCap = 'round';
    for (let x = 8; x <= WORLD_W; x += 18) {
      const bladeX = x + (rng() - 0.5) * 8;
      const y = surface(bladeX) + 1;
      const height = 4 + rng() * 5;
      const tuftColor = rng() > 0.52 ? palette.grass[2] : palette.grass[1];
      const lean1 = 2 + rng() * 2;
      const lean2 = 1 + rng() * 3;
      // Solid backdrop draws no tufts (same membrane as the grass line), but
      // the rng draws above stay so the dirt texture keeps the front's stream.
      if (!this.options.solid) {
        ctx.strokeStyle = readCssColor(tuftColor);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(bladeX, y + 2);
        ctx.lineTo(bladeX - lean1, y - height);
        ctx.moveTo(bladeX, y + 2);
        ctx.lineTo(bladeX + lean2, y - height * 0.72);
        ctx.stroke();
      }
    }
    ctx.lineCap = 'butt';

    // Dirt texture: small pebbles, warm mineral flecks and layered strata.
    for (let i = 0; i < 900; i += 1) {
      const x = rng() * WORLD_W;
      const top = surface(x);
      const y = top + 14 + rng() * (WORLD_H - top - 14);
      // Solid backdrop: texture the tunnel interiors too, or they read as a
      // flat painted fill behind the front sprite's holes.
      if (!this.options.solid && !this.terrain.isSolid(x, y)) continue;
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

    this.paintBiomeDetail(detailRng, palette, surface);

    // Constructor-time carves (caverns, shafts) never pass through onCarve,
    // which attaches only after painting. Replay them here or tunnels paint
    // as solid dirt while collision treats them as open. The island meets the
    // water at the terrain sea level: clear the canvas below it so the sky's
    // water and the renderer's water layer show through. Opaque fill:
    // destination-out erases by source alpha, and the pebble fills are translucent.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    // Solid painting (cave backdrop): keep the full terrain texture inside
    // the tunnels instead of erasing them; carve() is a no-op for it too.
    if (!this.options.solid) {
      for (const cut of this.terrain.generationCuts) {
        ctx.beginPath();
        ctx.arc(cut.x, cut.y, cut.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillRect(0, this.terrain.waterY, WORLD_W, WORLD_H - this.terrain.waterY);
    ctx.globalCompositeOperation = 'source-over';

    if (!this.options.solid) this.paintCaveLining(detailRng, palette);
  }

  /** Biome-specific subsoil layers, clipped to the terrain body. */
  private paintBiomeDetail(
    rng: () => number,
    palette: (typeof MAP_SCENE_TOKENS)[keyof typeof MAP_SCENE_TOKENS],
    surface: (x: number) => number,
  ): void {
    const ctx = this.ctx;
    const soil = palette.soil.map((token) => readCssColor(token));
    const grass = palette.grass.map((token) => readCssColor(token));
    const waterY = this.terrain.waterY;
    const theme = this.terrain.theme;

    ctx.save();
    // Clip to the terrain body: a band placed from one column's surface must
    // not float in the sky where the ground is lower.
    ctx.beginPath();
    ctx.moveTo(0, surface(0));
    for (let x = 6; x <= WORLD_W; x += 6) ctx.lineTo(x, surface(x));
    ctx.lineTo(WORLD_W, WORLD_H);
    ctx.lineTo(0, WORLD_H);
    ctx.closePath();
    ctx.clip();

    if (theme === 'island') {
      // Root tendrils hanging from the grass line.
      ctx.strokeStyle = soil[2];
      for (let i = 0; i < 46; i += 1) {
        let bx = rng() * WORLD_W;
        let by = surface(bx) + 6;
        ctx.globalAlpha = 0.3 + rng() * 0.25;
        ctx.lineWidth = 1 + rng() * 1.6;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        for (let k = 0; k < 3; k += 1) {
          bx += (rng() - 0.5) * 24;
          by += 12 + rng() * 22;
          ctx.quadraticCurveTo(bx + (rng() - 0.5) * 12, by - 8, bx, by);
        }
        ctx.stroke();
      }
    } else if (theme === 'arctic') {
      // Ice lenses and frost seams in the permafrost.
      for (let i = 0; i < 110; i += 1) {
        const x = rng() * WORLD_W;
        const y = surface(x) + 20 + rng() * Math.max(0, waterY - surface(x) - 40);
        ctx.globalAlpha = 0.08 + rng() * 0.14;
        ctx.fillStyle = i % 3 === 0 ? grass[2] : soil[0];
        ctx.beginPath();
        ctx.ellipse(x, y, 12 + rng() * 44, 1 + rng() * 2.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = soil[0];
      for (let i = 0; i < 30; i += 1) {
        const x = rng() * WORLD_W;
        let y = surface(x) + 30 + rng() * 120;
        ctx.lineWidth = 0.8 + rng();
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let k = 0; k < 4; k += 1) {
          y += 8 + rng() * 18;
          ctx.lineTo(x + (rng() - 0.5) * 14, y);
        }
        ctx.stroke();
      }
    } else if (theme === 'mesa') {
      // Oxide bands and dry seams in the sandstone.
      for (let i = 0; i < 9; i += 1) {
        const y0 = surface(WORLD_W / 2) + 30 + i * 24 + rng() * 10;
        ctx.globalAlpha = 0.18 + rng() * 0.12;
        ctx.strokeStyle = i % 2 === 0 ? soil[0] : soil[2];
        ctx.lineWidth = 2 + rng() * 3;
        ctx.beginPath();
        for (let x = 0; x <= WORLD_W; x += 20) {
          const y = y0 + Math.sin(x * 0.006 + i) * 8 + Math.sin(x * 0.017 + i * 3) * 3;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.fillStyle = soil[1];
      for (let i = 0; i < 70; i += 1) {
        ctx.globalAlpha = 0.15 + rng() * 0.2;
        const x = rng() * WORLD_W;
        const y = surface(x) + 20 + rng() * 160;
        ctx.beginPath();
        ctx.arc(x, y, 1.5 + rng() * 4, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (theme === 'desert') {
      // Wavy sandstone layers with pale gypsum dust.
      for (let i = 0; i < 8; i += 1) {
        const y0 = surface(WORLD_W / 2) + 40 + i * 26 + rng() * 12;
        ctx.globalAlpha = 0.14 + rng() * 0.1;
        ctx.strokeStyle = i % 2 === 0 ? soil[1] : grass[2];
        ctx.lineWidth = 3 + rng() * 4;
        ctx.beginPath();
        for (let x = 0; x <= WORLD_W; x += 18) {
          const y = y0 + Math.sin(x * 0.005 + i * 1.7) * 10;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.fillStyle = soil[0];
      for (let i = 0; i < 120; i += 1) {
        ctx.globalAlpha = 0.12 + rng() * 0.16;
        const x = rng() * WORLD_W;
        ctx.fillRect(x, surface(x) + 16 + rng() * 140, 1 + rng() * 2.5, 1 + rng());
      }
    } else if (theme === 'canyon') {
      // Red sediment sheets and dark crevices.
      for (let i = 0; i < 10; i += 1) {
        const y0 = surface(WORLD_W / 2) + 26 + i * 22 + rng() * 8;
        ctx.globalAlpha = 0.18 + rng() * 0.14;
        ctx.strokeStyle = i % 3 === 0 ? soil[2] : soil[0];
        ctx.lineWidth = 2 + rng() * 4;
        ctx.beginPath();
        for (let x = 0; x <= WORLD_W; x += 16) {
          const y = y0 + Math.sin(x * 0.0045 + i * 2.1) * 9 + Math.sin(x * 0.02 + i) * 3;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.strokeStyle = soil[3];
      for (let i = 0; i < 26; i += 1) {
        let x = rng() * WORLD_W;
        let y = surface(x) + 30 + rng() * 80;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 1 + rng();
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let k = 0; k < 4; k += 1) {
          x += (rng() - 0.5) * 10;
          y += 10 + rng() * 20;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Shadow, light and glints along the carved tunnel rims. */
  private paintCaveLining(
    rng: () => number,
    palette: (typeof MAP_SCENE_TOKENS)[keyof typeof MAP_SCENE_TOKENS],
  ): void {
    const cuts = this.terrain.generationCuts;
    if (cuts.length === 0) return;
    const ctx = this.ctx;
    const deep = readCssColor(palette.subsoil[2]);
    const lit = readCssColor(palette.grass[2]);

    // No per-circle rim strokes: they break into dashes where cuts overlap.
    // The tunnel edge is the tonal step between lit front rock and the
    // shadowed backdrop behind it; only mineral glints remain on the rim.
    // Mineral glints on the wall: source-atop so nothing floats in the
    // open air of a tunnel.
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    for (const cut of cuts) {
      if (cut.radius < 14 || rng() > 0.18) continue;
      const angle = rng() * Math.PI * 2;
      const dist = cut.radius + (rng() - 0.5) * 5;
      ctx.globalAlpha = 0.12 + rng() * 0.2;
      ctx.fillStyle = rng() > 0.5 ? lit : deep;
      ctx.beginPath();
      ctx.arc(cut.x + Math.cos(angle) * dist, cut.y + Math.sin(angle) * dist, 1 + rng() * 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Paint one airborne island with the same grass edge and layered earth as the main terrain. */
  private paintShelf(
    s: Terrain['shelves'][number],
    rng: () => number,
    palette: (typeof MAP_SCENE_TOKENS)[keyof typeof MAP_SCENE_TOKENS],
  ): void {
    // Solid backdrop never paints shelves: they sit above the surface line,
    // and carve() is a no-op in solid mode, so a painted copy would survive
    // the blast that destroys the shelf as a ghost platform. Still consume
    // the blade loop's rng draws (3 per blade) so later texture matches.
    if (this.options.solid) {
      for (let dx = -s.rx + 9; dx < s.rx - 6; dx += 13) {
        rng(); rng(); rng();
      }
      return;
    }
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
    // Solid backdrop: runtime craters keep the painting, so the hole reveals
    // the same shadowed subsoil texture as a generated tunnel. The backdrop
    // is only painted below the surface line, so a blown-off hilltop still
    // opens to the sky instead of showing dirt.
    if (this.options.solid) return;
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
