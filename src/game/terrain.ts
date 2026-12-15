import { CRUST_MIN, MOB, SHELF_GEN, WORLD_H, WORLD_W, caveFor, clampWaterY, waterYFor } from './config';
import { mobUnsurfacedFloors } from './ai';
import type { MapId } from './types';

export const CELL = 4;
export const COLS = Math.ceil(WORLD_W / CELL);
export const ROWS = Math.ceil(WORLD_H / CELL);

export function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothNoise(rng: () => number, points: number): (t: number) => number {
  const values = Array.from({ length: points + 1 }, () => rng());
  return (t: number) => {
    const clamped = Math.min(0.9999, Math.max(0, t)) * points;
    const i = Math.floor(clamped);
    const f = clamped - i;
    const eased = f * f * (3 - 2 * f);
    return values[i] * (1 - eased) + values[i + 1] * eased;
  };
}

export interface TerrainShelf {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

/** A wide walkable floor in the caverns, usable for spawns. */
export interface TerrainChamber {
  x: number;
  y: number;
  width: number;
}

/**
 * Seed-generated floating shelves (#502): 6-8 per map in two layers (lower
 * band, upper layer ~110-150 px above it — rope-reachable from below, not
 * jumpable). Slots per layer keep count/spacing deterministic; x keeps clear
 * of the trench-mouth bands (0.14-0.22 / 0.78-0.86) and the shelf bottom
 * keeps ≥75 px of air over the highest surface point in its span.
 * Separate RNG stream so noise/cosmetic draws never shift.
 */
function generateShelves(seed: number, surfaceAt: (x: number) => number): TerrainShelf[] {
  const rng = mulberry32((seed ^ 0x5e1f) >>> 0);
  const count = SHELF_GEN.minCount + Math.floor(rng() * (SHELF_GEN.maxCount - SHELF_GEN.minCount + 1));
  const layers = [Math.ceil(count / 2), Math.floor(count / 2)];
  // Whole span clear of the trench-mouth bands, not just the centre: a shelf
  // centred beside a mouth but extending over it shades the ramp entrance.
  const overlapsTrench = (x: number, rx: number) =>
    (x - rx < WORLD_W * 0.23 && x + rx > WORLD_W * 0.13) || (x - rx < WORLD_W * 0.87 && x + rx > WORLD_W * 0.77);
  // Highest surface point across the span, sampled every ~32px so a peak
  // between samples cannot break the air gap surfaceGroundY relies on.
  const minSurfaceInSpan = (x: number, rx: number) => {
    let min = Infinity;
    for (let sx = x - rx; sx <= x + rx; sx += 32) min = Math.min(min, surfaceAt(sx));
    return Math.min(min, surfaceAt(x + rx));
  };
  const fits = (layer: number, x: number, rx: number, ry: number, y: number) =>
    !overlapsTrench(x, rx) && y - ry >= SHELF_GEN.minTopY && y + ry <= minSurfaceInSpan(x, rx) - SHELF_GEN.surfaceGap;
  const shelves: TerrainShelf[] = [];
  for (let layer = 0; layer < 2; layer += 1) {
    const n = layers[layer];
    const [yLo, yHi] = layer === 0 ? SHELF_GEN.lowerY : SHELF_GEN.upperY;
    const spanLo = SHELF_GEN.xMargin;
    const spanHi = WORLD_W - SHELF_GEN.xMargin;
    for (let i = 0; i < n; i += 1) {
      const slotLo = spanLo + ((spanHi - spanLo) * i) / n;
      const slotHi = spanLo + ((spanHi - spanLo) * (i + 1)) / n;
      let placed = false;
      for (let attempt = 0; attempt < 30 && !placed; attempt += 1) {
        const x = slotLo + rng() * (slotHi - slotLo);
        const rx = 78 + rng() * 52;
        const ry = 16 + rng() * 6;
        const y = yLo + rng() * (yHi - yLo);
        if (!fits(layer, x, rx, ry, y)) continue;
        shelves.push({ x, y, rx, ry });
        placed = true;
      }
      if (!placed) {
        // Structural fallback: smallest shelf at the layer's low edge,
        // shrunk and shifted to slot positions until it fits — count never
        // depends on retry luck.
        const y = yLo + 16;
        for (const x of [slotLo + 60, slotHi - 60, (slotLo + slotHi) / 2]) {
          for (let rx = 78; rx >= 40 && !placed; rx -= 19) {
            if (!fits(layer, x, rx, 16, y)) continue;
            shelves.push({ x, y, rx, ry: 16 });
            placed = true;
          }
          if (placed) break;
        }
      }
    }
  }
  return shelves;
}

/** Noise octaves island generation consumes before any cosmetic pass. */
const NOISE_POINTS = [7, 16, 42] as const;

/**
 * RNG positioned where island generation stopped. The painter continues the
 * pre-split stream, so pebbles keep their exact positions for a given seed.
 */
export function cosmeticRng(seed: number): () => number {
  const rng = mulberry32(seed);
  for (const points of NOISE_POINTS) {
    for (let i = 0; i <= points; i += 1) rng();
  }
  return rng;
}

/**
 * Voxel line of sight: true when no rock cell lies between two points and the
 * segment is within maxRange. DDA walks every crossed cell so a corner graze
 * cannot slip between samples.
 */
export function hasLineOfSight(
  isSolid: (px: number, py: number) => boolean,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  maxRange = Infinity,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.hypot(dx, dy) > maxRange) return false;
  let cx = Math.floor(ax / CELL);
  let cy = Math.floor(ay / CELL);
  const endCx = Math.floor(bx / CELL);
  const endCy = Math.floor(by / CELL);
  if (cx === endCx && cy === endCy) return true;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDeltaX = stepX !== 0 ? CELL / Math.abs(dx) : Infinity;
  const tDeltaY = stepY !== 0 ? CELL / Math.abs(dy) : Infinity;
  const nextX = stepX > 0 ? (cx + 1) * CELL : cx * CELL;
  const nextY = stepY > 0 ? (cy + 1) * CELL : cy * CELL;
  let tMaxX = stepX !== 0 ? (nextX - ax) / dx : Infinity;
  let tMaxY = stepY !== 0 ? (nextY - ay) / dy : Infinity;
  for (let guard = 0; guard < COLS + ROWS; guard += 1) {
    if (tMaxX === tMaxY) {
      // Exact corner: inspect both adjacent cells so reversing the ray
      // cannot change whether the corner obstruction is seen.
      if (isSolid((cx + stepX) * CELL + CELL / 2, cy * CELL + CELL / 2)) return false;
      if (isSolid(cx * CELL + CELL / 2, (cy + stepY) * CELL + CELL / 2)) return false;
      cx += stepX;
      cy += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
    if (cx === endCx && cy === endCy) return true;
    if (isSolid(cx * CELL + CELL / 2, cy * CELL + CELL / 2)) return false;
  }
  return true;
}

/**
 * Destructible terrain as a coarse occupancy mask. Generation, collision and
 * craters live here; `TerrainPainter` draws the matching canvas.
 */
export class Terrain {
  /** Mask revision: bumped on every carve so sight caches can invalidate. */
  revision = 0;
  readonly mask = new Uint8Array(COLS * ROWS);
  readonly shelves: ReadonlyArray<Readonly<TerrainShelf>>;
  readonly seed: number;
  readonly theme: string;
  /** Sea level for this map; everything gameplay reads about water derives from it. */
  readonly waterY: number;
  /** Surface entry mouth x positions (sloped ramps, not pits); spawns keep clear of them. */
  readonly shafts: ReadonlyArray<number> = [];
  /** Tunnel level baselines (y) from the map's cave layout, before crust clamping. */
  readonly caveLevels: ReadonlyArray<number>;
  /** Wide walkable cavern floors, widest first. Empty on island. */
  readonly chambers: ReadonlyArray<TerrainChamber>;
  /**
   * Circles carved during generation (tunnels, shafts). The painter replays
   * them because onCarve attaches only after construction; runtime carves go
   * through onCarve instead and never land here.
   */
  readonly generationCuts: Array<{ x: number; y: number; radius: number }> = [];
  /** Walk-in trench steps and mob-connector landings (#495), a subset of
   * generationCuts, ordered mouth-first per ramp. */
  readonly entranceCuts: Array<{ x: number; y: number; radius: number }> = [];
  /** Fired after the mask changes. One listener: the renderer repaints its canvas. */
  onCarve: ((x: number, y: number, radius: number) => void) | null = null;
  private readonly surfaceAt: (x: number) => number;

