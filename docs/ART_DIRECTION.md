# Art direction

How the procedural world is painted, what each biome should feel like, and which
PixiJS techniques are in use now versus planned. Colors live in
`src/styles/tokens.css`; the engine carries token names only
(`src/game/palette.ts`), never raw values.

## Pillars

1. **A dug world, not a painted one.** Everything below the surface is matter
   with depth, not a flat silhouette. Holes must read as openings into rock.
2. **Every biome has a voice.** Same craft, different material: ice, sandstone,
   red sediment, ochre plateau, living soil.
3. **Light comes from above.** The surface is lit; the subsurface falls into
   shadow with depth. Caves are dark rooms with lit rims, not black holes.
4. **Cosmetic only.** Art never changes collision, generation rules or replay.

## Layer stack

Rendered bottom to top in `ArenaRenderer` (`src/game/renderer.ts`):

1. **Sky canvas** - `paintSky` plus `paintSubsoilBackdrop` (`src/game/sky.ts`),
   painted into the same canvas. The backdrop fills from `surfaceAt(x)` to
   `waterY`, so a carved hole reveals dark rock instead of the sky, and the sea
   below stays visible. Reused by the menu backdrop.
2. **Water** - a static body `Graphics` painted once plus an animated surface
   `Graphics` (slow swell, deeper second crest) redrawn each frame.
3. **Cave ambience and light** - additive glow sprites seeded from
   `generationCuts` (motes and interior light, the latter also added for runtime
   craters), drawn *below* the terrain sprite. Opaque rock hides them, cave
   holes show them: no mask needed (`ParticleContainer` cannot take masks or
   filters in PixiJS 8).
4. **Terrain sprite** - the `TerrainPainter` canvas: surface, subsoil, cave
   lining, erased tunnels.
5. Entities, FX, speech, aim, overlay. The overlay vignette rebuilds only on a
   real canvas resize and disposes its old texture.

## Biome notes

| Map | Surface | Subsoil | Caves and halls |
| --- | --- | --- | --- |
| island | lush grass, warm soil | dark humus, hanging roots, pebbles | amber glints, fireflies |
| mesa | dry golden grass | ochre sandstone bands, oxide nodules | dry dust, warm rim light |
| desert | pale dunes | wavy sandstone layers, gypsum dust | sand motes, pale floor light |
| canyon | red rock edge | red sediment sheets, dark crevices | embers, deep shadow |
| arctic | snow-capped edge | blue permafrost, ice lenses, frost seams | snow motes, cold glints |

## Techniques in use now

- **Shared surface function**: mask, painter, backdrop and spawns all read
  `surfaceY`, so layers cannot drift.
- **`source-atop` cave lining**: rim shadow, floor light and glints land only on
  remaining dirt, so overlapping cut circles leave no seams.
- **Separate seeded streams**: new passes use their own `mulberry32` stream, so
  existing pebbles and tufts keep their positions for a seed.
- **Additive sprites** (`blendMode = 'add'`) for cave motes, tinted per biome.
- **Light shafts** from the trench mouths: additive gradient sprites drawn under
  the terrain, so rock occludes them and the mouth glows into the tunnel.
- **Interior cave light**: a soft additive glow per carved circle, drawn as
  Pixi sprites under the terrain so rock still occludes it; runtime craters get
  the same light through `onCarve`, so destroyed ground stays lit consistently.
- **Layer-order occlusion** instead of masks for ambience.
- **Token-driven palettes** per map (`MAP_SCENE_TOKENS`, `--subsoil-*`).

## Evaluated in the quality pass (#424)

- **`ParticleContainer` for cave motes**: rejected. The 120 motes share one
  texture and blend mode, so they already batch into one draw call; the
  container has no per-particle visibility and forbids masks/filters.
- **`BlurFilter` on light shafts**: rejected. The shaft texture is a pre-softened
  gradient, so the filter adds a render target per sprite for no visible gain.
  Revisit only if a glow becomes hard-edged geometry.
- **`ColorMatrixFilter` depth tint**: rejected. It is a full-screen filter pass
  at DPR 2; the painted depth gradient already does the job. The cheaper
  variant shipped: a damage flash on the single worm view (tint decaying over
  0.18 s on HP drop, small bounds, briefly active).
- **`DisplacementFilter` for ice shimmer / water refraction**: rejected. Same
  full-world pass cost, and the painted gradients already read as water and ice.
- **Advanced blend modes (`SoftLight`, `Overlay`)**: rejected. They need
  `useBackBuffer`, break batching, and a standard `multiply` overlay covers the
  tint.
- **Custom GLSL filter**: rejected for now; the built-ins already cover the
  needs above.
- **Persistent `RenderTexture` trails**: deferred. The projectile trail is a
  short particle burst; a baked trail only pays off for long-lived trails.
- **Partial terrain texture updates on carve**: deferred, measured. Re-measured
  2026-12-10 on current `main` (seeded canyon match, headless Chrome, both
  Playwright projects): a 40 px carve's synchronous painter + texture-update
  call costs 0.1 ms median / 0.4 ms p95 on desktop and 0.1 / 0.3 ms on the
  mobile project, and frames sampled *while carving every frame* for 3 s (the
  full 3840×1440 texture re-upload per frame, far beyond gameplay's
  few-per-turn) hold 16.7 ms median / 16.8 ms p95 on desktop and 16.7 / 16.9 ms
  on the mobile project — the same p95 as idle, with isolated spikes. The
  mobile project is Pixel-7 emulation on the Playwright host, not real
  mid-range hardware. No rendered-frame hitch to remove, so tiled sources stay
  on the shelf; revisit only if a real-device profile shows a carve hitch
  (Pixi 8 canvas sources have no ranged update, so this means tiled painter
  sources).
- **`prepare` GPU upload**: deferred, measured. During a match frames hold
  16.7 ms median and 16.8 ms p95 with a single 33 ms first frame on desktop
  (17.3 ms max on mobile): no first-frame hitch is visible yet.

## Rules

- Deterministic: seeded RNG only, same seed same art.
- Bounded: measure `paint()` and generation in the PR; the art budget is 2x the
  previous median.
- Biome identity comes from tokens, not hard-coded colors in the painter.
- Every new canvas layer must justify its memory; prefer painting into an
  existing canvas.
