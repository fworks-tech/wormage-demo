# Action mode

Decision: [ADR 0013](../adr/0013-real-time-action-mode.md)

Real-time action mode alongside the turn-based duel: each player controls a single worm (their avatar), continuous movement and mouse aim, hybrid artillery and direct-fire combat. The duel stays the default; the action mode is flag-gated and selectable.

## Decided

### Core match
- **Camera (A1-a):** follows the player's worm with smoothing.
- **Arena (A2-b):** medium, 2-3 screens.
- **Lives (A3-b):** respawn with lives. Respawn descends by parachute from the sky, Brawlhalla-style with a battle-royale flavour (Warzone).
- **Victory (A4-a):** last worm standing (with the respawn/lives economy).
- **Length (A5-b):** about 5 minutes per match.

### Movement
- **Jump (B1-c):** jump, double jump and wall-jump.
- **Rope (B2-a):** keep the rope as mobility.
- **Water (B3-a):** drowning stays for now. Future: the game becomes *Capywara* (capybaras instead of worms) and capybaras do not drown - not this release.
- **Digging by explosion (B4-a):** explosions still open terrain as mobility.
- **Surfaces (B5-b):** keep ramps but add more surface types. Future releases: floating platforms that move and rotate through angles, and indestructible surfaces.

### Combat
- **Aim (C1-a):** mouse aim for every weapon - the game becomes a shooter; aim, move and act freely like an FPS/TPS in 2D.
- **Ammo (C2-c):** cooldown *and* ammo both exist. Map loot supplies weapons and ammo; the player must manage when to shoot and what to pick up.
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
- **Hotseat (F2-a):** yes, for local testing.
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
- **Flag (I1-a):** `MatchConfig.mode: 'duel' | 'action'`.
- **Prototype slice (I2):** hotseat 1v1 on a current map; movement and jump; shotgun, bazooka and grenade with cooldown and ammo; basic CPU; no online.
- **Engine version (I3):** any simulation change bumps `ENGINE_VERSION` and syncs `infra/lambda/replay.js`.

## Out of scope for the prototype
- Online play, ranked and spectator.
- Respawn parachute polish beyond a basic descent.
- Moving/rotating floating platforms and indestructible surfaces (future releases).
- The Capywara reskin and capybara water behaviour (future).
- XP, unlocks and cosmetic editing UI (progression after the prototype).

## Open questions
- Bazooka launch: mouse sets the angle, but is power fixed, charged by holding, or set by cursor distance? The shooter direction suggests mouse angle with a weapon-specific fixed/charged speed; decide with the first playable.
- Number of lives per respawn economy and respawn delay.
- Loot table shape (weapon pickups, ammo crates) and spawn policy.

## Implementation tasks
1. `MatchConfig.mode` in types, validation, settings and the menu selector; `duel` default.
2. Engine action loop: continuous update for all worms, no turn ownership, per-worm cooldown/ammo, concurrent projectiles, wipeout and lives.
3. Input: mouse aim for all weapons, held movement keys, fire; keep rebindable actions.
4. Respawn by parachute descent.
5. Action tuning for shotgun, bazooka and grenade in `config.ts`.
6. Continuous CPU behaviour with the same sight rule.
7. Action HUD variant.
8. Unit tests for the loop, cooldown/ammo, respawn and wipeout; Playwright for the slice.

## Acceptance
- Turn-based matches behave exactly as before with `mode: 'duel'`.
- `mode: 'action'` runs a hotseat 1v1 without turns: move, jump, aim with the mouse, fire with cooldown and ammo, projectiles resolve while worms can move, lives respawn by parachute, last worm standing wins.
- No new dependency; every number in `config.ts`.
