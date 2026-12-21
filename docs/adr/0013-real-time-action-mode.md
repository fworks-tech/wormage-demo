# 0013. Real-time action mode beside the turn-based duel

- **Status:** Accepted
- **Date:** 2026-12-11 (amended 2026-12-20)
- **Issues:** [#492](https://github.com/fworks-tech/wormage-demo/issues/492) (direction), [#493](https://github.com/fworks-tech/wormage-demo/issues/493) (this decision)
- **Supersedes:** none
- **Related:** [0003](0003-server-authoritative-online.md), [0004](0004-data-driven-content.md), [0005](0005-fixed-timestep-simulation.md), [0007](0007-lambda-engine-bundle.md)

## Context

The shipped game is a turn-based artillery duel. Its engine runs a turn state machine (aim, projectile, settle, turn end) with teams of 2-4 worms, and online play is server-authoritative with a polled action log. ADR 0003 accepts that model because turn-based play tolerates a round trip per action; it notes that real-time play would not.

Issue #492 asks for a Battlefield-style mode: a player's worm moves, jumps, aims and fires at any time, weapons have cooldowns, and projectiles resolve while the game continues. The duel must keep working unchanged. Physics, wind, terrain, mobs, camera and HUD should be shared rather than rewritten, and the engine must keep owning truth while React only reads snapshots.

## Decision

1. **Continuous control in a second mode.** `actionMode` is a boolean on `MatchConfig` and `GameSettings`, defaults to `false`, and is validated by `sanitizeSettings`. It is a user setting ("Game style: Duel / Action" in New Game), not a build or deploy flag, so both modes ship in one bundle. With the flag off, `GameEngine.update` takes the existing duel path and never calls the action loop.

2. **No turn ownership in action mode.** Each fixed step runs the action loop: respawn timers, held input for each worm, weapon cooldowns, firing, rope, mob orders on their own clock, loot, projectiles and the match clock. React sends held input through `GameEngine.setActionInput`; it never mutates worms.

3. **One worm per human player; bots are individuals.** In action mode each human controls a single worm — their own avatar, tied to their profile and customization (`LoadoutId` default/heavy/scout is the first customization axis) — never a team of 2-4 worms, so the engine forces exactly one worm for human teams (and one human team) regardless of the duel `wormsPerTeam` setting. CPU combatants are individual bots, each one worm with its own brain, ammo and lives. How they group is a match-setup choice: several bots may share a team (deathmatch squads; the current UI default is 1P vs 3 bots at 2 teams), or each bot may field alone on its own team (the free-for-all shape, already representable as `teamCount` teams at `wormsPerTeam: 1`; a UI mode for it is future work). The turn-based duel keeps the current team model (2-4 worms per team) for every side. The first slice is one human against continuous CPU.

4. **Hybrid combat, data-driven.** Action mode uses the same `WEAPONS` table (`src/content/weapons.ts`, re-exported from `config.ts`). Bazooka and grenade keep gravity and wind; shotgun pellets are direct-fire projectiles on the same integrator. Each weapon can declare a `cooldown`. Mode numbers (match length, lives, respawn, vest, bot cadence, aim search) live in `ACTION` in `config.ts`.

5. **Evasion is jumping.** There is no dash and no invulnerability window. Jumping is the only evasion verb in action mode.

6. **Camera.** The camera is locked to the player's worm with a light bias toward the cursor (`ACTION.cameraBias`, capped by `cameraBiasMaxPx`). There is no overview, minimap or zoom (the #503 rule), and projectiles never pull the camera away from the player's worm in action mode.

7. **Held input is logged on change.** `ActionInput` is sampled every fixed step. `ActionInputLogEntry` records the tick and the full held state only when it changes, so a replay can re-apply it. Built-in bot inputs are not logged; they are deterministic from the seed. Externally driven AI worms are logged on every call; repeated identical human input creates no entry (change-only logging).

8. **Exclusions for this decision.**
   - **Online:** rooms are duel-only. `createOnlineMatch`, the Lambda and the mock server force `actionMode = false`. See "Online play" below.
   - **Two humans in action mode:** not in the first slice.
   - **Touch devices:** Action is not offered on coarse pointers.
   - **Campaign:** stages never set `actionMode`.

9. **Versioning.** `ENGINE_VERSION` is bumped for any change to shared simulation code. The Lambda rebuilds its engine bundle from the same sources (ADR 0007), and the infra workflow triggers on `src/game/**`, so a bump is required even for action-only changes to shared files.

## Online play

ADR 0003 requires server authority, and this ADR keeps that. The spec's earlier phrase "lockstep-vs-server-authoritative" describes a choice this ADR does not make. Lockstep peer simulation is rejected: float and timing drift between browsers would desync matches without a trusted result.

Online action mode is blocked until a superseding ADR (or an amendment to ADR 0003) defines:

- the continuous input protocol (held state per tick, rate limits, stale-tick rules);
- server-side validation of held input, which the current `validateAction` does not cover;
- the tick-sync policy, since ADR 0007 already records that clients drift from the server between actions.

No online action slice starts before that ADR is accepted.

## Alternatives considered

- **A separate action engine class.** Duplicates projectile, damage, mob and HUD code and breaks the "one physics source" rule in `AGENTS.md`. Rejected.
- **Replacing the duel.** Breaks the shipped product and the online model in ADR 0003. Rejected.
- **Simultaneous turns with short timers.** Still turn-based underneath, so it does not meet "move, aim and fire at any time". Rejected.
- **A build or environment flag.** Requires a separate build to test action mode and cannot show both modes in one session. A user setting keeps both paths in one bundle. Rejected for this decision.
- **Dash or invulnerability frames for evasion.** Adds a second evasion system before jumping has been playtested. Deferred.
- **Client-side real-time with server reconciliation now.** Needs the protocol and tick-sync policy above. Deferred to the online ADR.

## Consequences

- **Easier:** one engine, one physics, projectile, mob, loot and HUD path for both modes. Both modes reuse the same weapon data, but a new weapon does not automatically work in action mode: the action selector accepts only specific weapons today and finite action ammo is seeded explicitly, so a new weapon can require action-specific selection and ammo changes.
- **Harder:** `engine.ts` has two loops. Several methods branch on `actionMode`, so tests must cover both paths and every duel change needs an action check.
- **Accepted cost:** action matches cannot be verified on the server. Acceptable while online action is excluded.
- **Accepted cost:** the CPU controller is a per-worm decision loop, which costs more than per-turn planning. Its work is bounded by a fixed decision cadence.
- **Flag-off parity pinned:** `tests/unit/duelGolden.test.ts` drives a seeded duel with scripted inputs and pins its final-state hash in CI. The hash was recorded from main (`4044498`, the shipped action mode) before further engine changes on this branch; the pre-action commit (`e3f6126`) hashes differently because duel behaviour legitimately changed after it (mob connectivity repair, #518). Regenerate the hash only with a deliberate duel change.

## Open questions (not decided here)

- Loot table shape: kinds, spawn counts and blast reactions. The current code has ammo, mine, secret and vest plate kinds; the schema is not settled.
- Respawn timing: `ACTION.respawnDelay` is provisional.
- Timer tie-break: the code ends a timed match by kills, then remaining HP. Confirm before playtesting.
- Mobile controls: action is desktop-only in the first slice.
- Free-for-all presentation: the roster shape exists in the engine (one bot per team); whether and how the setup UI offers it is undecided.

## Implementation slices

Each slice is one issue and one PR. Slices 1-6 have landed (#520, with the #508/#511 audit follow-up in #521):

1. `actionMode` plumbing: `MatchConfig` and settings, UI selector, off by default, `ENGINE_VERSION` and Lambda sync. (#515)
2. Continuous engine loop: per-worm input, cooldown, ammo, lives, 360 mouse aim, concurrent projectiles, camera bias. (#516, rope #517)
3. Parachute respawn and end conditions (last standing, timer). (#512)
4. Continuous CPU: chase, shoot, jump, retreat, reusing `simulateShot` and line-of-sight checks. (#508)
5. Action HUD variant and desktop input wiring. (#510)
6. Soak and replay-equality tests for the continuous input log. (#511)

The golden duel parity test landed first on the branch that changed the action roster (decision 3), before that engine change.
