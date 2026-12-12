# Decisions

Short ADR-style notes for the choices that shaped the codebase. Each entry says what was decided, why, and what it costs.

Cross-cutting architecture decisions — hosting, AWS, online play, the content pipeline and the simulation timestep — live in [docs/adr/](adr/README.md). The notes below stay here because they describe code that already exists.

## 1. Artillery instead of a conventional arena shooter

A top-down shooter is a well-trodden demo: bullets, spawns and a score counter. Artillery asks for more interesting machinery — destructible geometry, ballistic arcs, wind, a turn state machine and an opponent that must plan — while still needing the same product scaffolding around it.

**Cost:** more custom physics than a bullet-and-spawn loop, and no reusable art. Every visual is generated at runtime.

**Direction update:** the product is moving toward a real-time action mode *alongside* this duel ([ADR 0013](adr/0013-real-time-action-mode.md)), so artillery is no longer the only loop. The destructible terrain, ballistics and planning AI remain the base; the turn state machine becomes one mode among others.

## 2. Terrain as a bitmask plus a canvas

A heightmap cannot represent tunnels or overhangs, and a full pixel-perfect bitmap is expensive to query. The compromise is a 4 px `Uint8Array` for collision and a 1× canvas for looks. They live in two classes — `Terrain` (mask) and `TerrainPainter` (canvas) — so the engine runs in Node without a DOM.

**Why:** `isSolid` costs one array lookup; craters stay sharp on screen; texture updates happen only when the ground changes.
**Cost:** 4 px collision granularity. Worms can stand on a pixel-wide ledge that is only 4 px wide. Acceptable for a cartoon game and invisible in practice. Carving has to keep two representations in sync through the `onCarve` callback.

## 3. One integrator, three consumers

`simulateShot` in `game/ai.ts` powers the CPU, the dotted aim preview and (by shared constants) the live projectile. There is no second, simplified physics model.

**Why:** the preview never lies, and the AI never gets special rules.
**Cost:** the preview and AI run the same arithmetic the game does, which is why collisions are not simulated in the preview (it shows terrain only).

## 4. React gets 10 Hz snapshots, not frames

The engine pushes a `GameSnapshot` to React at most every 100 ms. The Pixi renderer reads engine state every frame.

**Why:** React re-rendering a HUD sixty times per second is wasted work and makes jank visible. Snapshots are cheap value objects.
**Cost:** the HUD value can lag the simulation by up to 100 ms. That is below perception for a turn-based game.

## 5. Absolute aim angles

Aim is stored as a world angle in `[-3.04, -0.1]` with `cos(angle)` deciding facing, instead of "angle relative to facing".

**Why:** the same number feeds `Math.cos/sin` for the muzzle, the preview and the AI. Flipping direction is `mirrorAngle` (`-π - angle`), which keeps the barrel pointing where it pointed.
**Cost:** special cases for clamping and mirroring live in one place (`clampAngle`, `mirrorAngle`) and must be used everywhere.

## 6. MSW in dev, an in-process adapter everywhere else

The spec-style requirement is network-level mocking, but service workers do not exist inside a sandboxed iframe or a `file://` page. A PWA service worker also cannot share MSW's root scope, so production uses the adapter instead.

**Why:** one mock implementation (`mockServer.ts`), two transports (`handlers.ts` for MSW, `localAdapter` for Axios). The dev suite keeps real network mocks; production and the single-file build keep the same fixtures and idempotency logic while leaving `/` free for the offline shell.
**Cost:** two code paths to keep honest. `docs/ARCHITECTURE.md` §8 documents the split; both call the same functions, and [ADR 0009](adr/0009-pwa-service-worker-scope.md) records the scope decision.

## 7. Idempotent match registration

`POST /api/matches` keys on `clientMatchId`. The id is generated once per match and reused by every retry.

**Why:** a timeout after the server committed must not create a duplicate leaderboard entry. Retrying is safe by construction.
**Cost:** the client must generate the id before the first attempt, not per request.

## 8. No external art or audio

Terrain, worms, explosions, HUD and sounds are generated at runtime.

**Why:** licensing is unambiguous, the download is tiny, and the portfolio demonstrates canvas/graphics work instead of asset gathering.
**Cost:** a real production game would hire an artist. The renderer is structured so sprite atlases can replace `WormView` and `drawProjectile` without touching the simulation.

