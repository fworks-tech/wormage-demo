import { useEffect, useRef } from 'react';
import { Terrain } from '../game/terrain';
import { TerrainPainter } from '../game/terrain-painter';
import type { MapId } from '../game/types';

/** Fixed seed so the preview is stable between renders. */
const PREVIEW_SEED = 4242;

/** Paints a small terrain preview. Repaints only when the map changes. */
export function MapThumb({ map }: { map: MapId }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const target = ref.current;
    const ctx = target?.getContext('2d');
    if (!target || !ctx) return;
    const painter = new TerrainPainter(new Terrain(PREVIEW_SEED, map));
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(painter.canvas, 0, 0, target.width, target.height);
  }, [map]);

  return <canvas ref={ref} className="map-thumb" width={240} height={135} aria-hidden="true" />;
}
