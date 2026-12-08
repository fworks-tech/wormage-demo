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

1. **Sky canvas** - `paintSky` plus `paintSubsoilBackdrop` (`src/game/subsoil.ts`),
   painted into the same canvas. The backdrop fills from `surfaceAt(x)` to
   `waterY`, so a carved hole reveals dark rock instead of the sky, and the sea
   below stays visible. Reused by the menu backdrop.
2. **Water** - animated `Graphics`.
3. **Cave ambience** - additive glow sprites seeded from `generationCuts`,
   drawn *below* the terrain sprite. Opaque rock hides them, cave holes show
   them: no mask needed (`ParticleContainer` cannot take masks or filters in
   PixiJS 8).
4. **Terrain sprite** - the `TerrainPainter` canvas: surface, subsoil, cave
   lining, erased tunnels.
5. Entities, FX, speech, aim, overlay.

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
- **Layer-order occlusion** instead of masks for ambience.
- **Token-driven palettes** per map (`MAP_SCENE_TOKENS`, `--subsoil-*`).

## Planned (quality pass, after this PR)

- `ParticleContainer` for larger ambience counts once the mote look is settled.
- `BlurFilter` on small glow sprites for light shafts; never on the full terrain
  texture.
- `ColorMatrixFilter` for a depth tint, `DisplacementFilter` for ice shimmer and
  water refraction, both with procedural noise textures.
- `RenderTexture` / `cacheAsTexture` to bake static layers and to update only the
  carved region of the terrain texture instead of a full re-upload per shot.
- A custom GLSL `Filter` for ice refraction or heat haze if the built-ins are
  not enough.
- Advanced blend modes (`SoftLight`, `Overlay`) for wide color overlays.

## Rules

- Deterministic: seeded RNG only, same seed same art.
- Bounded: measure `paint()` and generation in the PR; the art budget is 2x the
  previous median.
- Biome identity comes from tokens, not hard-coded colors in the painter.
- Every new canvas layer must justify its memory; prefer painting into an
  existing canvas.