## 9. Fixed world, camera-panning renderer

The simulation uses a fixed 3840×1440 world by default: three 1280×720 screens wide, two tall. The renderer keeps one scale transform and pans a camera through that world; `?mapSize=1` provides a fixed 1280×720 debug arena.

**Why:** balance, AI ranges and terrain generation stay meaningful on every device; input is mapped with one inverse transform, while the larger world gives landscape screens a full arena instead of letterbox bars. The vertical third screen was removed in #416 because everything below the water line is unused.

**Cost:** very tall viewports can expose empty space beyond the fixed world (portrait is gated), and the 1× debug arena letterboxes. The alternative (resizing the simulation world) changes gameplay per viewport.

## 10. Settings are snapshotted per match

Changing options only affects the next match; `GameView` reads `settings` once at mount and builds the engine from it.

**Why:** a live ruleset change mid-match would corrupt the ranking comparison and the AI plan in flight.
**Cost:** the options screen is unreachable during a match (by design).

## 11. StrictMode-safe mount

`GameView` creates the engine synchronously and the Pixi app asynchronously, guarded by `disposed`. On the second StrictMode mount the first renderer is destroyed instead of appended.

**Why:** React 18 dev builds mount, clean up and mount again. Leaked tickers and canvases are the classic symptom.
**Cost:** a few extra lines of teardown bookkeeping.

## 12. localStorage, not IndexedDB

Persisted state is small and synchronous: settings, player identity, profile, last result, mock DB.

**Why:** zero dependencies and no migration machinery for a demo.
**Cost:** no multi-tab sync and a ~5 MB ceiling. Both are documented limitations, not accidents.

## 13. Pause on blur, resume only by action

`window.blur` and `visibilitychange` force a pause. Resuming requires a click or keypress.

**Why:** a hidden tab should not keep the turn timer running or the AI firing. Requiring an explicit action also means no queued inputs fire the instant the tab returns.
**Cost:** clicking outside the window mid-turn pauses the game, which can feel abrupt until the pause card explains it.

## 14. The reticle is an aim indicator, not a prediction

`aimPoint` marches the aim ray up to `AIM.radius` and stops on the first terrain it meets; otherwise it returns the point on the circle. The dotted trajectory keeps using `simulateShot`, so the real physics stay visible.

**Why:** an impact-predicting reticle can sit far outside the arena or on a surface the player cannot reason about, and it duplicates information the arc already gives.
**Cost:** the reticle no longer tells you exactly where a bouncing grenade will stop. The dots are the authoritative hint.

## 15. The AI plans movement, weapon and retreat together

`planAiTurn` searches positions reachable within the turn, evaluates every weapon with the shared integrator, and returns a firing spot plus a retreat spot. Dynamite is only a candidate when the escape walk clears its own blast along an unobstructed path.

**Why:** a CPU that fires from wherever it spawned makes weapon choice meaningless and cannot use short-fuse weapons without killing itself.
**Cost:** one planning pass costs a few milliseconds when the AI turn starts; the search is bounded by the walk budget and does not pathfind around walls (the engine uses bounded rope/jump recovery, tries a damaging bazooka fallback from the resulting pose, and passes if none exists).

## 16. Fullscreen is entered on a gesture, never forced

`/demo` requests document fullscreen from the Start Game and Play Again clicks, because browsers reject `requestFullscreen` without a transient user activation. Leaving fullscreen with Esc is respected: the pause dialog offers a `Fullscreen` button instead of auto-requesting on every later click. `/project` never asks. Browsers without the API (iPhone Safari in a tab) keep the viewport-filling layout; installing to the home screen is the only chrome-free path there (§17). A request on load stays out: the API requires a gesture, and on `/demo` no earlier gesture exists than Start Game. A fullscreen session on a touch device also locks landscape (§18).

**Why:** the browser chrome is the only part of the presentation the page cannot remove, and starting a match is the first reliable gesture. An automatic re-entry loop would trap keyboard users who press Esc.
**Cost:** a player who lands on `/demo` and never starts a match stays windowed, and after a deliberate exit fullscreen returns only through the pause dialog or a new match.

## 17. A home-screen manifest, not a service worker

