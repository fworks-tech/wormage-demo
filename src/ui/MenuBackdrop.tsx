import { useEffect, useRef } from 'react';
import { WORLD_H, WORLD_W } from '../game/config';
import type { MapId } from '../game/types';
import { paintCloudBands, paintSky, paintSubsoilBackdrop } from '../game/sky';
import { Terrain } from '../game/terrain';
import { TerrainPainter } from '../game/terrain-painter';

const SCENE_MS = 2000;
const MAP_THEMES: MapId[] = ['island', 'mesa', 'canyon', 'desert', 'arctic'];

/**
 * Decorative arena behind /project and the /demo dialog, with no worms or HUD.
 * Two canvases crossfade so the backdrop changes every 2 s.
 * `data-scene` carries the current terrain seed for tests.
 */
export function MenuBackdrop() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const layersRef = useRef<Array<HTMLCanvasElement | null>>([null, null]);

  useEffect(() => {
    const host = hostRef.current;
    const layers = layersRef.current.filter((canvas): canvas is HTMLCanvasElement => canvas !== null);
    if (!host || layers.length < 2) return;

    const draw = (canvas: HTMLCanvasElement, seed: number, theme: MapId) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const ground = new Terrain(seed, theme);
      paintSky(ctx, theme, ground.waterY);
      // Clouds first, then the underground mass: a mountain occludes a cloud.
      paintCloudBands(ctx);
      paintSubsoilBackdrop(ctx, ground);
      ctx.drawImage(new TerrainPainter(ground).canvas, 0, 0);
      canvas.style.opacity = '1';
    };
    const nextSeed = () => Math.floor(Math.random() * 1_000_000_000);
    const nextTheme = () => MAP_THEMES[Math.floor(Math.random() * MAP_THEMES.length)];

    let seed = nextSeed();
    let theme = nextTheme();
    let front = 0;
    draw(layers[front], seed, theme);
    host.dataset.scene = String(seed);
    host.dataset.map = theme;

    // A moving backdrop is decoration; hold one composition when motion is unwelcome.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const timer = window.setInterval(() => {
      const back = 1 - front;
      seed = nextSeed();
      theme = nextTheme();
      draw(layers[back], seed, theme);
      layers[front].style.opacity = '0';
      front = back;
      host.dataset.scene = String(seed);
      host.dataset.map = theme;
    }, SCENE_MS);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="menu-backdrop" data-testid="menu-backdrop" ref={hostRef} aria-hidden>
      <canvas width={WORLD_W} height={WORLD_H} ref={(el) => { layersRef.current[0] = el; }} />
      <canvas width={WORLD_W} height={WORLD_H} ref={(el) => { layersRef.current[1] = el; }} />
    </div>
  );
}