  constructor(seed: number, theme: string = 'island') {
    this.seed = seed >>> 0;
    this.theme = theme;
    const waterY = clampWaterY(waterYFor(theme as MapId));
    this.waterY = waterY;
    const rng = mulberry32(this.seed);
    const [big, medium, small] = NOISE_POINTS.map((points) => smoothNoise(rng, points));

    // Theme tweaks the surface amplitude and base height.
    const themeBoost: Record<string, number> = { mesa: 0.4, canyon: 1.3, desert: 0.7, arctic: 0.5, island: 1, highlands: 1.8 };
    const boost = themeBoost[theme] ?? 1;
    const baseHeight = theme === 'mesa' ? 480 : theme === 'canyon' ? 420 : theme === 'highlands' ? 400 : 452;

    const rawSurfaceAt = (x: number): number => {
      const t = x / WORLD_W;
      const rise = Math.sin(t * Math.PI) * 42;
      const canyonNotch = theme === 'canyon' ? Math.sin(t * Math.PI * 3) * 60 : 0;
      const raw =
        baseHeight +
        big(t) * 110 * boost +
        medium(t) * 46 * boost +
        small(t) * 14 -
        rise +
        Math.abs(x - WORLD_W / 2) * 0.03 +
        canyonNotch;
      // Clamping here (not only in the mask) keeps the drawn surface on the
      // collision surface: at the map edges the raw height passes the water
      // line, and the painter used to draw the island below the sand the worm
      // stands on.
      return Math.max(140, Math.min(waterY - 26, raw));
    };

    this.surfaceAt = (x: number): number => {
      // Five taps, 4 px apart: removes the kinks between noise octaves so the
      // painted edge and the 4 px mask read as one silhouette. Applied to every
      // map; the golden mask test pins the result and ENGINE_VERSION guards old
      // replays.
      let sum = 0;
      for (let dx = -8; dx <= 8; dx += 4) sum += rawSurfaceAt(x + dx);
      return sum / 5;
    };

    const layout = caveFor(theme);
    this.caveLevels = layout.levels.map((offset) => waterY - offset).filter((level) => level > 300);
    this.shelves = generateShelves(this.seed, this.surfaceAt);

    // Nothing below the water line is solid: the painter erases that area, so
    // a solid seabed let worms stand on ground that was never drawn (and never
    // drown) after a blast opened a path to it.
    const waterRow = Math.floor(waterY / CELL);
    for (let cx = 0; cx < COLS; cx += 1) {
      const x = cx * CELL + CELL / 2;
      // Round, not floor: the painted edge is the exact surface, and a cell is
      // 4 px, so rounding keeps collision within 2 px of it (floor allowed 4).
      const startRow = Math.round(this.surfaceAt(x) / CELL);
      for (let cy = startRow; cy < waterRow; cy += 1) this.mask[cy * COLS + cx] = 1;
    }

    for (const s of this.shelves) {
      for (let cy = 0; cy < waterRow; cy += 1) {
        const y = cy * CELL + CELL / 2;
        for (let cx = 0; cx < COLS; cx += 1) {
          const x = cx * CELL + CELL / 2;
          const dx = (x - s.x) / s.rx;
          const dy = (y - s.y) / s.ry;
          if (dx * dx + dy * dy <= 1) this.mask[cy * COLS + cx] = 1;
        }
      }
    }

    // Playable subsoil: tunnels above the water line, reached by shafts from
    // the surface. Island keeps classic generation so old seeds never shift.
    if (theme !== 'island') {
      (this as { shafts: ReadonlyArray<number> }).shafts = this.carveCaverns(waterY);
    }
    this.chambers = theme === 'island' ? [] : this.findChambers(waterY);
  }

