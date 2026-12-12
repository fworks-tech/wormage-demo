# 0013. Real-time action mode alongside the turn-based duel

- **Status:** Accepted
- **Date:** 2026-12-11
- **Supersedes:** none

## Context

Wormage ships as a turn-based artillery duel: one worm owns the turn, aims, charges power and fires, then the engine resolves the projectile before handing over. The product direction is now to move toward a real-time action game in the Battlefield spirit: continuous movement, aiming and firing, with combat that mixes artillery ballistics and direct-fire shooter weapons.

The turn-based duel is a finished, tested mode and the base for campaign, online play and the mobile HUD. A full pivot would invalidate that work and the replay/online model at once. The engine already advances physics in fixed 1/60 s steps (ADR 0005) and the simulation owns the truth (React only reads snapshots), so continuous play can reuse the same deterministic loop.

## Decision

Add a **real-time action mode as a selectable match mode**, behind a flag, while the turn-based duel remains the default. In the action mode:

- A worm can move, jump, aim and fire at any time; firing starts a weapon cooldown instead of ending a turn.
- **Each player controls a single worm**: their own avatar, tied to their profile and customization, not a team of 2–4. The existing `LoadoutId` (`default | heavy | scout`) is the first customization axis.
- **Evasion is jumping** for now; there is no dash or invulnerability window.
- Combat is **hybrid**: gravity and wind still drive artillery projectiles, and direct-fire shooter weapons are added as data-driven `WeaponDef`s.
- The simulation still runs in fixed 60 Hz steps; input is sampled per step and recorded, so a match remains a deterministic input log.
- The CPU worm obeys the same continuous rules as the player; per-turn planning becomes per-worm continuous behaviour.

The first slice is this ADR plus a flag-gated prototype: continuous movement, mouse aim, fire with cooldown, hybrid weapons and projectiles resolving while others can move. Turn-based matches must behave exactly as before with the flag off. The detailed product decisions are in [../specs/action-mode.md](../specs/action-mode.md).

## Alternatives considered

- **Replace the turn-based duel** — throws away a finished mode, its campaign and online model before the action prototype is proven.
- **Simultaneous turns** (everyone acts in a short shared window) — easier to keep deterministic online, but not the continuous action the direction calls for.
- **Real-time with tactical pause** — a different feel; can be layered later on top of the continuous loop.
- **Pure shooter** (direct fire only) — drops the artillery identity that distinguishes the game.
- **Pure artillery in real time** — keeps the projectile core but not the shooter half of the direction.

## Consequences

- **Easier:** the fixed-step loop, projectile physics, terrain, camera, HUD and renderer carry over; the mode is additive, so the duel keeps shipping.
- **Harder:** the turn state machine becomes a continuous match loop, input becomes held keys plus mouse aim, and the AI needs continuous behaviour.
- **Online and replay:** the server-authoritative model (ADR 0003) still applies, but continuous input needs a new log format and conflict model instead of one-action-per-turn.
- **Campaign and HUD:** stage design and the HUD assume turns; both need an action-mode variant.
- **Determinism:** preserved by fixed steps plus recorded input, replayed with the original seed, match settings and engine version - the engine's initial-state setup (`engine.ts`) is what fixes the seed and RNG behaviour. Any behaviour change bumps `ENGINE_VERSION` and syncs the Lambda bundle.
- **Cost accepted:** two modes to maintain until the direction settles, and a flag to keep the default stable.
