# Action mode

Decision: [ADR 0013](../adr/0013-real-time-action-mode.md)

Real-time action mode alongside the turn-based duel: each player controls a single worm (their avatar), continuous movement and mouse aim, hybrid artillery and direct-fire combat. The duel stays the default; the action mode is flag-gated and selectable.

## Decided

### Core match
- **Camera (A1-a):** locked to the player's worm with smoothing, plus a light bias (~10-15%) toward the aim cursor so the player sees where they shoot. No projectile-follow in action mode, and no overview/minimap/zoom-out at any point: the camera belongs to the worm the player controls (#503 closed not-planned on this rule).
- **Arena (A2-b):** the current six maps at current world size for the prototype (medium 2-3 screen arena deferred; the camera follows the worm regardless).
- **Lives (A3-b):** one life plus one respawn, no rounds - a match is a single continuous game (Brawlhalla/Warzone style). On death the player respawns by parachute from the sky a few seconds later, then is out when that life ends.
- **Victory (A4-a):** last player standing once lives are spent.
- **Length (A5-b):** about 5 minutes per match.

### Movement
- **Jump (B1-c):** jump, double jump and wall-jump.
- **Rope (B2-a):** keep the rope as mobility.
- **Water (B3-a):** drowning stays for now. Future: the game becomes *Capywara* (capybaras instead of worms) and capybaras do not drown - not this release.
- **Digging by explosion (B4-a):** explosions still open terrain as mobility.
- **Surfaces (B5-b):** keep ramps but add more surface types. Future releases: floating platforms that move and rotate through angles, and indestructible surfaces.

### Combat
- **Aim (C1-a):** mouse aim for every weapon - the game becomes a shooter; aim, move and act freely like an FPS/TPS in 2D. The bazooka launches at a fixed speed (no charge, no cursor-distance power); the mouse only sets the angle.
- **Ammo (C2-c):** cooldown *and* ammo both exist. Random crates (battle-royale rarity) supply weapons, ammo and health; the player must manage when to shoot and what to pick up.
- **Prototype weapons (C3-b):** shotgun, bazooka and grenade.
- **Self-damage (C4-a):** keep it.
- **Base health/damage (C5-a):** 100 hp; bazooka ~50; shotgun ~10 per pellet at close range.
- **Cooldowns (C6):** shotgun 0.4 s, bazooka 1.5 s. All values in `config.ts`.

### Character and progression
- **Customization (D1-c):** cosmetics (colours, headbands, eyes) *and* loadout stats.
- **Persistent identity (D2):** name, loadout and cosmetics stored in the profile.
- **Progression (D3-a):** XP/unlocks after the prototype.

### CPU
- **Sight (E1-a):** the CPU obeys the same line-of-sight rule as its worm.
- **Profiles (E2-b):** design new CPU behaviour for the action style; reuse what makes sense.
- **Behaviour (E3):** chase, shoot, jump obstacles, retreat at low HP.

### Modes and content
- **Modes (F1-c):** 1v1, free-for-all 2-4 and teams.
- **Hotseat (F2-a):** not in the first slice. The prototype is single-player vs CPU; a two-human scheme on one keyboard/mouse is a later decision.
- **Maps (F3-a):** the six current presets.
- **Objective (F4-a):** deathmatch only in the prototype.

### Online and esports
- **Online (G1-a):** after the local prototype.
- **Ranked/spectator (G2-a):** later.
- **Determinism (G3):** continuous input log (lockstep) as the base.

### Interface
- **Controls (H1-a):** keyboard and mouse on desktop first.
- **HUD (H2):** health, active weapon and cooldown, no minimap.
- **Entry (H3):** a "Duel | Action" mode selector in the menu.

### Delivery
- **Flag (I1-a):** `MatchConfig.actionMode` (boolean, default false). Named `actionMode` because `MatchConfig.mode` already means the deathmatch ruleset (`deathmatch | assassinate | sudden-death | fort`).
- **Prototype slice (I2):** single-player vs continuous CPU on a current map; movement and jump; shotgun, bazooka and grenade with cooldown and ammo; no hotseat, no online.
- **Engine version (I3):** any simulation change bumps `ENGINE_VERSION` and syncs `infra/lambda/replay.js`.