`public/manifest.webmanifest` names the app, pins `start_url` to `/demo` with scope `/`, declares `display: standalone` and carries the 192/512 icons; `index.html` also adds the favicon, Apple touch icon and Apple web-app metas. Installing from iOS Safari (Share → Add to Home Screen) therefore launches the demo without Safari's chrome. `display: fullscreen` is deliberately not used: iOS ignores it and falls back to standalone, while a desktop install would start borderless outside the match.

**Why:** an iPhone tab cannot fullscreen an element at all, and a Home Screen web app is the only chrome-free path there. iOS 26 makes every Home Screen site a web app by default; the manifest still supplies the name, icon and launch URL on older iOS and Android.
**Cost:** the service worker now exists in production, so Android Chrome can mint a WebAPK. The real install prompt and cross-device profile stay in M6 (#20), and true fullscreen on iOS remains impossible.

## 18. Landscape is mandatory for touch matches

An installed app declares `orientation: landscape` in the manifest, so a home-screen launch starts in landscape before any gesture. Inside any match on a coarse-pointer device, a portrait viewport is replaced by a "rotate your device" gate that freezes the simulation until the device is landscape; menus stay usable in portrait. A browser match that enters fullscreen also asks for a landscape orientation lock and releases it on exit. Every refusal is swallowed: Safari has no Screen Orientation API and desktop Chrome always rejects the call. Desktop play is unchanged. In dev the gate is opt-in via `?landscapeGate=1` so the portrait layout suites still run.

**Why:** the arena and HUD are built for a wide view (`max-height: 480px` on landscape phones), so portrait play cramps the action the way it would in a mobile game. Fullscreen alone cannot guarantee it: Safari ignores the orientation lock and a tab can stay portrait.
**Cost:** touch players must rotate before a match runs; the portrait layout survives only in menus and in dev. A fullscreen match on Android overrides the device portrait preference until the player exits fullscreen.

## 19. The rope is a tool, not a weapon

The anchored rope is a per-worm tool with its own pendulum state, no ammo slot and no `WeaponDef`. It hangs from the first terrain point on the aim ray; gravity, swing input and reel input drive it in the fixed step, and Jump releases the momentum.

**Why:** every worm should be able to traverse, the rope never damages anything, and keeping it out of `WEAPONS` avoids inventing damage/fuse fields that would never be read.
**Cost:** it needs its own state (`Worm.rope`), HUD card and renderer line, and the AI needs a bounded climb attempt with a shoot-from-here fallback.

## 20. The CPU telegraphs its aim

The CPU walks to its firing spot with the reticle hidden, then stops and slews the reticle to the planned angle at `AI.aimRadiansPerSecond`; `fire()` is gated on the reticle matching the plan within `1e-6` radians.

**Why:** a shot that leaves from an angle the player never saw reads as a cheat, and the pause makes the turn legible instead of instantaneous. The gate also catches a planner angle outside the `AIM` bounds.
**Cost:** up to ~0.37 s of extra turn time for a half-turn of slew, and the CPU's intent is visible before it fires. A useful fallback bazooka shot is retargeted once so the visible animation has a stable angle to chase; planning and the final revalidation both score damage from the actual firing pose.

## 21. Zod upgraded to v4 with the debug-logging change

The debug-logging PR also moved `zod` from 3.25 to 4.6. v4 changes two behaviors that touched this codebase: `z.record(...)` now requires a key schema (so `z.record(z.unknown())` became `z.record(z.string(), z.unknown())`), and `.default()` short-circuits and no longer parses its value (so `MapParamsSchema.default({})` had to become a full literal default).

**Why:** keep the dependency on a supported major and avoid mixing a later, separate bump into unrelated work.
**Cost:** a major-version bump landed inside a logging PR, which is scope creep; any other `.default()` on an object schema would silently return the un-parsed default. Audited `src/content/schema.ts` — all other defaults are on primitives and are unaffected.

## 22. Mobs are hazards with worm rules

Mobs share the worm damage model: `blastFalloff` scales explosion damage by distance, so a 42-damage bazooka leaves a 60 HP mob alive. They target only worms, never each other, and they do not arm mines. Spawn positions keep 48 px from other mobs and mines and 60 px from worm spawns, preferring the central band and stepping just outside it when it is full; the engine walks them at `mob.speed` and applies gravity against the current terrain.

**Why:** the disappearances were chained mine blasts plus full-strength blast damage on tightly packed mobs, and the old renderer showed only the post-move position. One rule set for damage and one simulation-owned walk path removes both surprises.
**Cost:** hostile orders are still issued once per turn, but walking and gravity now advance in `update`; the renderer cannot invent a path across freshly carved terrain.

## 23. AI plans are scored actions under a sim budget

`planAiTurn` builds `AiTurnPlan`s with a `kind` (`'attack'` today; rope, pickup and explore later) and every projectile simulation takes one unit from `AI.planSimBudget`. The budget sits far above today's analytic worst case (~5034 sims), so the meter cannot change any current plan; a regression test asserts usage stays under it across maps and seeds.

**Why:** new action kinds must not blow the planning cost that #212 watches. Counting from the start makes the ceiling enforceable before the actions exist.
**Cost:** a counter threaded through the planner and one more field on the plan. The limit itself is a judgment call and will need retuning once rope/pickup/explore land.

## 24. Rope ascents are scored, not just reachable

Firing spots above jump reach enter planning with kind `'rope'` and a flat `AI.ropeAscentCost` discount, so flat ground wins damage ties and rope only wins when it unlocks a better shot. The cap (2 ropes, 4 s window) and the climbing itself are untouched.

**Why:** reachability without cost made the CPU rope for marginal gains. A small constant next to weapon damage (24-78) keeps genuine unlocks winning while ties stay on the ground.
**Cost:** the constant is a judgment call; a future branch should replace the flat discount with a measured success rate once rope outcomes are logged.

## 25. Pickups divert the CPU only when its shots are weak

`planAiTurn` scores a crate bonus (ammo 4, secret 6, linear falloff to 150 px, walkable path required) only when the best attack scores below `AI.pickupDamageThreshold` (15, under a direct shotgun pellet). The winning detour plans with kind `'pickup'` but still fires its weak shot after moving, so the engine flow is untouched; mines are never pickups.

**Why:** crates should pull a worm with no good shot, never outrank a real hit. Gating on damage plus a small bonus keeps the contest honest without a second planning pass.
**Cost:** a weak shot is still fired after the detour, and collection needs the walk to pass within pickup radius; exact-zero-damage turns still fall back to walking at the enemy.

## 26. Exploration targets the subsoil entries under the same weak-shot gate

`planAiTurn` scores shaft-mouth proximity (value 5, 200 px radius) through the same `proximityBonus` falloff as pickups, gated on the same weak-attack threshold. The larger contributor picks the detour kind (`pickup` on ties). The engine passes `terrain.shafts` as mouth positions, so island (no shafts) never explores.

**Why:** one gate and one falloff keep three action kinds comparable without a second planning pass, and the mouth bonus only spends the shared sim-free budget (no `simulateShot` involved).
**Cost:** mouth-seeking only positions the worm at the entry; descending the shaft is still up to walking, falling and the rope logic, which later branches can score as a follow-up.

## 27. CPU personalities are weight sets, not separate planners

`CPU_PROFILES` (textbook/gremlin/scout/devil) only moves threat and revenge bonuses, rope cost, and pickup/explore scales; damage math and aim error stay shared. Planning and fire-time validation resolve the same weights from the match profile, so a plan can never disagree with its own revalidation.

**Why:** one planner with four tunings is reviewable; four planners would quadruple the AI surface right after the budget work in #23. Aim stays on difficulty so “devil but clumsy” remains expressible.
**Cost:** new behavior dimensions (e.g. per-team profiles, rope success learning) need new weight slots and the hunting loop in the personality tests to re-verify the flip geometries.

## 28. The AI decision overlay reads the debug log, not the snapshot

`AiDecisionOverlay` polls the existing `?debug=1` `debugLog()` exposure and renders the latest `ai.plan` entry (kind, weapon, firing spot, profile, mood) plus the thinking state from the snapshot. No `GameSnapshot` field was added; the `ai.plan` log carries kind and profile so the overlay can show them.

**Why:** verifying rope/pickup/explore/personalities needs the chosen action, not raw logs. Reading the log keeps the snapshot contract and every consumer untouched.
**Cost:** 500 ms polling and a dev-only DOM node; log schema changes must keep the overlay's parser in sync.

## 29. CPU profiles are per team with a match default

`cpuProfiles[i]` overrides `cpuProfile` for team `i` via `resolveTeamProfile`; human teams ignore it, and the overlay logs the effective profile per plan. The match default keeps every legacy save on textbook.

**Why:** a devil plus a scout in one match is the whole point of personalities, and one resolution helper keeps the engine's four call sites consistent.
**Cost:** the settings UI grows one select per CPU team; per-worm profiles stay out of scope.

## 30. Speech bubbles are renderer-owned views over engine events

`hurt`/`death` events carry `wormId`, `sourceTeam` and remaining `hp` (hurt) or `cause` (death), mob deaths emit `mobDeath` with the credited team, blasts that stop just short of an enemy emit `nearMiss`, pickups emit `loot`, `jump`/`rope` carry the acting worm, a mob starting to flee emits `mobFear` with its alert team, and `fire` is stamped with `teamId`/`wormId` at use time (utility weapons end the turn before the drain); `GameView` feeds each drained event with a `SpeechContext` into `renderer.speak`, and the renderer's `SpeechQueue` owns cooldowns, FNV-1a line picks, capacity (3, one per worm, lowest-priority eviction), per-match reaction counters (first blood, hat-trick, taunt, low-hp crossing), deterministic ambient hash gates with per-trigger opportunity counters, pending conversation replies and phases (enter/type/hold/exit driven by `queue.update(dt)`, so `update(0)` freezes). Every worm speaks with full parity — CPU worms announce turns (gale turns, sudden-death activation, last-worm-standing and match-point variants included), weapon shouts, hit celebrations and victories exactly like players, and ally revenge/gossip threads trigger for human teams too; lines are hash-gated only where the trigger itself is ambient (`loot` 35%, `jump` 15%, turn gossip 20%, revenge vows 35%, strategy threads `strategyCooldownSeconds` per team at 50%). Queue side effects (cooldown stamps, pick counters, no-repeat history, reply scheduling) apply only when an utterance is admitted by `push()`, and a pending reply is cancelled if its opening line is replaced/evicted or either participant dies. CPU worms also hold live strategy conversations at turn start — a `strategy` proposal while a revenge window is active, a `protect` plea from a wounded ally — answered by the turn worm and occasionally chained back (A→B→A) through the same pending-reply machinery; these narrate intent over real engine signals (revenge window, ally HP) and never claim mechanics the AI lacks (focus-fire weighting and leader targeting would be rules changes requiring an `ENGINE_VERSION` bump, deferred). Rope lines and mob-fear mockery (spoken by the nearest living worm of the team the mob fears, once per flee transition) are ungated reactions, shotgun pellets that pass close without touching anyone reuse the blast `nearMiss` event, and the queue never repeats a worm's previous line for the same kind; death bubbles stay anchored where the worm fell while living worms re-anchor each frame, and bubble placement latches its above/below side per utterance with the tail tracking the speaker at screen edges. No rule or RNG changed, so `ENGINE_VERSION` is untouched.

**Why:** banter must never touch the simulation or its determinism; keeping the queue in the renderer keeps the engine DOM- and RNG-free.
**Cost:** a 3-sprite Pixi pool plus one synthesized blip; line lists are fixed data in `speech.ts`.

## 31. HUD density is presentation-only and hover never reveals information

`hudDensity` (full/compact/minimal, default minimal since #459) lives in `GameSettings` but never enters `MatchConfig`: it changes what the HUD draws, not the rules, so it applies live to the running match. `H` (rebindable via `BINDING_ACTIONS`) cycles the three levels; tapping the enemy row or the badge peeks the full enemy cards until the turn passes, then collapses. Minimal collapses the player's own panel to a thin bar (no worm pips) and compacts the turn block on small screens; the default flipped from compact because its centered enemy row sat in the playfield on fresh profiles (#459, which also removed the minimap toggle).

**Why:** hover is unusable with touch and fails WCAG 1.4.13 (content on hover must be dismissible, hoverable and persistent); tap and a real key work on every viewport. Keeping density out of the rules means no replay, scoring or `ENGINE_VERSION` impact.
**Cost:** tap-to-peek state resets on every turn handoff, and kill announcements reuse the existing polite live region (one message per kill, never per frame).
