import { useEffect, useRef } from 'react';
import { Terrain } from '../game/terrain';
import { TerrainPainter } from '../game/terrain-painter';
import type { MapId } from '../game/types';

/** Fixed seed so the preview is stable between renders. */
const PREVIEW_SEED = 4242;

/**
 * A full-world painter is expensive, so paint each map once into a small
 * canvas and reuse it while the page lives.
 */
// shortcut: the first open still paints each map once at full world size;
// revisit with lazy painting if low-end phones jank.
const thumbs = new Map<MapId, HTMLCanvasElement>();

function thumbFor(map: MapId): HTMLCanvasElement | null {
  const cached = thumbs.get(map);
  if (cached) return cached;
  const small = document.createElement('canvas');
  small.width = 240;
  small.height = 135;
  const ctx = small.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(new TerrainPainter(new Terrain(PREVIEW_SEED, map)).canvas, 0, 0, small.width, small.height);
  thumbs.set(map, small);
  return small;
}

/** Paints a small terrain preview. Repaints only when the map changes. */
export function MapThumb({ map }: { map: MapId }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const target = ref.current;
    const ctx = target?.getContext('2d');
    const source = thumbFor(map);
    if (!target || !ctx || !source) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(source, 0, 0, target.width, target.height);
  }, [map]);

  return <canvas ref={ref} className="map-thumb" width={240} height={135} aria-hidden="true" />;
}
