# 0012. Per-map sea level with a drained cavern band

- **Status:** Accepted
- **Date:** 2026-11-30
- **Supersedes:** none

## Context

The arena is 3840x2160 but `WATER_Y = 668` is a single global constant, so only
the top ~25% is playable land and everything below is water by construction.
The old cave pass carved circles at 75-95% of world height, deep inside the
drowned zone where the mask is always empty: pure no-op code. Map choice is
cosmetic and the subsoil is wasted. The CPU plan (deeper decision-making,
exploration) needs reachable underground space, and per-map water makes each
map strategically different.

## Decision

Water level becomes data: `WATER_BY_MAP` in `config.ts` with `waterYFor(map)`.
Island keeps 668 so existing seeds, fixtures and replays stay pixel-stable;
mesa, desert, arctic and canyon drain progressively deeper. `Terrain` stores
its own `waterY`, exposes its surface-entry mouth x positions, and carves a
cavern system above the water line for every map except island, which keeps
classic generation. All consumers (terrain mask, painter, renderer, sky, engine
drowning/loot/spawns, AI validity and reachability) read the per-map level from
the terrain instead of the constant.
`WATER_Y` stays exported as the island default for tests and fallbacks.

The caverns are walkable, not pits: two tunnel levels with winding walls and
wider interior halls, reached by sloped open trenches from the surface (no
vertical shafts, no entry falls). Ramps are gentle enough to stroll down, and
tunnels tall enough to walk and hop in.

## Alternatives considered

- **One lower global water line** — same 52-site refactor, but every map
  changes at once and all island fixtures break. Rejected.
- **Caverns below the water line with swimming** — a new locomotion system,
  camera, drowning and AI-reachability rewrite. Rejected; out of scope.
- **Caverns on island too** — changes classic-map masks and breaks recorded
  replays. Rejected; island is the stable competitive map.

## Consequences

Map choice becomes strategic (canyon has deep walls and caverns, island stays
classic). Cavern shafts are public data so the future exploration scorer can
target them. Per-map tuning lives in one table. Cost: initial water values are
judgment calls and will need playtesting; any future map needs a water entry.

## Accepted limits (review 2026-11-30)

Non-island generation changed the simulation rules, so `ENGINE_VERSION` was
bumped to 5. Online action submission, replay, get, join and forfeit reject a
match recorded under another engine version with HTTP 409 instead of
reconstructing or advancing it under different geometry; the client also blocks
display and submission when the match version differs. Existing v4 matches stay
archived but cannot be resumed. Engine deploys are forward-only while matches
of the current version exist: rolling back the Lambda to v4 cannot protect v5
records already in the store. Island generation is untouched and stays the
stable, replay-safe map. The infra deploy workflow also triggers on
`src/game/**` and `src/content/**` because the Lambda rebuilds its engine bundle
from those sources. Follow-up (#386) covers a general replay-schema version.

Sea levels clamp into small worlds (`clampWaterY`): the `?mapSize=1` debug
arena keeps visible water instead of drowning the map off-screen.

## Revision 2026-12-07 (ENGINE_VERSION 6)

- The cavern pass now keeps `CRUST_MIN` (48 px) of solid ground between the
  surface and any tunnel or hall roof. Tunnel radius is 24-32 px so a 36 px mob
  body and a projectile arc fit, the cave band sways with the map depth, and
  every cut stays 60 px above the water line (`CAVE_BY_MAP`).
- Arctic and mesa have a single wide level each: two full-height tunnels did
  not fit between the crust and their seas.
- The surface silhouette is averaged over five taps on every map, island
  included, and the mask starts at the rounded 4 px row instead of the floor.
  This supersedes the "island generation is untouched" limit above: island
  geometry changed with v6. `tests/unit/subsoil.test.ts` pins island mask
  hashes as a regression guard, and v5 online matches still return 409.
- Create and join require the client's `ENGINE_VERSION`. Deploy the Lambda
  before the frontend on a rules bump: an old Lambda ignores the field, while
  the new Lambda rejects clients that do not send it.
- The production frontend build is gated on `GET /health` reporting the same
  `ENGINE_VERSION` as the bundle (`scripts/check-deployed-rules.mjs`, wired in
  `vercel.json`). It waits up to 10 minutes for the infra deploy, then fails the
  Vercel build instead of promoting a client the Lambda would 409; rebump by
  redeploying the frontend once the "Deploy infra" workflow is green. Previews
  and local builds skip the gate.
- v7 (#420) makes tunnel radius, dug edges and ramp paths organic; the same
  replay rules apply.
- v8 (#425) spawns whole teams on cavern floors in 3-4 team matches: a lottery
  picks one team at 3 and one or two at 4, at least `CAVE_TEAM_GAP` apart, with
  cavern mobs `CAVE_MOB_GAP` away from them and mobs not targeting a cave team
  before its first turn. Two-team matches never spawn underground. Worm
  positions shift, so older replays return 409.
- v9 (#430) gives mobs an alarm level: proximity to a worm they can see and
  walk to, muzzle and blast noise in line of sight, retaliation when hit, and
  fear at low HP that makes them flee. Alarm decays and draws no RNG, so seeded
  streams keep their draws, but mob movement changes: older replays return 409.
- v10 adds the Highlands map: a tall, steep surface over two narrow winding
  levels. Existing seeds generate identically, but a Lambda that does not know
  the map would replay it as island, so the version is bumped and the usual
  deploy order applies (Lambda first, then the frontend).