  /**
   * Wide walkable cavern floors: a mob-height air run over solid ground,
   * grouped across neighbouring columns and kept when wide enough for a team or
   * a mob. Widest first. Sealed pockets were repaired before this runs.
   */
  private findChambers(waterY: number): TerrainChamber[] {
    const minHeight = Math.ceil((MOB.radius * 2 + 8) / CELL);
    const waterRow = Math.floor(waterY / CELL);
    const spans: Array<{ cx: number; floor: number }> = [];
    for (let cx = 0; cx < COLS; cx += 1) {
      const surfaceRow = Math.floor(this.surfaceAt(cx * CELL + CELL / 2) / CELL);
      let start: number | null = null;
      for (let cy = 0; cy < waterRow; cy += 1) {
        const air = this.mask[cy * COLS + cx] === 0;
        if (air && start === null) start = cy;
        if (!air && start !== null) {
          // Below the surface (not the sky or a trench) and tall enough.
          if (start > surfaceRow && cy - start >= minHeight) spans.push({ cx, floor: cy });
          start = null;
        }
      }
      // A run touching the water row has no floor: skip it.
    }
    const chambers: TerrainChamber[] = [];
    const flush = (group: Array<{ cx: number; floor: number }>) => {
      const width = group.length * CELL;
      if (width < 40) return;
      const mid = group[Math.floor(group.length / 2)];
      chambers.push({ x: mid.cx * CELL + CELL / 2, y: mid.floor * CELL, width });
    };
    // A two-level map can have two qualifying runs per column, so keep one open
    // group per floor instead of comparing only against the last span.
    let open: Array<Array<{ cx: number; floor: number }>> = [];
    for (let index = 0; index < spans.length;) {
      const cx = spans[index].cx;
      const next: typeof open = [];
      while (index < spans.length && spans[index].cx === cx) {
        const span = spans[index];
        index += 1;
        // The nearest open floor wins: two groups can sit within the tolerance.
        let match: (typeof open)[number] | undefined;
        let bestDiff = 3;
        for (const group of open) {
          if (next.includes(group)) continue;
          // An empty column ends the run: do not join across a trench gap.
          if (group[group.length - 1].cx !== span.cx - 1) continue;
          // Anchor to the group's first span: a long slope must not drift
          // the recorded floor away from its extremes.
          const diff = Math.abs(group[0].floor - span.floor);
          if (diff < bestDiff) {
            bestDiff = diff;
            match = group;
          }
        }
        if (match) {
          match.push(span);
          next.push(match);
        } else {
          next.push([span]);
        }
      }
      for (const group of open) if (!next.includes(group)) flush(group);
      open = next;
    }
    for (const group of open) flush(group);
    return chambers.sort((a, b) => b.width - a.width);
  }

  /** Lowest center that keeps CRUST_MIN of ground over the whole circle. */
  private belowSurface(x: number, y: number, radius: number): number {
    let center = y;
    for (let dx = -radius; dx <= radius; dx += 4) {
      const halfHeight = Math.sqrt(Math.max(0, radius * radius - dx * dx));
      center = Math.max(center, this.surfaceAt(x + dx) + halfHeight + CRUST_MIN);
    }
    return center;
  }