## Out of scope for the prototype
- Online play, ranked and spectator.
- Respawn parachute polish beyond a basic descent.
- Moving/rotating floating platforms and indestructible surfaces (future releases).
- The Capywara reskin and capybara water behaviour (future).
- XP, unlocks and cosmetic editing UI (progression after the prototype).

## Implemented tuning (action slices #512–#511)
- **Lives/respawn (#512):** 2 lives total (initial + 1 respawn), 2.5s delay, ~140px/s parachute descent from ~260px above the surface at a seeded point far from living enemies; no spawn iframes; reset to the default loadout with no vest on respawn.
- **Ballistic vest (#512):** up to 3 plates × 50 durability; half of each hit is absorbed by the vest before HP (3 blue segments above the HP bar). Plate pickups are ignored at the cap; drowning bypasses the vest.
- **Rope (#517):** continuous rope for player and CPU (W reel in / S reel out, jump releases); CPU ropes only as a tall-wall fallback (full decisions in the bot slice).
- **Roster (#492):** each human fields exactly one worm (their avatar) in action mode, regardless of `wormsPerTeam`. CPU combatants are individual bots at `wormsPerTeam` per CPU team — bots may share a team (deathmatch squads; the current UI default is 1P vs 3 bots at 2 teams) or each field alone on its own team (free-for-all shape via `teamCount` teams at `wormsPerTeam: 1`; engine-ready, no UI mode yet). The duel keeps `wormsPerTeam` for every side.
- **CPU (#508):** one Warzone-style bot per CPU worm (no difficulty setting in action mode; duel difficulty ignored): cadence decisions, reaction delay, weapon by range, lead aim via `simulateShot`, strafe/retreat/stuck-escape. Sight gates every weapon.
- **HUD/input (#510):** action HUD (clock, HP, vest, lives, weapon, cooldown); Action entry hidden on coarse pointers; difficulty/profiles hidden in action setup.
- **Replay/soak (#511):** change-only held-input log; Lambda `replayActionMatch` driver reproduces the final snapshot; soak invariants in `tests/unit/actionReplay.test.ts`.
- **Deployment note:** deploying an `ENGINE_VERSION` bump (currently 33) refuses persisted rooms from older versions — there is no drain/migrate path. Deploy only with no active rooms or accepting room loss; rollback likewise strands newer rooms.
  New-room creation also needs both deployments version-agreeing during the window: if Lambda switches to the new version while frontend promotion stalls/fails, the published old frontend cannot create rooms (refused at the version check, before any write).
  Draining/stopping admission does not prevent this split, and restoring admission does not recover rooms persisted under the other version or unblock the old frontend.
  Release procedure: coordinate admission through the window and promote the frontend promptly; on a stall, recover explicitly by rolling Lambda back to the previous version (accepting that any v33 rooms created meanwhile become unusable under the rolled-back v32 Lambda) or by expediting frontend promotion.

## Open questions
- Loot table shape: crate rarity weights, which weapons/ammo/health each tier can roll, and spawn policy.
- Match timer tie-break (kills vs damage vs lives left) if ~5 minutes elapse with no last-standing. Current: kills, then HP (unchanged).
- Mobile touch controls for action mode are unspecified (desktop-first stands; the prototype may simply not offer action mode on coarse pointers).
- Online model contradiction: spec G3 says lockstep base, ADR 0003 rejects P2P lockstep in favour of server authority. Resolve by ADR amendment before any online slice; the local prototype does not depend on it.

## Implementation tasks
1. `MatchConfig.actionMode` in types, validation, settings and the menu selector; off by default.
2. Engine action loop: continuous update for all worms, no turn ownership, per-worm cooldown/ammo, concurrent projectiles, wipeout and lives.
3. Input: full-360 mouse aim for all weapons (new clamp/facing rules), held movement keys, fire; camera bias toward the cursor; keep rebindable actions.
4. Respawn by parachute descent.
5. Action tuning for shotgun, bazooka and grenade in `config.ts`.
6. Continuous CPU behaviour with the same sight rule.
7. Action HUD variant.
8. Unit tests for the loop, cooldown/ammo, respawn and wipeout; Playwright for the slice.

## Acceptance
- Turn-based matches behave exactly as before with `actionMode: false`.
- `actionMode: true` runs a continuous 1P-vs-CPU match without turns: move, jump, aim with the mouse, fire with cooldown and ammo, projectiles resolve while worms can move, lives respawn by parachute, last worm standing wins.
- No new dependency; every number in `config.ts`.
