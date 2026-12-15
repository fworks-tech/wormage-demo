# Architecture

Wormage is a single-page React app wrapped around a self-contained PixiJS game. The design goal is the one the challenge grades: **the rules must not depend on the renderer, the frame rate, or React.**

## 1. Layers

```
┌──────────────────────────────────────────────┐
│ React screens (menu, HUD, result, dialogs)   │  ~10 Hz snapshots
├──────────────────────────────────────────────┤
│ GameView: input, pause rules, event routing  │  requestAnimationFrame (Pixi ticker)
├──────────────────────────────────────────────┤
│ GameEngine (pure TS)                         │  fixed-ish dt, substeps
│  ├─ Terrain (bitmask + canvas)               │
│  ├─ AI (forward simulation)                  │
│  └─ Turn state machine                       │
├──────────────────────────────────────────────┤
│ ArenaRenderer (Pixi)                         │  reads engine, never writes
└──────────────────────────────────────────────┘
```

- `src/game/*` imports nothing from React or the DOM except `document.createElement('canvas')` in `terrain-painter.ts` and `renderer.ts`, plus the CSS-token read in `canvasPalette.ts`, which only rendering boundaries (`renderer`, `terrain-painter`, `sky`) and the HUD consume — the engine itself stays DOM-free. See [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md).
- `GameEngine` exposes imperative actions (`setMove`, `aimBy`, `startCharge`, `fire`, `endTurn`) and a `snapshot()` value object.
- `GameView` owns the only loop. It feeds `dt` to the engine, drains `engine.events` to the renderer and the sound kit, then throttles the React snapshot.
- React never mutates simulation state directly; HUD buttons call callbacks that delegate to the engine.

### Routes

Two static routes and no router dependency. `/demo` plays: New Game dialog → match → result. `/project` is the landing-only project page (project report, roadmap, curated updates feed). `boot()` in `main.tsx` replaces `/` with `/demo`, keeping `?seed=`; `App.tsx` treats any path starting with `/project` as the project page and everything else as the demo. Vercel's existing rewrite serves `index.html` for both. Navigations are real page loads, which is fine for a static SPA; the single-file build only works from `/` and hides the project link.

`/demo` also owns fullscreen: the Start Game and Play Again clicks request it, since browsers only grant fullscreen from a user gesture. `/project` never asks, and the pause dialog restores it after a deliberate Esc. See [DECISIONS.md](DECISIONS.md) §16. `public/manifest.webmanifest` installs the origin as a home-screen app that launches `/demo`; the manifest is app-wide (`scope: "/"`), while the Fullscreen API request stays `/demo`-only.