  /**
   * Organic subsoil in the Worms spirit: tall tunnel levels with winding
   * walls, wider interior halls, and sloped walk-in ramps instead of vertical
   * shafts — nobody should take fall damage just for entering a hole.
   * Returns the ramp mouth x positions so spawns keep clear of the openings.
   */
  private carveCaverns(waterY: number): number[] {
    const rng = mulberry32((this.seed ^ 0x9e3779b9) >>> 0);
    const layout = caveFor(this.theme);
    const [rMin, rMax] = layout.radius;
    const levels = this.caveLevels;
    const phase1 = rng() * Math.PI * 2;
    const phase2 = rng() * Math.PI * 2;
    const cut = (x: number, y: number, radius: number) => {
      this.carve(x, y, radius);
      this.generationCuts.push({ x, y, radius });
    };
    const shafts: number[] = [];
    // Walk-in trench: an open cut from the surface down to the deepest tunnel
    // floor. Its mouth funnels in gradually, and it meets the tunnel floor in
    // small steps instead of dropping through the roof into the cave.
    const deepest = levels.length > 0 ? Math.max(...levels) + rMax + 8 : waterY - 90;
    const mouths: Array<{ x: number; dir: 1 | -1 }> = [];
    for (let i = 0; i < 2; i += 1) {
      // One entry per side, near that side's spawn band, ramps heading inward
      // toward the centre (and the other team): entering a cave should start
      // the underground approach to the fight with a long diagonal descent,
      // not walk away from it. From these mouths the diagonal reaches the
      // deepest level well short of centre, so the ramps never cross.
      const lo = i === 0 ? 0.14 : 0.78;
      const hi = i === 0 ? 0.22 : 0.86;
      const mouthX = Math.round((WORLD_W * (lo + (hi - lo) * rng())) / 4) * 4;
      mouths.push({ x: mouthX, dir: i === 0 ? 1 : -1 });
    }
    // Same swell language as the horizontal tunnels (radiusAt below), scaled
    // a step narrower: the trench is a corridor descent, not a hall, but it
    // should breathe and roughen like the passages it joins.
    const rampSwell = smoothNoise(rng, 12);
    const rampRadiusAt = (x: number): number => {
      const lo = rMin - 6;
      const hi = rMax - 6;
      return lo + (hi - lo) * (0.3 + 0.7 * rampSwell(x / WORLD_W));
    };
    interface RampStep { x: number; center: number; radius: number; bottom: number; phase: number }
    interface RampInfo { clearBottom: number; localBottom: number; phase: number }
    const ramps: RampStep[][] = [];
    for (const { x: mouthX, dir } of mouths) {
      const steps: RampStep[] = [];
      let x = mouthX;
      let y = this.surfaceAt(mouthX) + 2;
      let guard = 0;
      while (y < deepest && guard++ < 400) {
        // A wandering path and a swelling radius: the fixed step made the ramp
        // a straight tube with perfect walls next to the wobbly tunnels.
        const radius = rampRadiusAt(x);
        steps.push({ x, center: y - (radius - 6), radius, bottom: y + 6, phase: -1 });
        x += dir * (5.5 + (Math.sin(guard * 0.17 + phase2) + 1) * 1.6);
        y += 3.3 + (Math.sin(guard * 0.13 + phase1) + 1) * 0.9;
        if (x < 40 || x > WORLD_W - 40) break;
      }
      // The last few steps raise the tunnel floor to meet the ramp floor,
      // about (2 * radius + 8) / 8 = <=8px per column — never a fall.
      const from = Math.max(0, steps.length - 8);
      for (let j = from; j < steps.length; j += 1) steps[j].phase = (j - from + 1) / (steps.length - from);
      ramps.push(steps);
      shafts.push(mouthX);
    }
    const rampAt = (x: number): RampInfo | null => {
      let clearBottom = -Infinity;
      let nearest: RampStep | null = null;
      // Adjacent ramp circles widen the floor sideways. Clear the deepest of
      // them within carve range, but merge to the local step's floor.
      for (const steps of ramps) for (const step of steps) {
        if (Math.abs(step.x - x) > 30) continue;
        clearBottom = Math.max(clearBottom, step.bottom);
        if (!nearest || Math.abs(step.x - x) < Math.abs(nearest.x - x)) nearest = step;
      }
      return nearest === null ? null : { clearBottom, localBottom: nearest.bottom, phase: nearest.phase };
    };
    /**
     * Tunnel center that respects the ramp floor and merges into it in steps.
     * Where a level crosses the trench, the tunnel is pulled onto the ramp
     * floor outright, so every level the descent passes opens into it with a
     * continuous walkable floor instead of a rock seam between passages.
     */
    const tunnelCenter = (x: number, natural: number, radius: number, mergeMul = 4): number => {
      const ramp = rampAt(x);
      if (!ramp) return natural;
      const from = Math.max(natural, ramp.clearBottom + radius + 8);
      const merged = ramp.localBottom - radius;
      if (Math.abs(natural - merged) <= radius * mergeMul) return merged;
      return ramp.phase < 0 ? from : from + (merged - from) * ramp.phase;
    };

    // Broad depth sway per x so the band wanders across the map instead of
    // sitting on flat lines; both levels share it, so their separation holds.
    const bandNoise = smoothNoise(rng, 5);
    const depthAt = (x: number): number => (bandNoise(x / WORLD_W) - 0.5) * layout.depthSway;
    // A cut must keep a full body of air above the water, crust included: a
    // rock wall is honest where the map is too shallow, a flooded tunnel is not.
    const place = (x: number, natural: number, radius: number, mergeMul = 4): number | null => {
      const center = this.belowSurface(x, tunnelCenter(x, natural, radius, mergeMul), radius);
      return center > waterY - radius - 60 ? null : center;
    };

    // Smooth swell instead of a fresh random radius every 7 px: the old jumps
    // read as circular scallops along the tunnel edge.
    const swell = smoothNoise(rng, 12);
    const radiusAt = (x: number): number => rMin + (rMax - rMin) * (0.3 + 0.7 * swell(x / WORLD_W));
    // Ragged dug edge: small circles hugging the wall break the perfect arc.
    // Recorded as cuts so the painter replays them; skipped where they would
    // eat into the crust or the water margin.
    const roughen = (x: number, center: number, radius: number, sides: readonly (-1 | 1)[] = [-1, 1]): void => {
      for (const side of sides) {
        if (rng() > 0.35) continue;
        const ox = (rng() - 0.5) * radius * 1.2;
        const oy = side * Math.sqrt(Math.max(0, radius * radius - ox * ox));
        const rr = 5 + rng() * 6;
        const cx = x + ox;
        const cy = center + oy;
        if (cy - rr < this.surfaceAt(cx) + CRUST_MIN) continue;
        if (cy + rr > waterY - 60) continue;
        cut(cx, cy, rr);
      }
    };

    for (const level of levels) {
      // The deepest level of a multi-level cave merges onto the ramp over a
      // wider window (#495): with the shallow snap window it passes under
      // the ramp behind a slab seam and mobs stall at the junction (desert
      // 4242). Wider still, or applied to every level, breaks other merges
      // (mesa777's working single-level merge, canyon424242's mouth walk),
      // so the wide window is deepest-level-only.
      const mergeMul = levels.length > 1 && level === Math.max(...levels) ? 8 : 4;
      // Tall winding tunnels: swelling radius plus harmonic sway, so worms hop
      // inside and 36px-tall mobs walk without clipping the roof.
      for (let x = 40; x <= WORLD_W - 40; x += 7) {
        const radius = radiusAt(x);
        const y = level + depthAt(x) + Math.sin(x * 0.004 + phase1) * 28 + Math.sin(x * 0.011 + phase2) * 10;
        // Keep the tunnel roof below the ramp floor, then raise its floor to
        // meet the ramp over the last few steps of the descent.
        const center = place(x, y, radius, mergeMul);
        if (center === null) continue;
        cut(x, center, radius);
        roughen(x, center, radius);
      }
      // Interior halls: overlapping chambers along the level, Worms-style saloons.
      const halls = 1 + Math.floor(rng() * 2);
      for (let h = 0; h < halls; h += 1) {
        const hx = 300 + rng() * (WORLD_W - 600);
        const hy = level + depthAt(hx) + (rng() - 0.5) * 30;
        for (let k = -2; k <= 2; k += 1) {
          const radius = radiusAt(hx + k * 30);
          const cy = hy + Math.sin(k * 1.2) * 8;
          const cx = hx + k * 30;
          const center = place(cx, cy, radius, mergeMul);
          if (center !== null) cut(cx, center, radius);
        }
      }
    }

    for (const steps of ramps) {
      for (const step of steps) {
        cut(step.x, step.center, step.radius);
        // Same ragged wall bites as the tunnels, ceiling only: bites in the
        // ramp floor would break the walk-down steps the phase merge keeps
        // at <=8px per column.
        roughen(step.x, step.center, step.radius, [-1]);
        this.entranceCuts.push({ x: step.x, y: step.center, radius: step.radius });
      }
    }
    this.sealPockets(waterY, shafts);
    this.connectMobFloors(waterY);
    return shafts;
  }

