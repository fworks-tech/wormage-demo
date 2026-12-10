import { useEffect, useRef } from 'react';
import { WORLD_H, WORLD_W } from '../game/config';
import type { MapId } from '../game/types';
import { paintBackdrop } from '../game/sky';
import { Terrain } from '../game/terrain';
import { TerrainPainter } from '../game/terrain-painter';
import { menuCamera } from './menuCamera';

const SCENE_MS = 2000;
const MAP_THEMES: MapId[] = ['island', 'mesa', 'canyon', 'desert', 'arctic', 'highlands'];

interface Scene {
  seed: number;
  theme: MapId;
}

/**
 * Decorative arena behind /project and the /demo dialog, with no worms or HUD.
 * Two canvases crossfade so the backdrop changes every 2 s, framed by the same
 * camera fit as a match instead of stretching the whole world.
 * `data-scene` carries the current terrain seed for tests, and the optional
 * `onThemeChange` reports each scene's theme so callers can narrate it.
 */
export function MenuBackdrop({ onThemeChange }: { onThemeChange?: (theme: MapId) => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const layersRef = useRef<Array<HTMLCanvasElement | null>>([null, null]);
  // The mount-once effect reads the latest callback through a ref, so callers
  // may pass setState directly or a fresh closure without resetting timers.
  const themeCallbackRef = useRef(onThemeChange);
  themeCallbackRef.current = onThemeChange;

  useEffect(() => {
    const host = hostRef.current;
    const layers = layersRef.current.filter((canvas): canvas is HTMLCanvasElement => canvas !== null);
    if (!host || layers.length < 2) return;
    const scenes: Scene[] = [
      { seed: 0, theme: 'island' },
      { seed: 0, theme: 'island' },
    ];

    // Reuse the generated scene across resizes: window dragging fires many events
    // for the same seed/theme and Terrain generation plus rasterization is the cost.
    let cached: { seed: number; theme: MapId; ground: Terrain; raster: HTMLCanvasElement } | null = null;
    const draw = (index: number) => {
      const canvas = layers[index];
      const { seed, theme } = scenes[index];
      const width = host.clientWidth;
      const height = host.clientHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx || width === 0 || height === 0) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      if (!cached || cached.seed !== seed || cached.theme !== theme) {
        const ground = new Terrain(seed, theme);
        cached = { seed, theme, ground, raster: new TerrainPainter(ground).canvas };
      }
      const { ground, raster } = cached;
      const { scale, camX, camY } = menuCamera(ground, width, height);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(scale, 0, 0, scale, -camX * scale, -camY * scale);
      paintBackdrop(ctx, ground, { clouds: true });
      ctx.drawImage(raster, 0, 0);
      canvas.style.opacity = '1';
      host.dataset.scene = String(seed);
      host.dataset.map = theme;
    };
    const nextSeed = () => Math.floor(Math.random() * 1_000_000_000);
    const nextTheme = () => MAP_THEMES[Math.floor(Math.random() * MAP_THEMES.length)];

    scenes[0] = { seed: nextSeed(), theme: nextTheme() };
    let front = 0;
    draw(front);
    themeCallbackRef.current?.(scenes[front].theme);

    // A moving backdrop is decoration; hold one composition when motion is unwelcome.
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const onResize = () => draw(front);
    window.addEventListener('resize', onResize);
    if (reduced) return () => window.removeEventListener('resize', onResize);

    const timer = window.setInterval(() => {
      const back = 1 - front;
      scenes[back] = { seed: nextSeed(), theme: nextTheme() };
      draw(back);
      themeCallbackRef.current?.(scenes[back].theme);
      layers[front].style.opacity = '0';
      front = back;
    }, SCENE_MS);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <div className="menu-backdrop" data-testid="menu-backdrop" ref={hostRef} aria-hidden>
      <canvas ref={(el) => { layersRef.current[0] = el; }} />
      <canvas ref={(el) => { layersRef.current[1] = el; }} />
    </div>
  );
}