The New Game dialog mounts `MenuBackdrop`, a decorative scene built from the shared `paintSky` plus a generated `Terrain`/`TerrainPainter`. Two canvases crossfade a new island every 2 s (one static scene under reduced motion), and the dialog's existing `backdrop-filter` blurs it. It runs no engine, worms or HUD. The dialog receives each scene's theme through the optional `onThemeChange` callback so the New Game subtitle narrates the biome on screen (`BACKDROP_LINES` in `src/ui/backdropLines.ts`, #457); `/project` passes no callback.

## 2. Frame loop and time

```ts
const dt = Math.min(0.08, ticker.deltaMS / 1000);
accumulator += dt;
while (accumulator >= FIXED_DT) {
  applyInput(FIXED_DT);
  engine.update(FIXED_DT);
  accumulator -= FIXED_DT;
}
renderer.render(dt, paused);
```

- The simulation advances only in fixed `FIXED_DT` (1/60 s) steps, so a 144 Hz display and a 60 Hz one integrate the same trajectory. Rendering reads the latest step; it does not interpolate.
- `dt` is clamped so a background tab returning after ten seconds cannot teleport worms through terrain or run a long catch-up loop.
- The engine counts fixed ticks and accepts a serializable `GameAction` log (`record`/`applyAction`). The same seed plus the same log reproduces the final snapshot on the same build; cross-machine float identity stays out of scope (ADR 0003).
- Movement, gravity, fuses, turn timers and AI delays are all expressed in seconds, never in frames.
- Projectiles advance in substeps sized by velocity (`ceil(speed * dt / 5)`), which prevents tunnelling through thin terrain at 1500 px/s.
- Pausing stops `engine.update` entirely. The renderer keeps drawing the frozen state, and fuses/timers resume from the same value. Resuming is an explicit user action. Pausing also cancels a charge in progress, so a key or pointer release under the pause card cannot fire.

## 3. Terrain

The island exists twice, in two classes:

1. **Collision:** `Terrain` (`terrain.ts`) owns the `Uint8Array` bitmask at 4 px resolution (960 × 360 cells), generation, `isSolid`, `groundY` and crater carving. It imports no DOM, so the engine can be constructed in Node. Each map has its own sea level (`waterYFor` in `config.ts`; island keeps the classic 668), stored on the terrain as `waterY` with the surface-entry mouth x positions in `shafts`. Cave layout is data too (`CAVE_BY_MAP`): level heights above the sea, tunnel radius range and depth sway. Arctic and mesa are single wide levels; desert, canyon and highlands keep two levels. `CRUST_MIN` (48 px) is the minimum solid roof kept between the surface and any tunnel or hall, and every cut stays at least 60 px above the water. Tunnel radius follows a smooth swell instead of a per-step draw, small off-boundary circles roughen the dug edge, and entry ramps wander instead of running straight.
2. **Rendering:** `TerrainPainter` (`terrain-painter.ts`) owns the 3840 × 1440 offscreen canvas painted once (gradient soil, grass tufts, pebbles, strata, seed-generated floating shelves: 6–8 per seed in two layers — a lower band and an upper layer ~110–150 px above it, rope-only access — kept clear of trench mouths and of the surface, with spawns probing below the shelf band so nothing starts on a shelf, #502, `ENGINE_VERSION` 22), cleared below the terrain's `waterY` so the water layers show through. Constructor-time carves (cavern tunnels, halls and trench entries) are replayed from `Terrain.generationCuts`, because `onCarve` attaches only after painting. Pixi samples it as a `Texture`. Other maps drain deeper and carve walkable caverns with sloped surface entries; map presets select original sky/ground palettes from the shared design tokens.

Both halves read the same surface: `surfaceAt` averages five taps of the noise (every map, since `ENGINE_VERSION` 6), clamps to `[140, waterY - 26]`, and the mask starts at the rounded row, so the mask top stays within 2 px of the painted edge at the cell centres it samples (an arbitrary x adds up to one slope-dependent cell). Nothing below `waterY` is solid. That keeps the ground a worm stands on on the painted ground; the earlier mask clamp alone left the painter drawing the island up to 28 px lower at the map edges. Worms and mobs drown when they reach the map's `waterY`, whether they fell, walked, swung or were placed there. Non-island maps carve tunnel levels with interior halls above the water line, reached by two sloped walk-in trenches from the surface; worm, loot and mob spawns keep 48 px clear of the entry mouths so nobody starts trapped underground. In 3-4 team matches a seeded lottery moves one team (3 teams) or one or two teams (4 teams) onto the widest cavern floors, at least `CAVE_TEAM_GAP` apart, with cavern mobs at least `CAVE_MOB_GAP` from them; mobs never target a cave team before its first turn, since one hostile walk can cover more than the spawn gap. Two-team matches never spawn underground. Cavern floors are detected from the carved mask (a mob-height air run over solid ground), so a team only spawns where the floor is walkable and connected to a trench mouth.

Destruction (`Terrain.carve`) zeroes the mask circle, then fires `onCarve`. The renderer hands those coordinates to the front `TerrainPainter`, which punches the circle out of the canvas with `destination-out`, paints a scorched rim clipped to the remaining dirt (`source-atop`), and refreshes the GPU texture. The solid cave backdrop painter is deliberately not punched: a runtime crater reveals the same shadowed subsoil texture as a generated tunnel, while a blown-off hilltop still opens to the sky because the backdrop is only painted below the surface line.

`groundY(x, fromY, maxDown)` returns the first solid row under a point. Worms use it to walk slopes and to detect that the ground was removed under their feet; projectiles never need it because they sweep the mask directly.

## 4. Physics and combat rules

- Gravity: worms and mobs 780 px/s², projectiles 520 px/s² scaled per weapon.
- A jump starts only from the ground; there is no double jump. Holding a direction while airborne sets horizontal velocity, so a vertical hop can be steered sideways over a ledge.
- The anchored rope hangs the worm from the first terrain point on the aim ray. Its angle is a damped pendulum driven by gravity and A/D; W/S changes the length. Jump releases the rope with the pendulum velocity, so a swing carries into the fall.
- Wind: `-max..max` units per ruleset, applied as horizontal acceleration scaled per weapon (`windScale`); the AI and the aim preview use the same value.
- Aiming is an absolute world angle stored in `[AIM.min, AIM.max]` (`-3.04` to `-0.1`); facing is derived from `cos(angle)`. Walking flips the angle with `mirrorAngle` so the barrel stays on the leading side.
- Damage falls off linearly with distance, floored at 22% of the weapon's base damage inside the blast radius.
- Every worm in radius takes damage, including the shooter. Knockback is a radial impulse along the blast vector (amount and per-source scale in `config.ts`), with bounce, wall reflection, spin and a `launched` state; it can push worms into water or off ledges.
- Fall damage starts above 150 px and costs 0.16 HP per extra pixel.
- A team loses when every worm is dead; the match ends for the last surviving team. Water kills instantly.

### Mobs

Mobs are hazards, not a faction. `hostilePhase` selects targets only from `teams[*].worms`, so a mob never attacks another mob or itself. An attack requires both the configured 2D range and an unobstructed line through the terrain mask; a floating shelf blocks bites across it. Each mob carries an alarm level fed by what it can see and walk to: a worm in `MOB.senseRange` with line of sight and a walkable path, muzzle and blast noise in line of sight, blast damage (retaliation remembers the source even through rock), and low HP (fear). The alarm decays over time and draws no RNG. A threatened mob prefers the source it remembers, and a frightened low-HP mob walks away instead of biting; the renderer draws an alert glyph above its HP bar. They spawn in a central band when it has room (island, or surface fallback); a full band pushes the extra mobs just outside it, still at least 48 px apart and clear of worm spawns and mines, and they do not arm mines (only worms do). Blast damage to mobs uses the same `blastFalloff` as worms, so one bazooka hit leaves a full-health mob alive; shotgun pellets can also damage mobs on direct contact. A chained mine can finish them. The engine issues hostile movement orders once per turn, then advances walking and gravity at the fixed simulation step against the current terrain mask; the renderer reads those positions directly. Walking follows ground steps up to `MOB.maxGroundStep`, steps off ledges and falls (landing damage uses the worm fall formula), and jumps a step too tall to walk up to `MOB.jumpAttemptsPerOrder` times per order before giving up until the next one (#477, bumping `ENGINE_VERSION` to 13) — so a cavern mob given a surface target climbs the trench ramps over successive turns instead of pressing into rock. Blast and shotgun damage also knock mobs through the air with the worm ragdoll constants. On cave maps the full mob count spawns underground instead — chamber floors first, then tunnel floors below the crust, with the surface band only as a fallback when no subsoil spot fits — keeping `CAVE_MOB_GAP` from worms and clear of cave-team chambers, so surface encounters start mob-free and emerge as they climb out; orders follow a floor-graph BFS route with scripted jump/drop edges, so subsoil mobs find the trench ramps instead of pressing into rock (#480, `ENGINE_VERSION` 15); jump edges are validated by simulating the scripted arc's center line for launches in the execution window, so routes backtrack up ramps instead of planning arcs through slabs or ceilings (#483, `ENGINE_VERSION` 16), and planned jumps only launch from the edge's takeoff floor with enough order budget to fly the validated arc, so mobs exit caves through trench mouths instead of jumping through the roof band (#485, `ENGINE_VERSION` 17); planned jumps are revalidated at launch against the exact discrete arc and mob body samples, the executor walks to a validated launch point when its current position does not clear, scripted flight cancels into ordinary physics instead of crossing rock, and seating snaps are bounded and body-clear (#487, `ENGINE_VERSION` 18); drop edges require the full body column clear at takeoff height and walk-to-launch hints launch from their exact validated x when body-clear (#495, `ENGINE_VERSION` 21); the deepest level of a multi-level cave also merges onto the ramp over a wider window so it no longer underpasses it behind a slab seam (#495 cont., `ENGINE_VERSION` 23); generation then repairs mob-floor connectivity directly: after the tunnels and pockets, `connectMobFloors` floods the exact mob graph from the centre and far-east surface theatres and makes a bounded repair pass — diagonal connector ramps (one candidate per 256px bin per round, up to 32 total, trench-radius tubes recorded as generation cuts; small components are skipped) — so stranded bands gain a route to a theatre mobs are ordered across, without guaranteeing every subsoil floor connects; the planner's BFS is directional and prunes reversals right after loose-seat jumps, the executor blocks such edges per mob after a loose reversal seat, launch hints are kept per jump edge and validated from the feet the mob stands on, a seat advances within its floor band when the route continues to a node in a different column (the last node, or a next node in the same column, advances by landing column alone), and falling mobs slide along thick faces instead of trapping on low-body samples (`ENGINE_VERSION` 27 — canyon777's deep bands and one highlands777 pocket remain open, tracked in #495); island has no caverns and keeps surface spawns. The active worm's underground sight follows the corridor (#491, `ENGINE_VERSION` 20): `canActiveSee` measures air-cell distance from the worm (a bounded BFS capped at `SIGHT.range`), the same path a projectile travels around bends, never through rock — straight-line LOS would hide a mob just past a floor lip that an arced shot can still reach. The CPU keeps straight-line sight (`canWormSee`) and plans only against what its own worm can see, while still walking toward an unseen enemy. Rendering hides out-of-sight worms, mobs and projectiles, keeps the subsoil in shadow while the worm is on the surface (solid backdrop texture under a near-black shade), and arms a latched radial darkness around an underground worm by mouth-distance grid, so jumping inside a trench never pops vision. Cave interior lights were removed: static per-cut glows diverged between tunnels and could not follow demolition, so tunnels read uniformly as shadowed terrain with drifting motes.

Standard two-team CPU deathmatches right-align the CPU formation against the 120 px spawn margin so it starts beyond the central mob band. Hotseat, multi-team and other modes retain the equal-band layout.

### Turn state machine

```
aim ──fire──▶ projectile ──(no projectiles)──▶ settle
 │                                              │
 │                          settle + retreat window over
 │                                              ▼
 └───────── timer 0 / end turn ────────────▶ next turn
```

The projectile and settle phases also run a 3 s retreat window (`RETREAT_SECONDS`): the shooter may keep walking, and the turn only passes once the settle delay and the window are both over. The dynamite fuse (2.2 s) is shorter than the window, so its blast resolves first.

`gameover` is terminal: `update` returns immediately, so movement, damage, AI and the clock all stop together. The result payload is built once and handed to React.

## 5. AI

`planAiTurn` plans the whole turn. It builds walkable firing positions within the part of the turn it can spend walking, then evaluates bazooka, grenade, shotgun and dynamite from each one by running the **real** projectile integrator (`simulateShot`). Shotgun planning simulates both pellet trajectories against every live mob, not just melee-range ones; other projectiles pass through mobs. Simulation stops at the first collidable body, checking mobs before worms at the same spot like the engine, so only that body scores and a pellet that kills its blocker opens the path for the next one. A shot is scored by damage to enemies minus a penalty for friendly and self damage; the shooter is scored at the selected firing position so planning matches fire-time validation. Dynamite is only considered when the worm can leave its blast before the 2.2 s fuse ends. The plan also picks a retreat spot within the 3 s window, away from the enemy, outside that blast and reachable on foot — walls, pits and water between the worm and the spot disqualify it. Drop self-damage is scored at that validated escape position both during planning and during the engine's fire-time revalidation.

Firing positions are limited to ground within rope reach. When the spot is higher than one jump (`JUMP_REACH`), the AI attaches a rope to an anchor above it, reels and swings toward `fireX`, and lets go over the ledge; a four-second window bounds the attempt. The engine then walks the AI worm to `fireX` with the reticle and preview hidden, stops, and slews the reticle to the planned angle at `AI.aimRadiansPerSecond`; it fires only once the reticle matches the plan. After firing it steers the worm to `retreatX` while the retreat window is open. If the path is blocked, the rope finds nothing, or the turn clock runs low, it falls back to the legacy `planAiShot` bazooka solution from where it stands and animates that angle the same way. When no turn plan exists, the CPU instead walks straight toward the nearest enemy and retries planning from its new position; a blocked look-ahead or stalled walk triggers up to two bounded jumps, unless a mine is ahead, before that same validated bazooka fallback. Difficulty jitter is applied to projectile angle and power; a dynamite drop has neither, though the worm still faces the nearest enemy. The final jittered shot and the worm's actual firing pose are revalidated for enemy damage and friendly-fire safety. The CPU waits until the worm is grounded before dropping dynamite, because drop scoring assumes the planting point. If no weapon, movement recovery or fallback can help, the CPU passes instead of shooting empty terrain. A per-turn budget of dead planner adoptions (`AI.maxPlanAttemptsPerTurn`, #451) bounds the plan → salvage → replan cycle — movement resets the per-position salvage shot bound, so without the budget a trapped worm re-aims until the turn clock ends; once the budget is spent the CPU passes promptly. The budget counts adoptions — planner plans and fallback shots alike; null builds during the no-plan walk stay free — and because it changes CPU decisions it bumped `ENGINE_VERSION` to 11. Utility weapons (heal/shield) are scored after attacks and only compete when the best attack is below `AI.pickupDamageThreshold` (#461) — before that, shield's flat score won from spawn every match and the CPU's first turn ended instantly; gating planner utilities bumped `ENGINE_VERSION` to 12.

Because the solver and the game share one integrator, the CPU never "cheats" — it just searches better than a human can. The player's aim preview uses the same function for the dotted arc, while the reticle itself is the bounded aim indicator from `aim.ts` (not an impact prediction).

## 6. Rendering

`ArenaRenderer` builds, in order: sky canvas (gradient, sun, hills, water reflection), water graphics, terrain sprite, projectile graphics, mob graphics, loot graphics, worms, FX, aim layer, vignette and drifting clouds. `paintSky` also backs the menu backdrop, which adds the static cloud bands the match replaces with drifting ones. The menu backdrop cycles existing map presets and fresh seeds; this is decorative and does not alter match settings.

- Worms are `Graphics` built once per worm, with a redrawn HP bar only when HP or active state changes. The rope is a single line from the chest to the anchor, drawn in the aim layer; the aim preview hides while the worm is attached, and during a CPU turn it stays hidden until the worm stops walking and starts aiming.
- The active worm holds its selected weapon along the aim angle; the draw switch is exhaustive over `WeaponId`, non-active worms carry a bazooka silhouette, and the sprite hides while the worm hangs from the rope. Airborne shelves are painted by `TerrainPainter` as miniature islands: a soil gradient, clipped strata, a grass cap on the collision ellipse and seeded blades.
- Particles are plain objects integrated in `render` and drawn into a single cleared `Graphics` per frame (sparks, smoke, dirt, splashes, shockwave rings), capped at 420.
- Screen shake decays exponentially and offsets the world container only, never the HUD.
- The simulation world is 3840 × 1440 by default (3× horizontally and 2× vertically over the 1280 × 720 render reference; the third vertical screen was empty water, #416). The renderer scales with `clamp(min(screenW / 1280, screenH / 720), 0.25, 1)` and pans a camera through the larger world; `?mapSize=1` restores the fixed 1280 × 720 debug arena. The camera targets only projectiles in flight (their centroid) and otherwise the active worm: mobs are never camera targets (#504 — following them leaked subsoil positions the worm could not see), and there is no overview/minimap/zoom-out mode by design (#503). `toWorld()` inverts the scale and camera offset for pointer input, so aiming stays accurate at any window size or device pixel ratio.
- Cleanup: `GameView` removes the ticker callback and calls `renderer.destroy()`, which destroys the Pixi app, all worm views, particle graphics and the texture cache. React StrictMode mounts twice in development; the async renderer creation is guarded by a `disposed` flag so the first instance is destroyed instead of leaking a second canvas.
- Speech bubbles are a pooled Pixi view (3 bubbles) between the FX and aim layers. `GameView` feeds each drained engine event plus a `SpeechContext` into `renderer.speak`; the `SpeechQueue` (`speech.ts`, pure, no Pixi/DOM/RNG) maps events to lines with FNV-1a picks, cooldowns, priorities, attacker reactions (hit, first blood, hat-trick, taunt, mob kill) and multi-turn allied conversations (revenge, gossip, strategy proposals and protect pleas, chained through admission-gated pending replies), with per-match counters on the queue instance, and `render` advances it with `paused ? 0 : dt` so pausing freezes bubbles. Living worms re-anchor their bubble each frame; death bubbles stay where the worm fell. Sound plays one blip per frame that types new characters.

## 7. React ↔ game contract

`GameSnapshot` contains exactly what the HUD needs: phase, turn, timer, wind, active team/worm, aim, power, weapon and per-team HP/ammo/worm states. It is produced from engine state, never stored in React.

- UI pushes at most every 100 ms.
- Buttons call engine methods; no state is copied into React for writing.
- The HUD is a pure function of `snapshot`.
- The HUD is pointer-aware: a fine pointer hides the touch pad, Jump, pause, power, FIRE and End Turn (`Space`/drag fires, `E` ends the turn, `P` pauses; `Esc` pauses outside fullscreen); a coarse pointer keeps the full on-screen HUD.
- Both team cards share one width (up to 330 px). Wind is a compact gauge inside the turn block: animated streaks follow the wind direction and speed, and the spoken label lives in `aria-label`.
- Key bindings are data: `src/state/bindings.ts` owns the defaults, labels, Zod validation, reserved-code rules and swap; `src/state/storage.ts` persists them. `GameView` reads the saved map, adds fixed arrow aliases for walking and aiming, and ignores Ctrl/Meta/Alt so browser shortcuts keep working. Escape cancels capture; outside capture it closes an open Settings/Controls panel and otherwise toggles pause. Both are skipped while fullscreen, where the browser owns Escape. Escape cannot be rebound.
- The New Game card and the pause card both open the same `SettingsDialog` and `ControlsDialog`. Settings freeze into a match at mount; bindings apply immediately.
- Weapon and rope icons use inline SVG art (`WeaponIcon.tsx`) instead of text glyphs, so they stay sharp at every DPR without an asset pipeline. The HUD shows only the equipped weapon plus the rope button; tapping the weapon opens an inventory dialog (`.overlay` + `useDialogFocus`) that keeps the same `weapon-*` cards and routes selection through `onSelectWeapon`.
- Accessibility: the arena is a labelled `role="img"`, a polite live region announces the active team/worm and remaining seconds (not every frame), all controls are real buttons with labels, and the pause dialog is `aria-modal`.

## 8. Data layer

`src/api/client.ts` owns two Axios instances: a normal one and one with a local adapter. `initApiLayer()` runs before React mounts and picks a transport:

- **dev:** start the MSW worker. Requests travel the real network stack and are answered by `src/mocks/handlers.ts`.
- **production without a live API, MSW unavailable or `--mode single`:** use the adapter, which calls the same `mockServer` functions in-process.
- **`VITE_API_MODE=live`:** send requests over the network to `VITE_API_BASE_URL`.

`src/pwa.ts` registers `public/sw.js` only when MSW is not active and the build is not `--mode single`. The worker precaches the shell and injected hashed assets, serves navigations network-first with a cached fallback, caches other same-origin static files, and never caches `/api/` or `/mockServiceWorker.js`. The registration URL carries a build id so each deploy installs a fresh worker and drops the previous cache. See [ADR 0009](adr/0009-pwa-service-worker-scope.md).

Both paths share `src/api/types.ts` (contracts) and `src/api/mockServer.ts` (fixtures, pagination, idempotent writes, scenario latency/failures). Anonymous bearer sessions are created before React mounts; Axios attaches the token to network, MSW and local-adapter requests, and the mock boundary verifies the same HS256 claims as the Lambda. TanStack Query handles caching, retries, background refresh and cache invalidation for both boards after a match is registered.

Match registration is idempotent on `clientMatchId`: a retry after a timeout returns the existing record, so the player never appears twice. The result screen keeps a retry action while the request is failing.

Online matches keep the action log as the source of truth. Version 2 matches store one item per gameplay action under `MATCH#<code>` with sort key `ACTION#<turn:04d>#<seq:04d>`; the Lambda reads them with a consistent, paginated `Query` and replays in `tick → seq → at` order. Each action requires `clientActionId`, and its conditional item write plus the match snapshot update are atomic; the update also requires a ready match so a late action cannot erase a forfeit. Actions are validated against their exact shape, unknown fields are rejected, and payloads are capped at 512 UTF-8 bytes. Identical retries return `200 duplicate`; key reuse with another player or action returns `409`. Live responses expose only public action-log fields, never DynamoDB `pk`/`sk` keys. The Lambda bundles the same engine (`infra/lambda/engine.cjs`) and replays to the submitted action tick — never more than one turn past the persisted tick — then persists the resulting snapshot on the match item and returns it to both players. `GET /api/matches/online/:code/replay` runs the full-match replay; see [ADR 0007](adr/0007-lambda-engine-bundle.md). The persisted snapshot is canonical for audit and late join; clients keep advancing their own engine between actions and do not re-sync to it yet. Legacy `ACTION#<code>/LOG` arrays are ignored, and matches without `actionLogVersion: 2` return `410 Gone`; see [ADR 0006](adr/0006-dynamodb-single-table.md).

## 9. Persistence

`src/state/storage.ts` wraps localStorage with safe fallbacks (private mode, opaque iframe):

- settings (turn timer, wind, difficulty, sound) — validated and clamped on read;
- key bindings (action → `KeyboardEvent.code`) — validated with Zod per action; reserved or corrupt values fall back to the defaults;
- player identity (id + display name);
- profile repository (versioned id, name, XP, level, unlocks and mission progress; defaults on corrupt or mismatched data; legacy stage progress migrates on load; reset clears both stores; mission wins update it through `App`; cloud sync not wired yet);
- mock database + demo network scenario.

## 10. Testing strategy

- Vitest runs browserless unit tests in `tests/unit/`: the engine in Node, ballistics/AI helpers and `mockServer` rules.
- Playwright drives real clicks/keys and asserts engine state through `window.__WORMAGE__` (documented as instrumentation, not a gameplay shortcut).
- Selective commands and the affected-test map live in [`tests/README.md`](../tests/README.md) and [`scripts/affected.mjs`](../scripts/affected.mjs). PRs run smoke E2E; nightly/manual runs cover the full desktop/mobile matrix.
- Debug logging: the engine keeps a bounded in-memory log (`debugLog`) and turn snapshots (`debugSnapshots`), exposed through `window.__WORMAGE__` as `debugLog()`, `clearDebugLog()` and `flushDebugLog()`. Flushes are sent to `POST /api/debug-logs` and stored in S3 with a 7-day lifecycle; CloudWatch Logs carries the structured operational trail. Terminal forensics ride three entries: `match.end` (winner, reason, mode, per-team survivors), `match.assassinate` (fallen leader, surviving teams) and `match.result` (the result card as the player saw it, including server overrides).
- Bug reports: the pause card captures the current tab with `getDisplayMedia`, hides the pause overlay for the recorded frames, and posts the URL, seed, match config, snapshot, action log and debug tail to `POST /api/bug-reports`. The PNG is the real compositor output (game + HUD, no menu); browsers without tab capture send the report without an image. `bug-reports/<env>/<yyyy>/<mm>/<dd>/<reportId>.{json,png}` shares the debug-log bucket but uses a separate 30-day lifecycle; debug logs expire after 7 days. After the JSON is stored, an optional best-effort integration creates a redacted GitHub issue; S3 remains authoritative and a GitHub failure never rejects an already stored report. See ADR 0011.
- Deterministic seeds are passed via `?seed=123` (ruleset snapshot) so terrain and AI jitter are reproducible.
- Visual baselines are planned for M1; the suite currently asserts state, not pixels.
- The mock layer supports deterministic latency/failure scenarios, which is how the loading/empty/error and duplicate-write tests are written.

See `tests/` for the suites and `docs/DECISIONS.md` for why these choices were made.