  /** Air cells reachable from the trench mouths at cell resolution. */
  private floodFromShafts(shafts: ReadonlyArray<number>): Uint8Array {
    const reached = new Uint8Array(COLS * ROWS);
    const queue = new Int32Array(COLS * ROWS);
    let head = 0;
    let tail = 0;
    const push = (i: number) => {
      if (i < 0 || i >= reached.length || reached[i] || this.mask[i] !== 0) return;
      reached[i] = 1;
      queue[tail++] = i;
    };
    for (const shaftX of shafts) {
      const cx = Math.min(COLS - 1, Math.max(0, (shaftX / CELL) | 0));
      // Start in the air above the mouth, not in the ground cell itself.
      const cy = Math.max(0, Math.floor(this.surfaceAt(shaftX) / CELL) - 1);
      push(cy * COLS + cx);
    }
    while (head < tail) {
      const i = queue[head++];
      const cx = i % COLS;
      if (cx > 0) push(i - 1);
      if (cx < COLS - 1) push(i + 1);
      if (i >= COLS) push(i - COLS);
      if (i + COLS < reached.length) push(i + COLS);
    }
    return reached;
  }

  /**
   * A pocket can seal when the crust clamp overrides a ramp merge. Connect
   * every unreached cave pocket to the reachable air with a short burrow that
   * stays under the crust: bounded, deterministic, and replayed by the painter
   * through generationCuts.
   */
  private sealPockets(waterY: number, shafts: ReadonlyArray<number>): void {
    const reached = this.floodFromShafts(shafts);
    const scanned = new Uint8Array(COLS * ROWS);
    const components: number[][] = [];
    // Surface rows once: the per-cell check below would otherwise call
    // surfaceAt for every air cell (the sky is most of them).
    const surfaceRow = new Int32Array(COLS);
    for (let cx = 0; cx < COLS; cx += 1) surfaceRow[cx] = Math.floor(this.surfaceAt(cx * CELL + CELL / 2) / CELL);
    const waterRow = Math.floor(waterY / CELL);
    for (let i = 0; i < this.mask.length; i += 1) {
      if (this.mask[i] !== 0 || reached[i] || scanned[i]) continue;
      // Collect one unreached air component.
      const component: number[] = [];
      const queue = [i];
      scanned[i] = 1;
      while (queue.length > 0) {
        const j = queue.pop()!;
        const cx = j % COLS;
        const cy = (j / COLS) | 0;
        if (cy <= surfaceRow[cx] + 1 || cy >= waterRow) continue;
        component.push(j);
        for (const n of [cx > 0 ? j - 1 : -1, cx < COLS - 1 ? j + 1 : -1, j - COLS, j + COLS]) {
          if (n < 0 || n >= this.mask.length || scanned[n] || reached[n] || this.mask[n] !== 0) continue;
          scanned[n] = 1;
          queue.push(n);
        }
      }
      if (component.length >= 8) components.push(component);
    }
    // Two rounds: a pocket that fails to find a legal burrow at first may be
    // reachable after another pocket opens a nearby path. Bounded and deterministic.
    let repairs = 0;
    for (let round = 0; round < 2 && repairs < 16; round += 1) {
      for (const component of components) {
        if (reached[component[0]]) continue;
        if (!this.carveBurrow(component, reached, waterY)) continue;
        // The burrow reached connected air, so the pocket is connected now.
        for (const i of component) reached[i] = 1;
        repairs += 1;
        if (repairs >= 16) break;
      }
    }
  }

  /**
   * Connector from a sealed pocket to reachable air, kept under the crust.
   * The BFS only picks the endpoints; the carve itself is a diagonal ramp in
   * the same language as the trenches (tunnel-family radius, overlapping
   * circles, ceiling bites), never a vertical burrow: a worm cannot climb a
   * chimney, but it can walk a diagonal.
   */
  private carveBurrow(component: number[], reached: Uint8Array, waterY: number): boolean {
    const radius = 22;
    const parent = new Int32Array(COLS * ROWS).fill(-1);
    const depth = new Int16Array(COLS * ROWS);
    const seen = new Uint8Array(COLS * ROWS);
    const queue: number[] = [];
    for (const i of component) {
      seen[i] = 1;
      queue.push(i);
    }
    let target = -1;
    for (let head = 0; head < queue.length && target < 0; head += 1) {
      const i = queue[head];
      const cx = i % COLS;
      const x = cx * CELL + CELL / 2;
      const y = ((i / COLS) | 0) * CELL + CELL / 2;
      if (depth[i] > 0) {
        const fits = y <= waterY - radius - 60 && this.belowSurface(x, y, radius) <= y;
        if (!fits) continue;
        if (reached[i]) { target = i; break; }
        if (depth[i] >= 120) continue;
      }
      for (const n of [cx > 0 ? i - 1 : -1, cx < COLS - 1 ? i + 1 : -1, i - COLS, i + COLS]) {
        if (n < 0 || n >= this.mask.length || seen[n]) continue;
        seen[n] = 1;
        parent[n] = i;
        depth[n] = depth[i] + 1;
        queue.push(n);
      }
    }
    if (target < 0) return false;
    const path: number[] = [];
    for (let i = target; i >= 0; i = parent[i]) path.push(i);
    const centre = (i: number) => ({ x: (i % COLS) * CELL + CELL / 2, y: (((i / COLS) | 0) * CELL) + CELL / 2 });
    const from = centre(target);
    const to = centre(path[path.length - 1]);
    // Diagonal ramp: if the straight line is steeper than 45°, insert a
    // waypoint offset toward world centre so each leg runs at most 45°.
    const waypoints = [from, to];
    const dy = Math.abs(to.y - from.y);
    const dx = Math.abs(to.x - from.x);
    if (dy > dx && dy > 0) {
      const towardCentre = from.x < WORLD_W / 2 ? 1 : -1;
      waypoints.splice(1, 0, {
        x: Math.min(WORLD_W - 40, Math.max(40, (from.x + to.x) / 2 + towardCentre * dy * 1.5)),
        y: (from.y + to.y) / 2,
      });
    }
    const samples = this.carveConnectorRamp(waypoints, waterY, radius, target);
    if (!samples) return false;
    // Mark only cells the carved connector actually connects to reached
    // air (samples start at the BFS target); BFS path cells can lie far
    // from the carved polyline when a waypoint detours it.
    for (const s of samples) {
      const cx = Math.max(0, Math.min(COLS - 1, Math.floor(s.x / CELL)));
      const cy = Math.max(0, Math.min(ROWS - 1, Math.floor(s.y / CELL)));
      reached[cy * COLS + cx] = 1;
    }
    return true;
  }

  /**
   * Carve overlapping circles along a connector polyline, ceiling bites only.
   * Returns the carved samples, or null (carving nothing) if any sample
   * would break the crust: the BFS checks its endpoints, but a straight
   * chord can pass under a rising surface between them.
   */
  private carveConnectorRamp(
    waypoints: Array<{ x: number; y: number }>,
    waterY: number,
    radius: number,
    seedKey: number,
    crustBreachAtEnd = false,
  ): Array<{ x: number; y: number }> | null {
    const samples: Array<{ x: number; y: number }> = [];
    for (let s = 0; s + 1 < waypoints.length; s += 1) {
      const a = waypoints[s];
      const b = waypoints[s + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const count = Math.max(1, Math.ceil(len / 7));
      for (let k = 0; k <= count; k += 1) {
        const t = k / count;
        samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    // Validate before carving anything. Burrow connectors stay under the
    // crust; mob connectors (#495) are surface-reaching ramps — like the
    // trench mouths themselves — so only the water margin guards them.
    for (const { x, y } of samples) {
      if (y > waterY - radius - 60) return null;
      if (!crustBreachAtEnd && this.belowSurface(x, y, radius) > y) return null;
    }
    // Seed mixes the target cell so each connector gets its own bite pattern.
    const biteRng = mulberry32((this.seed ^ 0xb0e5 ^ seedKey) >>> 0);
    let carveStep = 0;
    for (const { x, y } of samples) {
      this.carve(x, y, radius);
      this.generationCuts.push({ x, y, radius });
      // Mob-connector cuts are entrances, like trench steps: their
      // landings breach the crust by design (and a cut near the crust
      // line can dip over it at some dx even when its centre does not).
      if (crustBreachAtEnd) this.entranceCuts.push({ x, y, radius });
      // Ceiling bites like the tunnels: ragged top, walkable floor.
      carveStep += 1;
      if (carveStep % 4 === 0 && biteRng() < 0.65) {
        const rr = 5 + biteRng() * 6;
        const bx = x + (biteRng() - 0.5) * radius;
        const by = y - radius + rr * 0.4;
        if (this.belowSurface(bx, by, rr) <= by) {
          this.carve(bx, by, rr);
          this.generationCuts.push({ x: bx, y: by, radius: rr });
          if (crustBreachAtEnd) this.entranceCuts.push({ x: bx, y: by, radius: rr });
        }
      }
    }
    return samples;
  }

  /**
   * Mob-floor connectivity repair (#495): sealPockets connects cave AIR,
   * but a mob needs traversable floors — stacked tunnel bands can meet
   * the trench behind slab seams no validated jump arc clears, stranding
   * every mob spawned there (desert777's whole subsoil). Floors within
   * SURFACE_BAND of the surface line are surface; deeper floors must
   * reach one through the exact mob floor graph, or generation carves a
   * diagonal connector ramp to the nearest reached floor. Bounded and
   * deterministic like sealPockets: at most 6 rounds / 32 connectors,
   * components under 8 floors are slivers nobody stands on for long.
   */
  private connectMobFloors(waterY: number): void {
    const SURFACE_BAND = 48;
    const MIN_COMPONENT = 8;
    const RADIUS = 22;
    const floorsInColumn = (cx: number): number[] => {
      const floors: number[] = [];
      let prevAir = false;
      for (let cy = 0; cy * CELL < waterY; cy += 1) {
        const solid = this.mask[cy * COLS + cx] === 1;
        if (solid && prevAir) floors.push(cy * CELL);
        prevAir = !solid;
      }
      return floors;
    };
    // A connector endpoint must itself pass the ramp's crust rule, or
    // carveConnectorRamp refuses the whole carve at the last sample.
    const endpointsFit = (node: { cx: number; floor: number }): boolean => {
      const x = node.cx * CELL + CELL / 2;
      const y = node.floor - RADIUS;
      return y <= waterY - RADIUS - 60 && this.belowSurface(x, y, RADIUS) <= y;
    };
    let repairs = 0;
    for (let round = 0; round < 6 && repairs < 32; round += 1) {
      const seeds: Array<{ cx: number; floor: number }> = [];
      const required: Array<{ cx: number; floor: number }> = [];
      for (let cx = 0; cx < COLS; cx += 1) {
        const line = this.surfaceAt(cx * CELL + CELL / 2);
        for (const floor of floorsInColumn(cx)) {
          if (floor > waterY - 30) continue;
          // Seeds are the two surface theatres mobs are ordered across —
          // the centre crossing and the far-east spawn edge — not every
          // crust floor: a band that surfaces only onto a trench-mouth
          // tip segment still strands its mobs (#495 canyon777), so the
          // repair must connect it to a theatre, not to any crust.
          const nearTheatre =
            Math.abs(cx * CELL + CELL / 2 - WORLD_W / 2) <= MOB.attackRange ||
            Math.abs(cx * CELL + CELL / 2 - (WORLD_W - 240)) <= MOB.attackRange;
          if (Math.abs(floor - line) <= SURFACE_BAND && nearTheatre) seeds.push({ cx, floor });
          else if (floor > line + SURFACE_BAND) required.push({ cx, floor });
        }
      }
      const { reached, components } = mobUnsurfacedFloors(this, seeds, required);
      const stranded = components
        .filter((c) => c.length >= MIN_COMPONENT)
        .sort((a, b) => b.length - a.length);
      if (stranded.length === 0) break;
      const targets = reached.filter((v) => v.floor - RADIUS <= waterY - RADIUS - 60);
      let repairedRound = false;
      for (const component of stranded) {
        if (repairs >= 32) break;
        const sources = component.filter(endpointsFit);
        if (sources.length === 0 || targets.length === 0) continue;
        // Nearest served floor per source (the connector landing), once.
        const nearestOf = (u: { cx: number; floor: number }) => {
          const ux = u.cx * CELL + CELL / 2;
          let best: { d2: number; v: { cx: number; floor: number } } | null = null;
          for (const v of targets) {
            const dx = ux - (v.cx * CELL + CELL / 2);
            const dy = u.floor - v.floor;
            const d2 = dx * dx + dy * dy;
            if (best === null || d2 < best.d2) best = { d2, v };
          }
          return best!;
        };
        // Spread sources across the component (#495): band edges are
        // directed (drops fall one way, jumps mount specific faces), so
        // one connector merges only the directed island that can reach
        // its source — the nearest-pair source alone stranded the rest
        // of desert777's subsoil behind the next seam. One connector per
        // 256px bin, nearest landing first.
        const BIN_COLS = 64;
        const byBin = new Map<number, { u: { cx: number; floor: number }; d2: number; v: { cx: number; floor: number } }>();
        for (const u of sources) {
          const near = nearestOf(u);
          const bin = Math.floor(u.cx / BIN_COLS);
          const held = byBin.get(bin);
          if (!held || near.d2 < held.d2) byBin.set(bin, { u, d2: near.d2, v: near.v });
        }
        const binSources = [...byBin.values()].sort((a, b) => a.d2 - b.d2);
        for (const { u } of binSources) {
          if (repairs >= 32) break;
          const nearTargets = targets
            .map((v) => {
              const dx = u.cx * CELL + CELL / 2 - (v.cx * CELL + CELL / 2);
              const dy = u.floor - v.floor;
              return { v, d2: dx * dx + dy * dy };
            })
            .sort((a, b) => a.d2 - b.d2)
            .slice(0, 3);
          for (const { v } of nearTargets) {
            if (repairs >= 32) break;
            const from = { x: u.cx * CELL + CELL / 2, y: u.floor - RADIUS };
            const to = { x: v.cx * CELL + CELL / 2, y: v.floor - RADIUS };
          // Mirror Z-path: one <=45-degree diagonal out of the stranded
          // floor, then a short horizontal run at the SERVED floor's depth
          // (extending that floor sideways, never cutting a stranded band
          // along its length). One clean tube, so the carved floors form
          // one walkable ramp in the floor graph.
          const dy = Math.abs(to.y - from.y);
          const side = to.x >= from.x ? 1 : -1;
          const diagEnd = {
            x: Math.min(WORLD_W - 40, Math.max(40, from.x + side * dy)),
            y: to.y,
          };
          // Clamping the bend at the world edge can shorten the run below
          // the rise, steepening the diagonal past 45° into an unclimbable
          // tube that still burns a repair slot. Try the next target.
          if (dy > 0 && Math.abs(diagEnd.x - from.x) < dy) continue;
          const waypoints =
            dy > 0 && Math.abs(diagEnd.x - to.x) > 1 && Math.abs(diagEnd.x - from.x) > 1
              ? [from, diagEnd, to]
              : [from, to];
            if (this.carveConnectorRamp(waypoints, waterY, RADIUS, u.cx * 4096 + u.floor / 4, true) !== null) {
              repairs += 1;
              repairedRound = true;
              break;
            }
          }
        }
      }
      if (!repairedRound) break;
    }
  }

  surfaceY(x: number): number {
    return this.surfaceAt(x);
  }

  /**
   * First solid at/below the generation surface line, skipping floating
   * shelves above it (#502): spawn and tunnel probes must land on the real
   * ground, never on a shelf top. Generation keeps ≥75 px of air between a
   * shelf bottom and the surface, so starting 40 px above the line is
   * safely underneath every shelf.
   */
  surfaceGroundY(x: number): number | null {
    return this.groundY(x, Math.max(0, this.surfaceY(x) - 40), this.waterY);
  }

  /**
   * Cell distance from the trench mouths through connected cave air
   * (-1 = not reached). The renderer fades the cave glow with it so light
   * enters at a mouth, follows the ramp and fills the tunnel it feeds,
   * instead of every generation cut glowing equally. Island has no shafts
   * and returns all -1.
   *
   * Generation-cut air cells are also seeds (distance 0): the mouth flood
   * alone breaks where a ramp cell sits above the local surface line or a
   * tunnel segment joins the ramp diagonally, leaving deep cave air at -1
   * where sight classification would wrongly stay on the surface rule.
   * Runtime blast carves are not generation cuts, so open craters stay -1.
   */
  entranceDistances(): Int32Array {
    const dist = new Int32Array(COLS * ROWS).fill(-1);
    if (this.shafts.length === 0) return dist;
    const queue = new Int32Array(COLS * ROWS);
    let head = 0;
    let tail = 0;
    for (const shaftX of this.shafts) {
      const cx = Math.max(0, Math.min(COLS - 1, (shaftX / CELL) | 0));
      const surfaceRow = Math.max(0, Math.floor(this.surfaceAt(cx * CELL + CELL / 2) / CELL));
      // First air below the surface line is the mouth itself.
      for (let cy = surfaceRow; cy < ROWS; cy += 1) {
        const i = cy * COLS + cx;
        if (this.mask[i] !== 0) continue;
        if (dist[i] === -1) {
          dist[i] = 0;
          queue[tail++] = i;
        }
        break;
      }
    }
    for (const cut of this.generationCuts) {
      const cx0 = Math.max(0, Math.floor((cut.x - cut.radius) / CELL));
      const cx1 = Math.min(COLS - 1, Math.floor((cut.x + cut.radius) / CELL));
      const cy0 = Math.max(0, Math.floor((cut.y - cut.radius) / CELL));
      const cy1 = Math.min(ROWS - 1, Math.floor((cut.y + cut.radius) / CELL));
      for (let cy = cy0; cy <= cy1; cy += 1) {
        for (let cx = cx0; cx <= cx1; cx += 1) {
          const i = cy * COLS + cx;
          if (dist[i] !== -1 || this.mask[i] !== 0) continue;
          const dx = cx * CELL + CELL / 2 - cut.x;
          const dy = cy * CELL + CELL / 2 - cut.y;
          if (dx * dx + dy * dy > cut.radius * cut.radius) continue;
          dist[i] = 0;
          queue[tail++] = i;
        }
      }
    }
    while (head < tail) {
      const i = queue[head++];
      const cx = i % COLS;
      const cy = (i / COLS) | 0;
      const next = dist[i] + 1;
      for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const j = ny * COLS + nx;
        if (dist[j] !== -1 || this.mask[j] !== 0) continue;
        // Stay in the subsoil: the mouth opens to the sky and flooding it
        // would light the whole map from above. A cell straddling the
        // surface line is allowed so the ramp mouth itself stays connected.
        if (ny * CELL + CELL <= this.surfaceAt(nx * CELL + CELL / 2)) continue;
        if (ny * CELL >= this.waterY) continue;
        dist[j] = next;
        queue[tail++] = j;
      }
    }
    return dist;
  }

  isSolid(px: number, py: number): boolean {
    if (px < 0 || py < 0 || px >= WORLD_W || py >= WORLD_H) return false;
    const cx = (px / CELL) | 0;
    const cy = (py / CELL) | 0;
    if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return false;
    return this.mask[cy * COLS + cx] === 1;
  }

  /** Voxel line of sight through this terrain, capped at maxRange. */
  lineOfSight(ax: number, ay: number, bx: number, by: number, maxRange = Infinity): boolean {
    return hasLineOfSight((px, py) => this.isSolid(px, py), ax, ay, bx, by, maxRange);
  }

  /** First solid y at x, scanning down from fromY for maxDown px. */
  groundY(x: number, fromY: number, maxDown = 260): number | null {
    if (x < 0 || x >= WORLD_W) return null;
    const start = Math.max(0, Math.floor(fromY / CELL));
    const end = Math.min(ROWS - 1, Math.ceil((fromY + maxDown) / CELL));
    const cx = Math.min(COLS - 1, Math.max(0, (x / CELL) | 0));
    for (let cy = start; cy <= end; cy += 1) {
      if (this.mask[cy * COLS + cx] === 1) return cy * CELL;
    }
    return null;
  }

  randomGroundX(rng: () => number, minX: number, maxX: number): { x: number; y: number } {
    for (let i = 0; i < 60; i += 1) {
      const x = minX + rng() * (maxX - minX);
      const y = this.surfaceGroundY(x);
      if (y !== null && y < this.waterY - 40) return { x, y };
    }
    return { x: (minX + maxX) / 2, y: 480 };
  }

  carve(x: number, y: number, radius: number): void {
    this.revision += 1;
    const r2 = radius * radius;
    const minCx = Math.max(0, Math.floor((x - radius - CELL / 2) / CELL));
    const maxCx = Math.min(COLS - 1, Math.ceil((x + radius - CELL / 2) / CELL));
    for (let cy = 0; cy < ROWS; cy += 1) {
      const wy = cy * CELL + CELL / 2;
      const dy = wy - y;
      if (Math.abs(dy) > radius) continue;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const wx = cx * CELL + CELL / 2;
        const dx = wx - x;
        if (dx * dx + dy * dy <= r2) this.mask[cy * COLS + cx] = 0;
      }
    }
    this.onCarve?.(x, y, radius);
  }
}
