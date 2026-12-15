import {
  AI,
  AIM,
  BOUNCE,
  GRAVITY,
  JUMP_REACH,
  MOB_JUMP_REACH,
  MOB,
  PREVIEW_SECONDS,
  PROJECTILE_GRAVITY,
  RETREAT_SECONDS,
  ROPE,
  SHOTGUN,
  WATER_Y,
  WEAPON_ORDER,
  WEAPONS,
  WIND_ACCEL,
  WIND_FACTOR,
  WORM,
  WORLD_W,
  profileWeights,
} from './config';
import type { CpuProfileWeights } from './config';
import type { CpuProfile, WeaponId } from './types';

/** The slice of Terrain a ballistic simulation needs. */
export interface ShotTerrain {
  isSolid(x: number, y: number): boolean;
  /** Sea level for the map; validity and bounds derive from it. */
  waterY: number;
}

/** The slice of Terrain a movement plan needs. */
export interface AiTerrain extends ShotTerrain {
  groundY(x: number, fromY: number, maxDown?: number): number | null;
}

export interface ShotPlan {
  angle: number;
  power: number;
}

export interface AiWorm {
  id: string;
  /** Real teams are >= 0; -1 marks a blast-only pseudo-target (e.g. a mob). */
  teamId: number;
  x: number;
  y: number;
  /** Current HP; optional for callers that don't carry it. */
  hp?: number;
}

/** Mobs are direct-hit targets for shotgun pellets; other projectiles pass through them. */
export function simBodies(worms: AiWorm[], shooter: AiWorm, weapon?: WeaponId): AiWorm[] {
  return worms.filter((w) => w.id !== shooter.id && (w.teamId >= 0 || (weapon === 'shotgun' && w.teamId === -1)));
}

/** What the CPU decided to do this turn. Rope, pickup and explore arrive in later branches. */
export type AiActionKind = 'attack' | 'rope' | 'pickup' | 'explore';

export interface AiTurnPlan {
  kind: AiActionKind;
  weapon: WeaponId;
  /** Where the worm should stand before firing. */
  fireX: number;
  fireY: number;
  angle: number;
  power: number;
  /** Where the worm should walk once the shot is away. */
  retreatX: number;
}

export interface AiTurnInput {
  terrain: AiTerrain;
  worm: AiWorm;
  /** Alive worms only, including the actor. */
  worms: AiWorm[];
  /** Live mobs beyond melee range: shotgun collision blockers. */
  mobBlockers?: AiWorm[];
  /** Hidden enemy worms: collision bodies only, never targets (#491). */
  wormBlockers?: AiWorm[];
  ammo: Record<WeaponId, number>;
  wind: number;
  timeLeft: number;
  difficulty: { angleError: number; powerError: number };
  rng: () => number;
  /** Recent hurt position on our team; null when no revenge is active. */
  revengeFocus?: { x: number; y: number } | null;
  mines?: { x: number; y: number }[];
  /** Collectable crates on the map; mines are never scored as pickups. */
  pickups?: Array<{ x: number; y: number; kind: 'ammo' | 'secret' }>;
  /** Novel-ground entries (shaft mouths); the subsoil the CPU should look at. */
  exploreTargets?: Array<{ x: number; y: number }>;
  /** CPU temperament; defaults to textbook. */
  profile?: CpuProfile;
  /** Filled with the projectile simulations planning consumed, when provided. */
  report?: { sims: number };
}

interface SimResult<TBody = { x: number; y: number; teamId?: number }> {
  x: number;
  y: number;
  valid: boolean;
  /** The first collidable body on the path, mobs before worms like the engine. */
  hit?: TBody;
}

interface Candidate {
  kind: AiActionKind;
  score: number;
  angle: number;
  power: number;
  retreatX: number;
  /** Friendly-fire fallback that bypassed the veto; final validation may still reject it. */
  vetoed?: boolean;
}

/** Planning cost meter: every projectile simulation takes one unit, planning stops scoring when it runs out. */
interface PlanBudget {
  used: number;
  limit: number;
}

/** False once the budget is spent; planning treats an unrun simulation as a miss. */
function takeSim(budget: PlanBudget): boolean {
  if (budget.used >= budget.limit) return false;
  budget.used += 1;
  return true;
}

/**
 * First body touching a point, mobs before worms. Mirrors the engine's
 * per-substep victim order so simulation and scoring pick the same body.
 */
function hitAt<TBody extends { x: number; y: number; teamId?: number }>(
  bodies: ReadonlyArray<TBody>,
  x: number,
  y: number,
): TBody | undefined {
  const mob = bodies.find((b) => b.teamId === -1 && Math.hypot(b.x - x, b.y - y) < MOB.radius);
  if (mob) return mob;
  return bodies.find((b) =>
    b.teamId !== -1 &&
    Math.hypot(b.x - x, b.y - 13 - y) < 14 + WORM.radius * 0.4,
  );
}

/**
 * First body along a segment, checked at engine-scale (~5 px) substeps with
 * mob-first precedence only within the same substep. The integrator moves in
 * ~25 px steps for fast shells, so endpoint-only attribution can credit a mob
 * the engine would fly past on its way to a worm (or vice versa). Returns the
 * contact point: scoring must run there, not at the frame endpoint past it.
 */
function hitAlong<TBody extends { x: number; y: number; teamId?: number }>(
  bodies: ReadonlyArray<TBody>,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): { body: TBody; x: number; y: number } | undefined {
  const length = Math.hypot(toX - fromX, toY - fromY);
  const steps = Math.max(1, Math.ceil(length / 5));
  for (let i = 1; i <= steps; i += 1) {
    const x = fromX + ((toX - fromX) * i) / steps;
    const y = fromY + ((toY - fromY) * i) / steps;
    const body = hitAt(bodies, x, y);
    if (body) return { body, x, y };
  }
  return undefined;
}

/**
 * Forward-simulate a projectile with the exact combat constants so the AI
 * (and the aim preview) never diverge from the real physics.
 */
export function simulateShot<TBody extends { x: number; y: number; teamId?: number }>(
  terrain: ShotTerrain,
  startX: number,
  startY: number,
  angle: number,
  power: number,
  weapon: WeaponId,
  wind: number,
  fuse: number | null = null,
  bounces = false,
  bodies: ReadonlyArray<TBody> = [],
): SimResult<TBody> {
  const def = WEAPONS[weapon];
  const speed = def.speedMin + (def.speedMax - def.speedMin) * power;

  let x = startX;
  let y = startY;
  let vx = Math.cos(angle) * speed;
  let vy = Math.sin(angle) * speed;
  const dt = 1 / 60;

  for (let t = 0; t < 5; t += dt) {
    if (fuse !== null && t >= fuse) return { x, y, valid: true };
    vy += PROJECTILE_GRAVITY * def.gravityScale * dt;
    vx += wind * def.windScale * WIND_FACTOR * dt;
    const px = x;
    const py = y;
    x += vx * dt;
    y += vy * dt;
    // Match the engine: the first collidable body in the path takes the hit,
    // attributed at engine-scale substeps with mob-first order per substep,
    // and scored at the contact point rather than the frame endpoint.
    const contact = hitAlong(bodies, px, py, x, y);
    if (contact) {
      return { x: contact.x, y: contact.y, valid: contact.y < terrain.waterY - 12, hit: contact.body };
    }
    if (x < 0 || x > WORLD_W || y > terrain.waterY) return { x, y, valid: false };
    if (terrain.isSolid(x, y)) {
      if (!bounces) return { x, y, valid: y < terrain.waterY - 12 };
      if (terrain.isSolid(x - vx * dt, y)) {
        vx = -vx * BOUNCE.x;
      } else if (terrain.isSolid(x, y - vy * dt)) {
        vy = -vy * BOUNCE.y;
      } else {
        vx = -vx * BOUNCE.x;
        vy = -vy * BOUNCE.y;
      }
      x -= vx * dt;
      y -= vy * dt;
    }
    if (def.life !== null && t >= def.life) return { x, y, valid: true };
  }
  return { x, y, valid: false };
}

/**
 * Sample a shot's path for the dotted aim preview. Each point runs the shared
 * integrator up to its own slice of the weapon's horizon, so a fuse-less
 * weapon traces an arc instead of collapsing every dot on its impact point.
 */
export function previewFlight(
  terrain: AiTerrain,
  startX: number,
  startY: number,
  angle: number,
  power: number,
  weapon: WeaponId,
  wind: number,
  steps = 16,
  horizonSeconds?: number,
): Array<{ x: number; y: number }> {
  const def = WEAPONS[weapon];
  const horizon = horizonSeconds ?? def.fuse ?? def.life ?? PREVIEW_SECONDS;
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= steps; i += 1) {
    const point = simulateShot(
      terrain,
      startX,
      startY,
      angle,
      power,
      weapon,
      wind,
      (horizon * i) / steps,
      def.bounces,
    );
    const previous = points[points.length - 1];
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 2) continue;
    points.push({ x: point.x, y: point.y });
  }
  return points;
}

export interface AiShotCheck {
  terrain: AiTerrain;
  shooter: AiWorm;
  worms: AiWorm[];
  /** Live mobs beyond melee range: shotgun blockers, not targeting preferences. */
  mobBlockers?: AiWorm[];
  /** Hidden enemy worms: collision bodies only, never targets (#491). */
  wormBlockers?: AiWorm[];
  weapon: WeaponId;
  angle: number;
  power: number;
  wind: number;
  revengeFocus?: { x: number; y: number } | null;
  retreatX?: number | null;
  /** CPU temperament; defaults to textbook. */
  profile?: CpuProfile;
}

/** Shotgun pellets collide with every live mob; other weapons keep the melee scope. */
function shotgunScope(worms: AiWorm[], blockers: AiWorm[], weapon: WeaponId): AiWorm[] {
  if (weapon !== 'shotgun') return worms;
  return [...worms, ...blockers.filter((b) => !worms.some((w) => w.id === b.id))];
}
/** Shared pellet-volley scoring: simulates each shotgun pellet (or the single shell) and sums damage. */
function scoreVolleyShot(args: {
  terrain: AiTerrain;
  weapon: WeaponId;
  originX: number;
  originY: number;
  angle: number;
  power: number;
  wind: number;
  bodies: AiWorm[];
  shooter: AiWorm;
  scoringWorms: AiWorm[];
  revengeFocus?: { x: number; y: number } | null;
  budget: PlanBudget;
  weights?: CpuProfileWeights;
}): { score: number; allyDamage: number; validPellets: number } {
  const { terrain, weapon, originX, originY, angle, power, wind, bodies, shooter, scoringWorms, budget } = args;
  const { revengeFocus = null, weights = profileWeights() } = args;
  const def = WEAPONS[weapon];
  const spreads = weapon === 'shotgun' ? [0, SHOTGUN.spread] : [0];
  let score = 0;
  let allyDamage = 0;
  let validPellets = 0;
  let scoredPellets = 0;
  let aliveBodies = bodies;
  for (const spread of spreads) {
    if (!takeSim(budget)) continue;
    const impact = simulateShot(
      terrain,
      originX + Math.cos(angle) * 18,
      originY - 14 + Math.sin(angle) * 18,
      angle + spread,
      power,
      weapon,
      wind,
      def.fuse,
      def.bounces,
      aliveBodies,
    );
    if (!impact.valid) continue;
    validPellets += 1;
    // A shotgun pellet is consumed by the body it hits, so only that body
    // scores; terrain hits and explosives keep area scoring.
    const victims = weapon === 'shotgun' && impact.hit ? [impact.hit] : scoringWorms;
    allyDamage += collateral(impact.x, impact.y, weapon, shooter, victims).ally;
    const pelletScore = damageScore(impact.x, impact.y, weapon, shooter, victims, revengeFocus, scoredPellets === 0, scoringWorms, weights);
    if (pelletScore > 0) scoredPellets += 1;
    score += pelletScore;
    // A pellet that kills its blocker opens the path for the next one.
    if (weapon === 'shotgun' && impact.hit && (impact.hit.hp ?? Infinity) <= def.damage) {
      aliveBodies = aliveBodies.filter((b) => b !== impact.hit);
    }
  }
  return { score, allyDamage, validPellets };
}

/** True when the final shot can damage an enemy without breaking the friendly-fire veto. */
export function isUsefulAiShot({
  terrain,
  shooter,
  worms,
  mobBlockers = [],
  wormBlockers = [],
  weapon,
  angle,
  power,
  wind,
  revengeFocus = null,
  retreatX = null,
  profile,
}: AiShotCheck, budget: PlanBudget = { used: 0, limit: AI.planSimBudget }): boolean {
  const def = WEAPONS[weapon];
  const weights = profileWeights(profile);
  if (def.kind === 'utility') return true;
  if (def.kind === 'drop') {
    if (retreatX === null) return false;
    const escapeWorms = dropEscapeWorms(terrain, shooter, worms, retreatX);
    if (!escapeWorms) return false;
    const blast = { x: shooter.x, y: shooter.y - 8 };
    if (AI.friendlyFireVeto && collateral(blast.x, blast.y, weapon, shooter, escapeWorms).ally > AI.friendlyFireTolerance) {
      return false;
    }
    return damageScore(blast.x, blast.y, weapon, shooter, escapeWorms, revengeFocus, true, undefined, weights) > 0;
  }
  const scope = shotgunScope(worms, mobBlockers, weapon);
  const volley = scoreVolleyShot({
    terrain,
    weapon,
    originX: shooter.x,
    originY: shooter.y,
    angle,
    power,
    wind,
    bodies: simBodies([...scope, ...wormBlockers.filter((b) => !scope.some((w) => w.id === b.id))], shooter, weapon),
    shooter,
    scoringWorms: scope,
    revengeFocus,
    budget,
    weights,
  });
  return volley.validPellets > 0 && (!AI.friendlyFireVeto || volley.allyDamage <= AI.friendlyFireTolerance) && volley.score > 0;
}

/**
 * Legacy single-shot solver: best bazooka (angle, power) from a fixed spot.
 * Used as the fallback when the AI cannot walk to its planned position.
 */
export function planAiShot(
  terrain: AiTerrain,
  shooter: AiWorm,
  worms: AiWorm[],
  wind: number,
  difficulty: { angleError: number; powerError: number },
  rng: () => number,
  budget: PlanBudget = { used: 0, limit: AI.planSimBudget },
  profile?: CpuProfile,
  wormBlockers: AiWorm[] = [],
): ShotPlan | null {
  const enemies = worms.filter((w) => w.id !== shooter.id && w.teamId !== shooter.teamId);
  const target = enemies.reduce<AiWorm | null>((nearest, enemy) => {
    if (!nearest) return enemy;
    return Math.hypot(enemy.x - shooter.x, enemy.y - shooter.y) < Math.hypot(nearest.x - shooter.x, nearest.y - shooter.y)
      ? enemy
      : nearest;
  }, null);
  if (!target) return null;
  const wormX = shooter.x;
  const wormY = shooter.y;
  const bodies = simBodies([...worms, ...wormBlockers.filter((b) => !worms.some((w) => w.id === b.id))], shooter);
  const facingLeft = target.x < wormX;
  const base = facingLeft ? -Math.PI : 0;
  // Angles grow from -π (left) to -0.08 (right), so left-facing adds and right-facing subtracts.
  const mirror = facingLeft ? 1 : -1;
  const offsets = [0.22, 0.5, 0.75, 1.0, 1.22, 1.42];
  let best: { score: number; angle: number; power: number } | null = null;

  for (const offset of offsets) {
    for (let power = 0.4; power <= 1.001; power += 0.06) {
      const angle = base + mirror * offset;
      const startX = wormX + Math.cos(angle) * 18;
      const startY = wormY - 14 + Math.sin(angle) * 18;
      if (!takeSim(budget)) continue;
      const result = simulateShot(terrain, startX, startY, angle, power, 'bazooka', wind, null, false, bodies);
      if (!result.valid) continue;
      const coll = collateral(result.x, result.y, 'bazooka', shooter, worms);
      if (AI.friendlyFireVeto && coll.ally > AI.friendlyFireTolerance) continue;
      const score = damageScore(result.x, result.y, 'bazooka', shooter, worms, null, true, undefined, profileWeights(profile));
      if (score <= 0) continue;
      if (!best || score > best.score) best = { score, angle, power };
    }
  }

  if (!best) return null;

  const jitterAngle = (rng() * 2 - 1) * difficulty.angleError;
  const jitterPower = (rng() * 2 - 1) * difficulty.powerError;
  const shot = {
    angle: clampAngle(best.angle + jitterAngle),
    power: Math.min(1, Math.max(0.25, best.power + jitterPower)),
  };
  return isUsefulAiShot({
    terrain,
    shooter,
    worms,
    wormBlockers,
    weapon: 'bazooka',
    angle: shot.angle,
    power: shot.power,
    wind,
    profile,
  }, budget) ? shot : null;
}

/**
 * Plan a whole AI turn: choose the weapon, the spot to fire from and the spot
 * to retreat to. Every weapon is evaluated with the real physics; damage to
 * enemies is weighed against damage to allies and the shooter.
 */
export function planAiTurn(input: AiTurnInput): AiTurnPlan | null {
  const { terrain, worm, worms, ammo, wind, timeLeft, difficulty, rng, revengeFocus = null, mines = [], mobBlockers = [], wormBlockers = [], pickups = [], exploreTargets = [], profile } = input;
  const weights = profileWeights(profile);
  const budget: PlanBudget = { used: 0, limit: AI.planSimBudget };
  const report = () => {
    if (input.report) input.report.sims = budget.used;
  };
  const enemies = worms.filter((w) => w.teamId !== worm.teamId);
  if (enemies.length === 0) {
    // Every enemy hidden (#491): target-independent utilities can still
    // run; with nothing to heal/shield and no target, planning is pointless.
    const hp = worm.hp ?? WORM.maxHp;
    const wantsUtility = hp < WORM.maxHp && WEAPON_ORDER.some((w) => {
      const def = WEAPONS[w];
      return def.kind === 'utility' && def.ammo !== null && ammo[w] > 0 && ((def.heal ?? 0) > 0 || (def.shield ?? 0) > 0);
    });
    if (!wantsUtility) {
      report();
      return null;
    }
  }

  // Do not spend the whole turn walking: leave time to aim and fire.
  const moveBudget = Math.min(5, Math.max(0, timeLeft - 2)) * WORM.walkSpeed;
  // The rope extends the AI's climb beyond a jump.
  const positions = firingPositions(terrain, worm, moveBudget, ROPE.range).filter((p) => !mines.some((m) => Math.hypot(m.x - p.x, m.y - p.y) < 90));

  let best: (Candidate & { weapon: WeaponId; fireX: number; fireY: number }) | null = null;

  const scored: Array<{ attack: number; kind: AiActionKind; weapon: WeaponId; fireX: number; fireY: number; candidate: Candidate }> = [];
  // Utilities are scored last, against the best attack found: their flat
  // heal/shield scores must never outrank a worthwhile shot (#461).
  const orderedWeapons = [
    ...WEAPON_ORDER.filter((w) => WEAPONS[w].kind !== 'utility'),
    ...WEAPON_ORDER.filter((w) => WEAPONS[w].kind === 'utility'),
  ];
  let bestAttackScore = 0;
  for (const weapon of orderedWeapons) {
    const def = WEAPONS[weapon];
    if (def.ammo !== null && ammo[weapon] <= 0) continue;
    for (const pos of positions) {
      let candidate: Candidate | null = null;
    if (def.kind === 'utility') {
      // Utility only makes sense in place and only when no worthwhile attack
      // exists: heal if badly wounded, shield if merely damaged. At full HP
      // with no attack in range the CPU must advance instead of shielding
      // in place and ending the turn (#461).
      const noWorthwhileAttack = bestAttackScore < AI.pickupDamageThreshold;
      const needHeal = noWorthwhileAttack && (worm.hp ?? WORM.maxHp) < WORM.maxHp * 0.5 && (def.heal ?? 0) > 0;
      const needShield = noWorthwhileAttack && (worm.hp ?? WORM.maxHp) < WORM.maxHp && (def.shield ?? 0) > 0;
      if (needHeal || needShield) {
        candidate = {
          kind: 'attack',
          score: needHeal ? 60 : 30,
          angle: (enemies[0]?.x ?? pos.x) < pos.x ? mirrorAngle(-0.5) : -0.5,
          power: 0.5,
          retreatX: pos.x,
        };
      }
    } else if (enemies.length === 0) {
      candidate = null;
    } else {
      candidate =
        def.kind === 'drop'
          ? planDrop(terrain, weapon, pos, worm, worms, enemies, revengeFocus, weights)
          : planProjectile(terrain, weapon, pos, worm, worms, enemies, wind, revengeFocus, [...mobBlockers, ...wormBlockers.filter((b) => !mobBlockers.some((m) => m.id === b.id))], budget, weights);
    }
      if (!candidate) continue;
      // Prefer a short walk when two plans do the same damage.
      candidate.score -= (Math.abs(pos.x - worm.x) / WORM.walkSpeed) * 0.4;
      // A rope ascent costs time and can fail: only take one when it unlocks better damage.
      const kind: AiActionKind = needsRope(worm.y, pos.y) ? 'rope' : 'attack';
      if (kind === 'rope') candidate.score -= weights.ropeAscentCost;
      // Vetoed fallbacks stay selectable but must not suppress utilities:
      // final validation rejects them, so counting them would lose the heal.
      if (def.kind !== 'utility' && !candidate.vetoed) bestAttackScore = Math.max(bestAttackScore, candidate.score);
      scored.push({ attack: candidate.score, kind, weapon, fireX: pos.x, fireY: pos.y, candidate });
    }
  }

  // Crates and novel ground only divert the CPU when no good shot exists; a real hit always wins.
  const detour = scored.length > 0 && Math.max(...scored.map((s) => s.attack)) < AI.pickupDamageThreshold;
  // Cover is positional, not per-weapon: score each firing spot once.
  const coverCache = new Map<number, number>();
  const coverAt = (x: number, y: number): number => {
    const hit = coverCache.get(x);
    if (hit !== undefined) return hit;
    const value = coverBonus(terrain, { x, y }, enemies, mobBlockers, weights);
    coverCache.set(x, value);
    return value;
  };
  for (const s of scored) {
    let score = s.attack + coverAt(s.fireX, s.fireY);
    let kind = s.kind;
    if (detour) {
      const loot = pickupValue(terrain, worm, { x: s.fireX, y: s.fireY }, pickups, weights.pickupScale);
      const novel = exploreValue(terrain, worm, { x: s.fireX, y: s.fireY }, exploreTargets, weights.exploreScale);
      if (loot + novel > 0) {
        score += loot + novel;
        kind = loot >= novel ? 'pickup' : 'explore';
      }
    }
    if (!best || score > best.score) {
      best = { ...s.candidate, score, kind, weapon: s.weapon, fireX: s.fireX, fireY: s.fireY };
    }
  }

  if (!best) {
    report();
    return null;
  }

  // Drops are placed, not aimed: error jitter would move a shot that has no direction.
  const isDrop = WEAPONS[best.weapon].kind === 'drop';
  const jitterAngle = isDrop ? 0 : (rng() * 2 - 1) * difficulty.angleError;
  const jitterPower = isDrop ? 0 : (rng() * 2 - 1) * difficulty.powerError;

  const plan: AiTurnPlan = {
    kind: best.kind,
    weapon: best.weapon,
    fireX: best.fireX,
    fireY: best.fireY,
    angle: clampAngle(best.angle + jitterAngle),
    power: Math.min(1, Math.max(0.25, best.power + jitterPower)),
    retreatX: best.retreatX,
  };
  if (WEAPONS[plan.weapon].kind === 'utility') {
    report();
    return plan;
  }
  const firingWorm = { ...worm, x: plan.fireX, y: plan.fireY };
  const scoringWorms = worms.map((w) => w.id === worm.id ? firingWorm : w);
  const useful = isUsefulAiShot({
    terrain,
    shooter: firingWorm,
    worms: scoringWorms,
    mobBlockers,
    weapon: plan.weapon,
    angle: plan.angle,
    power: plan.power,
    wind,
    revengeFocus,
    retreatX: plan.retreatX,
    profile,
  }, budget);
  report();
  return useful ? plan : null;
}

export interface RopeClimbPlan {
  angle: number;
  anchorX: number;
  anchorY: number;
  length: number;
}

/** True when the firing spot sits above jump reach and needs a rope ascent. */
export function needsRope(fromY: number, toY: number): boolean {
  return fromY - toY > JUMP_REACH;
}

/**
 * Shared proximity falloff: items near the firing spot score when the walk
 * there is legal, so the CPU never dives into water or through walls for one.
 */
function proximityBonus(
  terrain: AiTerrain,
  from: { x: number; y: number },
  pos: { x: number; y: number },
  items: Array<{ x: number; y: number; worth: number }>,
  radius: number,
): number {
  if (items.length === 0) return 0;
  if (!walkablePath(terrain, from, pos.x)) return 0;
  let value = 0;
  for (const item of items) {
    const d = Math.hypot(item.x - pos.x, item.y - pos.y);
    if (d >= radius) continue;
    // Reachable firing spot is not enough: the target itself can sit past a
    // gap, so the worm would never walk close enough to reach it.
    if (!walkablePath(terrain, pos, item.x)) continue;
    value += item.worth * (1 - d / radius);
  }
  return value;
}

/**
 * Crate value of firing from `pos`: near ammo/secrets the worm grabs on the
 * way in. Only walkable spots count.
 */
export function pickupValue(
  terrain: AiTerrain,
  from: { x: number; y: number },
  pos: { x: number; y: number },
  pickups: Array<{ x: number; y: number; kind: 'ammo' | 'secret' }>,
  scale = 1,
): number {
  return proximityBonus(
    terrain,
    from,
    pos,
    pickups.map((p) => ({ x: p.x, y: p.y, worth: (p.kind === 'secret' ? AI.pickupSecretValue : AI.pickupAmmoValue) * scale })),
    AI.pickupRadius,
  );
}

/**
 * Novel-ground value of firing from `pos`: near a shaft mouth the worm is
 * positioned to descend next turn. Same weak-shot gating as pickups.
 */
export function exploreValue(
  terrain: AiTerrain,
  from: { x: number; y: number },
  pos: { x: number; y: number },
  targets: Array<{ x: number; y: number }>,
  scale = 1,
): number {
  return proximityBonus(
    terrain,
    from,
    pos,
    targets.map((t) => ({ x: t.x, y: t.y, worth: AI.exploreMouthValue * scale })),
    AI.exploreRadius,
  );
}

/**
 * Pick an aim angle whose ray hits terrain above `targetY`, so the CPU can
 * rope over a ledge that is higher than a jump.
 */
export function planRopeClimb(
  terrain: AiTerrain,
  worm: AiWorm,
  targetX: number,
  targetY: number,
  range = ROPE.range,
): RopeClimbPlan | null {
  const originY = worm.y - 14;
  const facingRight = targetX >= worm.x;
  const base = facingRight ? 0 : -Math.PI;
  const mirror = facingRight ? -1 : 1;
  let best: (RopeClimbPlan & { score: number }) | null = null;

  for (let offset = 0.25; offset <= 1.45; offset += 0.05) {
    const angle = clampAngle(base + mirror * offset);
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    for (let distance = 12; distance <= range; distance += 4) {
      const x = worm.x + dirX * distance;
      const y = originY + dirY * distance;
      if (!terrain.isSolid(x, y)) continue;
      // The anchor must sit above the landing surface and above the worm.
      if (y > targetY - 20 || y > worm.y - 30) break;
      const score = Math.abs(x - targetX) + Math.max(0, targetY - 20 - y) * 0.15;
      if (!best || score < best.score) {
        best = { angle, anchorX: x, anchorY: y, length: distance, score };
      }
      break;
    }
  }

  return best
    ? { angle: best.angle, anchorX: best.anchorX, anchorY: best.anchorY, length: best.length }
    : null;
}

export function firingPositions(
  terrain: AiTerrain,
  worm: AiWorm,
  budget: number,
  maxClimb = JUMP_REACH,
): Array<{ x: number; y: number }> {
  const xs = new Set<number>([worm.x]);
  for (let offset = 50; offset <= budget + 50; offset += 50) {
    xs.add(worm.x - offset);
    xs.add(worm.x + offset);
  }

  const positions: Array<{ x: number; y: number }> = [];
  // Start above the highest pixel the worm can climb; a column that is already
  // solid there is a cliff beyond reach.
  const scanTop = Math.max(0, worm.y - maxClimb - 12);
  for (const rawX of xs) {
    if (rawX < 20 || rawX > WORLD_W - 20) continue;
    const x = Math.round(rawX / 4) * 4;
    const top = terrain.groundY(x, scanTop, terrain.waterY - scanTop);
    if (top === null || top > terrain.waterY - 30) continue;
    // A shelf above the worm is not the ground it walks on; keep the surface
    // below its feet when the column at the top is an overhang.
    let ground = top;
    if (top < worm.y - 8) {
      const under = terrain.groundY(x, worm.y - 18, terrain.waterY - (worm.y - 18));
      if (under !== null && under >= worm.y - 8 && under <= terrain.waterY - 30) ground = under;
    }
    // Walkable ground only: no water, no cliff above reach, no damaging drop.
    if (worm.y - ground > maxClimb || ground - worm.y > WORM.fallSafePx) continue;
    positions.push({ x, y: ground });
  }
  return positions.sort((a, b) => Math.abs(a.x - worm.x) - Math.abs(b.x - worm.x));
}

function planProjectile(
  terrain: AiTerrain,
  weapon: WeaponId,
  pos: { x: number; y: number },
  worm: AiWorm,
  worms: AiWorm[],
  enemies: AiWorm[],
  wind: number,
  revengeFocus: { x: number; y: number } | null = null,
  blockers: AiWorm[] = [],
  budget: PlanBudget = { used: 0, limit: AI.planSimBudget },
  weights: CpuProfileWeights = profileWeights(),
): Candidate | null {
  const target = enemies.reduce((nearest, enemy) => {
    const d = Math.hypot(enemy.x - pos.x, enemy.y - pos.y);
    return d < nearest.d ? { enemy, d } : nearest;
  }, { enemy: enemies[0], d: Infinity }).enemy;
  const facingLeft = target.x < pos.x;
  const base = facingLeft ? -Math.PI : 0;
  // Angles grow from -π (left) to -0.08 (right), so left-facing adds and right-facing subtracts.
  const mirror = facingLeft ? 1 : -1;
  const offsets = weapon === 'shotgun'
    ? [0.08, 0.14, 0.22, 0.5, 0.75, 1.0, 1.22, 1.42]
    : [0.22, 0.5, 0.75, 1.0, 1.22, 1.42];
  const retreatX = chooseRetreat(terrain, pos, enemies, null, 0, RETREAT_SECONDS) ?? pos.x;
  const scope = shotgunScope(worms, blockers, weapon);
  const bodies = simBodies([...scope, ...blockers.filter((b) => !scope.some((w) => w.id === b.id))], worm, weapon);
  const firingWorm = { ...worm, x: pos.x, y: pos.y };
  const scoringWorms = scope.map((w) => w.id === worm.id ? firingWorm : w);
  let best: Candidate | null = null;
  const evaluateShot = (angle: number, power: number, allowFriendlyFire: boolean): number | null => {
    const volley = scoreVolleyShot({
      terrain,
      weapon,
      originX: pos.x,
      originY: pos.y,
      angle,
      power,
      wind,
      bodies,
      shooter: firingWorm,
      scoringWorms,
      revengeFocus,
      budget,
      weights,
    });
    if (volley.validPellets === 0 || (!allowFriendlyFire && AI.friendlyFireVeto && volley.allyDamage > AI.friendlyFireTolerance)) {
      return null;
    }
    return volley.score > 0 ? volley.score : null;
  };

  for (const offset of offsets) {
    const angle = clampAngle(base + mirror * offset);
    const powers = weapon === 'shotgun' ? [1] : range(0.4, 1, 0.06);
    for (const power of powers) {
      const score = evaluateShot(angle, power, false);
      if (score === null) continue;
      if (!best || score > best.score) {
        best = { kind: 'attack', score, angle, power, retreatX };
      }
    }
  }
  // Fallback: if every candidate was vetoed, take the least harmful shot.
  if (!best) {
    for (const offset of offsets) {
      const angle = clampAngle(base + mirror * offset);
      const powers = weapon === 'shotgun' ? [1] : range(0.4, 1, 0.06);
      for (const power of powers) {
        const score = evaluateShot(angle, power, true);
        if (score === null) continue;
        if (!best || score > best.score) {
          best = { kind: 'attack', score, angle, power, retreatX, vetoed: true };
        }
      }
    }
  }
  return best;
}

function planDrop(
  terrain: AiTerrain,
  weapon: WeaponId,
  pos: { x: number; y: number },
  worm: AiWorm,
  worms: AiWorm[],
  enemies: AiWorm[],
  revengeFocus: { x: number; y: number } | null = null,
  weights: CpuProfileWeights = profileWeights(),
): Candidate | null {
  const def = WEAPONS[weapon];
  const blast = { x: pos.x, y: pos.y - 8 };
  const safety = def.radius + WORM.radius + 6;
  const retreatX = chooseRetreat(terrain, pos, enemies, blast, safety, def.fuse ?? RETREAT_SECONDS);
  // Never plant a drop without a way out of its own blast.
  if (retreatX === null) return null;
  const firingWorm = { ...worm, x: pos.x, y: pos.y };
  const scoringWorms = dropEscapeWorms(terrain, firingWorm, worms, retreatX);
  if (!scoringWorms) return null;
  const coll = collateral(blast.x, blast.y, weapon, firingWorm, scoringWorms);
  if (AI.friendlyFireVeto && coll.ally > AI.friendlyFireTolerance) return null;
  const target = enemies.reduce((nearest, enemy) => {
    const d = Math.hypot(enemy.x - pos.x, enemy.y - pos.y);
    return d < nearest.d ? { enemy, d } : nearest;
  }, { enemy: enemies[0], d: Infinity }).enemy;
  const score = damageScore(blast.x, blast.y, weapon, firingWorm, scoringWorms, revengeFocus, true, undefined, weights);
  if (score <= 0) return null;
  return {
    kind: 'attack',
    score,
    // Drops ignore the angle in flight, but the worm and its weapon should face the enemy.
    angle: target.x < pos.x ? mirrorAngle(-0.5) : -0.5,
    power: 0.5,
    retreatX,
  };
}

/** Score drop self-damage where the validated escape leaves the shooter. */
function dropEscapeWorms(
  terrain: AiTerrain,
  shooter: AiWorm,
  worms: AiWorm[],
  retreatX: number,
): AiWorm[] | null {
  const retreatY = terrain.groundY(retreatX, shooter.y - 80, 200);
  if (retreatY === null || retreatY > terrain.waterY - 30 || Math.abs(retreatY - shooter.y) > 120) return null;
  return worms.map((w) => w.id === shooter.id ? { ...w, x: retreatX, y: retreatY } : w);
}

/** Ally/self damage a shot would deal (for friendly-fire veto). */
function collateral(x: number, y: number, weapon: WeaponId, shooter: AiWorm, worms: AiWorm[]): { ally: number; self: number } {
  const def = WEAPONS[weapon];
  const reach = def.radius + WORM.radius;
  let ally = 0;
  let self = 0;
  for (const w of worms) {
    const distance = blastDist(w, x, y);
    const amount =
      weapon === 'shotgun'
        ? distance < (w.teamId === -1 ? MOB.radius : 14 + WORM.radius * 0.4)
          ? def.damage
          : 0
        : distance <= reach
          ? def.damage * Math.max(0.22, 1 - distance / reach)
          : 0;
    if (amount <= 0) continue;
    if (w.id === shooter.id) self += amount;
    else if (w.teamId === shooter.teamId) ally += amount;
  }
  return { ally, self };
}

/** Blast distance to a target: mobs use their center, worms their chest (mirrors blast()). */
function blastDist(w: AiWorm, x: number, y: number): number {
  return w.teamId === -1 ? Math.hypot(w.x - x, w.y - y) : Math.hypot(w.x - x, w.y - 13 - y);
}

/** Blast reach for a target: mobs check against the bare radius (mirrors blast()). */
function blastReach(w: AiWorm, radius: number): number {
  return w.teamId === -1 ? radius : radius + WORM.radius;
}

/** Damage to enemies minus a penalty for friendly and self damage. */
function damageScore(
  x: number,
  y: number,
  weapon: WeaponId,
  shooter: AiWorm,
  worms: AiWorm[],
  revengeFocus: { x: number; y: number } | null = null,
  includeBonuses = true,
  contextWorms?: AiWorm[],
  weights: CpuProfileWeights = profileWeights(),
): number {
  const def = WEAPONS[weapon];
  let enemy = 0;
  let ally = 0;
  let self = 0;

  // Bonus context stays wide (who is a threat, who to focus) even when only
  // one body takes damage, e.g. a shotgun pellet consumed by its hit.
  const scope = contextWorms ?? worms;
  const enemies = scope.filter((w) => w.teamId !== shooter.teamId);
  // Focus fire: prefer the lowest-HP enemy when HP is known.
  let focusTarget: AiWorm | null = null;
  if (enemies.some((w) => typeof w.hp === 'number')) {
    focusTarget = enemies.reduce<AiWorm | null>((acc, w) => {
      if (acc === null) return w;
      return (w.hp ?? Infinity) < (acc.hp ?? Infinity) ? w : acc;
    }, null);
  } else {
    // Fallback: nearest enemy to impact.
    let nearestDist = Infinity;
    for (const w of enemies) {
      const d = blastDist(w, x, y);
      if (d < nearestDist) { nearestDist = d; focusTarget = w; }
    }
  }
  let nearestEnemy: AiWorm | null = focusTarget;
  let nearestDist = focusTarget ? blastDist(focusTarget, x, y) : Infinity;

  const allies = scope.filter((w) => w.teamId === shooter.teamId);

  for (const w of worms) {
    const distance = blastDist(w, x, y);
    const reach = blastReach(w, def.radius);
    const amount =
      weapon === 'shotgun'
        ? distance < (w.teamId === -1 ? MOB.radius : 14 + WORM.radius * 0.4)
          ? def.damage
          : 0
        : distance <= reach
          ? def.damage * Math.max(0.22, 1 - distance / reach)
          : 0;
    if (amount <= 0) continue;
    if (w.teamId !== shooter.teamId) enemy += amount;
    else if (w.id === shooter.id) self += amount;
    else ally += amount;
  }
  if (enemy <= 0) return 0;

  let score = enemy - ally * 0.9 - self * 0.85;

  // Focus fire bonus: reward landing on the nearest enemy (concentrate damage).
  if (includeBonuses && nearestEnemy && nearestDist <= blastReach(nearestEnemy, def.radius)) score += AI.focusFireBonus;

  // Threat bonus: reward hitting an enemy that can reach our worms.
  if (includeBonuses && allies.length > 0) {
    for (const w of enemies) {
      const toAlly = Math.min(...allies.map((a) => Math.hypot(w.x - a.x, w.y - a.y)));
      if (toAlly <= AI.threatRadius && blastDist(w, x, y) <= blastReach(w, def.radius)) {
        score += weights.threatBonus;
        break;
      }
    }
  }

  // Revenge bonus: bias toward the position where an ally was hurt.
  if (includeBonuses && revengeFocus) {
    const d = Math.hypot(x - revengeFocus.x, y - revengeFocus.y);
    const r = 260;
    if (d <= r) score += weights.revengeBonus * (1 - d / r);
  }

  return score;
}

/**
 * Best walkable spot within the window, away from the enemy and (when given)
 * outside a blast. Returns null when no spot satisfies the blast constraint.
 */
export function chooseRetreat(
  terrain: AiTerrain,
  from: { x: number; y: number },
  enemies: AiWorm[],
  blast: { x: number; y: number } | null,
  minBlastDistance: number,
  seconds: number,
): number | null {
  const reach = Math.max(0, seconds) * WORM.walkSpeed;
  let bestX: number | null = null;
  let bestScore = -Infinity;

  for (let offset = -reach; offset <= reach; offset += 24) {
    const x = Math.round(Math.min(WORLD_W - 20, Math.max(20, from.x + offset)) / 4) * 4;
    const ground = terrain.groundY(x, from.y - 80, 200);
    if (ground === null || ground > terrain.waterY - 30 || Math.abs(ground - from.y) > 120) continue;

    const blastDistance = blast ? Math.hypot(x - blast.x, ground - 13 - blast.y) : Infinity;
    if (blastDistance < minBlastDistance) continue;
    if (!walkablePath(terrain, from, x)) continue;

    const enemyDistance = enemies.length
      ? Math.min(...enemies.map((e) => Math.hypot(x - e.x, ground - 13 - e.y)))
      : 0;
    const highGround = (terrain.waterY - ground) * 0.06;
    const score = Math.min(enemyDistance, 420) + (blast ? Math.min(blastDistance, 320) * 0.5 : 0) + highGround;

    if (score > bestScore) {
      bestScore = score;
      bestX = x;
    }
  }

  return bestX;
}

/**
 * True when the worm can walk from `from` to `toX` without hitting a wall or
 * dropping into water. Checks the body height the engine walks at.
 */
/** True when rock intersects the segment: no line of fire or sight. 4px sampling matches the terrain mask. */
export function segmentBlocked(terrain: ShotTerrain, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return false;
  // No step cap: a cap spaces samples beyond 4px on long segments and lets
  // narrow rock slip between them. isSolid is a mask lookup; the cost is
  // one lookup per 4px of segment.
  const steps = Math.max(1, Math.ceil(dist / 4));
  for (let i = 1; i < steps; i += 1) {
    if (terrain.isSolid(ax + (dx * i) / steps, ay + (dy * i) / steps)) return true;
  }
  return false;
}

/** Full body column above a floor clear of rock, feet through head (dy=MOB.radius included). */
function columnClearAt(terrain: AiTerrain, x: number, floor: number): boolean {
  for (let dy = 4; dy <= MOB.radius; dy += 4) {
    if (terrain.isSolid(x, floor - dy)) return false;
  }
  return !terrain.isSolid(x, floor - MOB.radius);
}

/**
 * Mob walkability to a pose: mirrors walkMob (steps up to MOB.maxGroundStep,
 * jumps up to the jump reach, drops of any height, headroom for the body,
 * never into water) and requires the reached surface to meet the pose height.
 * A walkable column under an elevated pose is not a refuge.
 */
export function mobReachable(terrain: AiTerrain, from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  const dir = Math.sign(to.x - from.x);
  let ground = terrain.groundY(from.x, Math.max(0, from.y - MOB.groundProbe), MOB.supportRange);
  if (ground === null) return false;
  let x = from.x;
  let y = from.y;
  while (dir !== 0 && (dir > 0 ? x < to.x : x > to.x)) {
    const prevX = x;
    x = dir > 0 ? Math.min(x + 4, to.x) : Math.max(x - 4, to.x);
    // Like walkMob: a scan starting inside ceiling rock rescans from the
    // mob's own open level instead of mistaking the roof for the floor.
    const scanStart = Math.max(0, y - MOB.groundProbe - MOB.maxGroundStep);
    let next = terrain.isSolid(x, scanStart)
      ? terrain.groundY(x, y, MOB.supportRange + MOB.maxGroundStep)
      : terrain.groundY(x, scanStart, MOB.supportRange + MOB.maxGroundStep);
    if (next === null) {
      // Cliff drop: walkMob steps off and falls to the floor below (#477).
      next = terrain.groundY(x, y, terrain.waterY - y);
    }
    if (next === null || next > terrain.waterY - 30) return false;
    // Drops of any height are fallable; a single-step rise must be walkable
    // or within mount reach (a taller face cannot be mounted, #479/#480).
    if (ground - next > MOB_JUMP_REACH) return false;
    if (ground - next > MOB.maxGroundStep) {
      // Jump step: the takeoff column must stay clear up to the height the
      // body reaches while rising along the face (its lowest side sample
      // just clearing the ledge top), or a ceiling bonk makes it impossible
      // (#479 review). Destination headroom below is checked separately.
      const clearanceTop = next - MOB.radius * 1.6;
      for (let yy = ground - 4; yy >= clearanceTop; yy -= 4) {
        if (terrain.isSolid(prevX, yy)) return false;
      }
    }
    if (next > ground && !columnClearAt(terrain, x, ground)) return false;
    if (!columnClearAt(terrain, x, next)) return false;
    y = next - MOB.radius;
    ground = next;
  }
  return Math.abs(ground - to.y) <= MOB.maxGroundStep;
}

/**
 * Body samples for a mob in flight (#487): the head sample (center minus
 * radius-10) and the center. Side samples are deliberately excluded — a
 * mob legitimately stands or rises beside a face with its sprite edge over
 * the rock (trench pinches), and tunnel traversal is judged by the center
 * corridor. A feet sample is likewise excluded: arcs legitimately skim
 * slope floors on descent (the landing check, not a mid-flight sample,
 * governs floor contact), and a center-crossing of any slab is still
 * caught by the center sample a few substeps later. The 10px penetration
 * allowance past the head sample is the pinch squeeze the walking skim
 * already accepts (worm-sized corridors narrower than the mob sprite);
 * what must never happen is the head or center crossing solid terrain
 * deeper than that allowance — which is how planned jumps flew through
 * cave roofs when only the center point was validated, and how
 * head-first arcs clipped ceilings the center had cleared by less than
 * the sprite radius. (Measured: stricter head/feet samples disconnect
 * generated pinch routes in the every-map soak.)
 */
export function mobBodyClear(terrain: ShotTerrain, x: number, y: number): boolean {
  for (const dy of [-MOB.radius + 10, 0]) {
    if (terrain.isSolid(x, y + dy)) return false;
  }
  return true;
}

/**
 * True when seating from center-fromY up onto floor-actual would move the
 * mob through overhead rock (#487 review): samples the vertical segment
 * to the seated center; an air → solid → air pattern means the mob was in
 * open air below a slab and the snap would teleport it through the slab
 * onto its top, even though both endpoints are clear. Ordinary landings
 * (snap ≤ 8px, just penetration) always pass, as do junction mounts that
 * start embedded in the face solid (no air below the segment start) and
 * side entries whose segment never enters rock. Shared by the planner
 * validator and the executor seat so both reject the same transitions.
 */
export function mobSeatCrossesRock(terrain: ShotTerrain, x: number, fromY: number, actual: number): boolean {
  const toY = actual - MOB.radius;
  if (fromY - toY <= 8) return false;
  let seenAir = false;
  let crossed = false;
  for (let y = fromY; y >= toY; y -= 4) {
    if (mobBodyClear(terrain, x, y)) {
      if (crossed) return true;
      seenAir = true;
    } else if (seenAir) {
      crossed = true;
    }
  }
  return crossed && mobBodyClear(terrain, x, toY);
}

/** Standable floors in one 4px column (mobPath's floorsAt, shared). */
function floorsAtColumn(terrain: AiTerrain, cx: number, cache: Map<number, number[]>): number[] {
  const cached = cache.get(cx);
  if (cached) return cached;
  const x = cx * 4 + 2;
  const floors: number[] = [];
  let prevAir = false;
  for (let y = 0; y < terrain.waterY; y += 4) {
    const solid = terrain.isSolid(x, y);
    if (solid && prevAir) floors.push(y);
    prevAir = !solid;
  }
  cache.set(cx, floors);
  return floors;
}

/**
 * Exact simulation of a scripted mob jump arc (#487): integrates with the
 * same 60 Hz Euler tick and MOB.collisionStep substeps as the executor's
 * scripted flight in stepMobAirborne, checking mobBodyClear at every
 * substep pose until the arc descends onto the landing floor level near
 * the landing column with its seated pose clear. Returns the horizontal
 * distance travelled to the accepted seat (so the executor can fund the
 * flight to the seat it validated, not a planned-rise estimate), or null
 * when the arc hits rock or never lands. The continuous-time simulation
 * this replaces drifted up to ~7px from the flown arc, and the
 * center-only check let heads/feet embed in slabs the center had cleared.
 */
function jumpArcSeat(
  terrain: AiTerrain,
  launchX: number,
  launchFeet: number,
  dir: -1 | 1,
  carry: number,
  landX: number,
  landFloor: number,
): { dist: number; actual: number } | null {
  const dt = 1 / 60;
  let x = launchX;
  let y = launchFeet - MOB.radius;
  let vy = -MOB.jumpVelocity;
  for (let tick = 0; tick < 180; tick += 1) {
    vy += GRAVITY * dt;
    const vx = dir * carry;
    const travel = Math.max(Math.abs(vx * dt), Math.abs(vy * dt));
    const steps = Math.max(1, Math.ceil(travel / MOB.collisionStep));
    const h = dt / steps;
    for (let i = 0; i < steps; i += 1) {
      x += vx * h;
      y += vy * h;
      const feet = y + MOB.radius;
      // Landing (#487): the arc succeeds when it reaches a real floor
      // near the planned node with the seated pose body-clear and the snap
      // bounded — mirroring the executor's seat scan exactly.
      // Crossing the landing *level* beside a face does not count: the
      // simulation keeps flying (body checks still running) until a real
      // floor is reached or the arc hits rock.
      if (vy > 0 && feet >= landFloor && Math.abs(x - landX) <= 80) {
        const actual = terrain.groundY(x, feet - MOB.seatSnapMax, MOB.seatSnapMax + MOB.collisionStep + 6);
        if (
          actual !== null &&
          feet >= actual &&
          actual <= landFloor + 60 &&
          feet - actual <= MOB.seatSnapMax &&
          mobBodyClear(terrain, x, actual - MOB.radius) &&
          // Crossing an overhead slab only blocks seats well above the
          // planned floor (unrelated upper slabs); tread mounts near the
          // planned height enter from the side/below by design.
          (actual >= landFloor - MOB.maxGroundStep || !mobSeatCrossesRock(terrain, x, y, actual))
        ) {
          return { dist: Math.abs(x - launchX), actual };
        }
      }
      if (!mobBodyClear(terrain, x, y)) return null;
    }
  }
  return null;
}

export function mobJumpArcClear(
  terrain: AiTerrain,
  launchX: number,
  launchFeet: number,
  dir: -1 | 1,
  carry: number,
  landX: number,
  landFloor: number,
): number | null {
  const seat = jumpArcSeat(terrain, launchX, launchFeet, dir, carry, landX, landFloor);
  return seat === null ? null : seat.dist;
}

/**
 * Horizontal carries a planned jump may launch with (#487): the
 * apex-timed formula first (preserving the arcs routes were planned
 * around), then a fixed grid between the minimum carry and the worm jump
 * push, closest-to-formula first. Tight junctions (a ledge 80px up under
 * a slab edge) often admit only an off-formula carry; searching the grid
 * at both planning and execution time finds those launches instead of
 * threading the straight formula arc through rock or giving up at the
 * face. Deterministic order, shared by planner and executor.
 */
export function mobJumpCarries(dist: number): number[] {
  const formula = Math.min(WORM.jumpPush, Math.max(MOB.jumpCarryMin, dist / (MOB.jumpVelocity / GRAVITY)));
  const grid = [0, 1, 2, 3, 4].map((i) => MOB.jumpCarryMin + (i * (WORM.jumpPush - MOB.jumpCarryMin)) / 4);
  return [formula, ...grid.filter((c) => Math.abs(c - formula) > 0.01).sort((a, b) => Math.abs(a - formula) - Math.abs(b - formula))];
}

/** Identity of one directed floor-graph edge, for the executor's blocked
 * set (#495): planner and executor must key edges identically. */
export function mobEdgeKey(fromCx: number, fromFloor: number, toCx: number, toFloor: number): string {
  return `${fromCx},${fromFloor}->${toCx},${toFloor}`;
}

/** Shared mob floor graph (#480, extracted for generation repair #495):
 * per-column standable floors plus the exact edge rules mobPath routes on
 * (walk steps, jump rises validated by simulating the executor's arcs,
 * drops with a full-body-clear takeoff column). One definition, used by
 * the planner and by terrain generation's connectivity repair, so the two
 * can never drift apart. Caches are caller-owned and shared per phase. */
export interface MobArcCacheEntry {
  clear: boolean;
  /** Every accepted arc seats well below the planned floor (#495): safe
   * to continue through in the jump direction, unsafe to reverse on. */
  loose: boolean;
}

interface MobGraphContext {
  floorsAt(cx: number): number[];
  canTraverse(fromCx: number, fromFloor: number, toCx: number, toFloor: number): boolean;
  traverseEdge(
    fromCx: number,
    fromFloor: number,
    toCx: number,
    toFloor: number,
  ): { ok: boolean; loose: boolean };
}

function mobGraphContext(
  terrain: AiTerrain,
  floorCache: Map<number, number[]>,
  arcCache: Map<string, MobArcCacheEntry>,
  blockedEdges?: ReadonlySet<string>,
): MobGraphContext & { maxCx: number } {
  const maxCx = Math.ceil(WORLD_W / 4) - 1;
  const columnOf = (x: number) => Math.max(0, Math.min(maxCx, Math.floor(x / 4)));
  const centerOf = (cx: number) => cx * 4 + 2;
  // Every air-to-solid transition is a standable top (#480): trench
  // slopes pinch vertically below any full-body check, yet walkMob
  // traverses them along the diagonal in its normal branch.
  const floorsAt = (cx: number): number[] => floorsAtColumn(terrain, cx, floorCache);
  // Jump-edge validation (#483, #487): simulate the exact discrete arcs
  // the executor can launch (steerMobByPath fires 20-64px before the
  // landing column, revalidating the precise launch before firing) and
  // require the mob BODY (head/center samples, see mobBodyClear) to stay
  // out of solid terrain until descending onto the landing floor for at
  // least one launch in the window. Edges no launch can fly clear never
  // enter the graph, so BFS routes around through ramps and merges
  // instead of through rock.
  const jumpArcClear = (
    fromCx: number,
    fromFloor: number,
    landCx: number,
    landFloor: number,
  ): MobArcCacheEntry => {
    // Shared across one hostile phase (like floorCache): exact-arc
    // validation is the planner's hot path, and every mob routes over
    // the same unchanged terrain in the same phase.
    const cacheKey = `${fromCx},${fromFloor},${landCx},${landFloor}`;
    const cached = arcCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let result: MobArcCacheEntry = { clear: false, loose: false };
    const dir = Math.sign(landCx - fromCx);
    if (dir === 0) {
      result = { clear: true, loose: false };
    } else {
      const landX = centerOf(landCx);
      let minActual = Infinity;
      outer: for (const dist of [64, 52, 40, 28, 20, 16, 12, 8, 4]) {
        const launchX = landX - dir * dist;
        // Launches are simulated from the floor at the launch column
        // nearest the takeoff floor, but only within the executor's ±8px
        // takeoff gate (#487): the executor walks to a validated launch
        // point in the window when its current position does not validate
        // (steerMobByPath), so existence over the window is the planner's
        // contract. (Simulating from the takeoff floor itself validated
        // arcs the flown launch, starting a few px lower on the approach
        // slope, could not fly.)
        const launchFeet = floorsAt(columnOf(launchX)).reduce<number | null>(
          (best, f) => (best === null || Math.abs(f - fromFloor) < Math.abs(best - fromFloor) ? f : best),
          null,
        );
        if (launchFeet === null || Math.abs(launchFeet - fromFloor) > 8) continue;
        for (const carry of mobJumpCarries(dist)) {
          const seat = jumpArcSeat(terrain, launchX, launchFeet, dir as -1 | 1, carry, landX, landFloor);
          if (seat === null) continue;
          result.clear = true;
          minActual = Math.min(minActual, seat.actual);
          // A well-seated arc is the best this edge can do; stop early.
          if (seat.actual <= landFloor + MOB.collisionStep * 2) break outer;
        }
      }
      result.loose = result.clear && minActual > landFloor + MOB.collisionStep * 2;
    }
    arcCache.set(cacheKey, result);
    return result;
  };
  const traverseEdge = (
    cx: number,
    floor: number,
    ncx: number,
    nf: number,
  ): { ok: boolean; loose: boolean } => {
    const blocked = { ok: false, loose: false };
    if (blockedEdges?.has(mobEdgeKey(cx, floor, ncx, nf))) return blocked;
    const rise = floor - nf;
    if (rise > MOB_JUMP_REACH || nf > terrain.waterY - 30) return blocked;
    // No intermediate floor in the neighbor column between takeoff and
    // landing (#480): a drop beside a continuing slab is a wall, and a
    // jump past an intermediate floor would land on it instead.
    if (floorsAt(ncx).some((f) => f > Math.min(floor, nf) && f < Math.max(floor, nf))) return blocked;
    // Drop edges need open air at takeoff-feet level in the neighbor
    // column (#480): a floor far below beside continuous rock is not a
    // ledge to walk off, it is a wall. The whole body pose at takeoff
    // height must clear too: stepping toward a band whose underside
    // hangs at head height bonks the executor forever (#495).
    // Full column at takeoff height, not just center samples: the
    // executor's side probes refuse a band hanging at body-side
    // height even when the center samples pass (#495).
    if (nf > floor && (terrain.isSolid(centerOf(ncx), floor) || !columnClearAt(terrain, centerOf(ncx), floor))) return blocked;
    // Walk-up edges must be traversed the way followMobPath walks them
    // (#487): either the snapped pose on the new floor has a clear
    // center, or the pinch skim can slide at the incoming height. A
    // floor whose snapped center is inside an overhead band and whose
    // incoming-height center is inside the face slab (a diagonal-slope
    // tread the executor refuses) never enters the graph, so BFS routes
    // around it instead of dead-ending the mob at the face.
    if (rise > 0 && rise <= MOB.maxGroundStep) {
      const nx = centerOf(ncx);
      const snapClear = columnClearAt(terrain, nx, nf);
      if (!snapClear && terrain.isSolid(nx, floor - MOB.radius)) return blocked;
    }
    // Jump edges must be flyable by their own arc (#483): if every
    // sampled launch passes its body through rock, the edge never
    // enters the graph and BFS routes around it.
    if (rise > MOB.maxGroundStep) {
      const arc = jumpArcClear(cx, floor, ncx, nf);
      return { ok: arc.clear, loose: arc.clear && arc.loose };
    }
    return { ok: true, loose: false };
  };
  const canTraverse = (cx: number, floor: number, ncx: number, nf: number): boolean =>
    traverseEdge(cx, floor, ncx, nf).ok;
  return { maxCx, floorsAt, canTraverse, traverseEdge };
}

/**
 * Floor-graph BFS route for a mob (#480): nodes are standable floors per 4px
 * column (mob-height air above), edges mirror walkMob transitions (walk
 * steps, jump rises within mount reach with takeoff clearance, drops of any
 * height), so a subsoil mob finds the ramps a greedy horizontal order
 * misses. Returns the nodes after the start, goal last; empty when no path
 * exists and the caller keeps its greedy direction. Deterministic.
 * `floorCache` is shared across the mobs of one hostile phase; terrain
 * changes between turns rebuild it.
 */
export function mobPath(
  terrain: AiTerrain,
  from: { x: number; y: number },
  to: { x: number; y: number },
  floorCache: Map<number, number[]> = new Map(),
  arcCache: Map<string, MobArcCacheEntry> = new Map(),
  blockedEdges?: ReadonlySet<string>,
): Array<{ cx: number; floor: number }> {
  const graph = mobGraphContext(terrain, floorCache, arcCache, blockedEdges);
  const { floorsAt } = graph;
  const maxCx = graph.maxCx;
  const columnOf = (x: number) => Math.max(0, Math.min(maxCx, Math.floor(x / 4)));
  const centerOf = (cx: number) => cx * 4 + 2;
  const nearestFloor = (cx: number, feetY: number): number | null => {
    let best: number | null = null;
    for (const f of floorsAt(cx)) {
      if (best === null || Math.abs(f - feetY) < Math.abs(best - feetY)) best = f;
    }
    return best;
  };
  const startCx = columnOf(from.x);
  const goalCx = columnOf(to.x);
  const startFloor = nearestFloor(startCx, from.y + MOB.radius);
  const goalFloor = nearestFloor(goalCx, to.y);
  if (startFloor === null || goalFloor === null) return [];
  const isGoal = (cx: number, floor: number) =>
    floor === goalFloor && Math.abs(centerOf(cx) - to.x) <= MOB.attackRange;
  if (isGoal(startCx, startFloor)) return [];

  const keyOf = (cx: number, floor: number) => cx * 4096 + floor / 4;
  // Directional BFS (#495): the state carries the incoming direction and
  // whether the arriving jump seated loose, so a reversal right after a
  // loose-seat jump is pruned — the executor seats below the planned
  // tread there and cannot continue the route onward from it (canyon4242).
  // Same-direction tread progressions (the loose seats mobs legitimately
  // walk on) and well-seated jumps are unaffected.
  // looseIn is part of the state: a tight walk and a loose jump can reach
  // the same tread in the same direction, but only the tight arrival may
  // reverse out of it — collapsing them would drop that route.
  const stateKeyOf = (cx: number, floor: number, dirIn: number, looseIn: boolean) =>
    (keyOf(cx, floor) * 3 + (dirIn + 1)) * 2 + (looseIn ? 1 : 0);
  const startState = stateKeyOf(startCx, startFloor, 0, false);
  const parent = new Map<number, number>([[startState, -1]]);
  const queue: Array<{ cx: number; floor: number; dirIn: number; looseIn: boolean }> = [
    { cx: startCx, floor: startFloor, dirIn: 0, looseIn: false },
  ];
  let goalState: number | null = null;
  for (let head = 0; head < queue.length && goalState === null; head += 1) {
    const cur = queue[head];
    for (const ncx of [cur.cx - 1, cur.cx + 1]) {
      if (ncx < 0 || ncx > maxCx) continue;
      const dir = Math.sign(ncx - cur.cx);
      if (cur.dirIn !== 0 && dir === -cur.dirIn && cur.looseIn) continue;
      for (const nf of floorsAt(ncx)) {
        // Edge rules live in mobGraphContext (shared with generation repair).
        const edge = graph.traverseEdge(cur.cx, cur.floor, ncx, nf);
        if (!edge.ok) continue;
        const sk = stateKeyOf(ncx, nf, dir, edge.loose);
        if (parent.has(sk)) continue;
        parent.set(sk, stateKeyOf(cur.cx, cur.floor, cur.dirIn, cur.looseIn));
        if (isGoal(ncx, nf)) {
          goalState = sk;
          break;
        }
        queue.push({ cx: ncx, floor: nf, dirIn: dir, looseIn: edge.loose });
      }
      if (goalState !== null) break;
    }
  }
  if (goalState === null) return [];
  const states: number[] = [];
  let sk = goalState;
  while (sk !== startState) {
    states.push(sk);
    const p = parent.get(sk);
    if (p === undefined || p < 0) return [];
    sk = p;
  }
  states.push(startState);
  states.reverse();
  return states.map((state) => {
    const key = Math.floor(state / 6);
    return { cx: Math.floor(key / 4096), floor: (key % 4096) * 4 };
  });
}

/**
 * Subsoil floors that cannot reach any seed floor through the exact mob
 * floor graph (#495): stacked tunnel bands can meet the trench behind
 * slab seams no validated jump arc clears, stranding mobs whose planner
 * then has no route to a surface worm. Terrain generation calls this with
 * crust floors as seeds and repairs each stranded component with a
 * connector ramp to the nearest reached floor; returns the reached floors
 * (connector targets) and the stranded components (undirected groups of
 * required floors, largest first by caller sorting). Deterministic.
 */
export function mobUnsurfacedFloors(
  terrain: AiTerrain,
  seeds: ReadonlyArray<{ cx: number; floor: number }>,
  required: ReadonlyArray<{ cx: number; floor: number }>,
): {
  reached: Array<{ cx: number; floor: number }>;
  components: Array<Array<{ cx: number; floor: number }>>;
} {
  const graph = mobGraphContext(terrain, new Map(), new Map());
  const keyOf = (cx: number, floor: number) => cx * 4096 + floor / 4;
  const nodeOf = (key: number) => ({ cx: Math.floor(key / 4096), floor: (key % 4096) * 4 });
  const reverse = new Map<number, Array<{ a: number; dir: number; loose: boolean }>>();
  const undirected = new Map<number, Set<number>>();
  const link = (a: number, b: number, dir: number, loose: boolean) => {
    let r = reverse.get(b);
    if (!r) { r = []; reverse.set(b, r); }
    r.push({ a, dir, loose });
    let s = undirected.get(a);
    if (!s) { s = new Set(); undirected.set(a, s); }
    s.add(b);
    s = undirected.get(b);
    if (!s) { s = new Set(); undirected.set(b, s); }
    s.add(a);
  };
  for (let cx = 0; cx <= graph.maxCx; cx += 1) {
    for (const floor of graph.floorsAt(cx)) {
      for (const ncx of [cx - 1, cx + 1]) {
        if (ncx < 0 || ncx > graph.maxCx) continue;
        for (const nf of graph.floorsAt(ncx)) {
          const edge = graph.traverseEdge(cx, floor, ncx, nf);
          if (edge.ok) link(keyOf(cx, floor), keyOf(ncx, nf), Math.sign(ncx - cx), edge.loose);
        }
      }
    }
  }
  // Stateful reverse flood (#495): a floor is "reached" only when a planner
  // route to a seed exists. The planner forbids an immediate reversal after a
  // loose landing, so the flood carries the departure direction/loose state
  // and rejects a predecessor edge that would form that forbidden turn.
  const stateKey = (node: number, dirOut: number, looseOut: boolean) =>
    (node * 3 + (dirOut + 1)) * 2 + (looseOut ? 1 : 0);
  const reachedKeys = new Set<number>();
  const seenStates = new Set<number>();
  const queue: Array<{ key: number; dirOut: number; looseOut: boolean }> = [];
  for (const seed of seeds) {
    const k = keyOf(seed.cx, seed.floor);
    const sk = stateKey(k, 0, false);
    if (seenStates.has(sk)) continue;
    seenStates.add(sk);
    reachedKeys.add(k);
    queue.push({ key: k, dirOut: 0, looseOut: false });
  }
  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head];
    for (const pred of reverse.get(cur.key) ?? []) {
      // pred.dir/loose describe the forward edge pred.a -> cur.key.
      // Taking it then continuing cur.dirOut would reverse after a loose
      // landing at cur when the two directions oppose.
      if (cur.dirOut !== 0 && pred.dir === -cur.dirOut && pred.loose) continue;
      const sk = stateKey(pred.a, pred.dir, pred.loose);
      if (seenStates.has(sk)) continue;
      seenStates.add(sk);
      reachedKeys.add(pred.a);
      queue.push({ key: pred.a, dirOut: pred.dir, looseOut: pred.loose });
    }
  }
  const stranded = new Set<number>();
  for (const node of required) {
    const k = keyOf(node.cx, node.floor);
    if (!reachedKeys.has(k)) stranded.add(k);
  }
  const seen = new Set<number>();
  const components: Array<Array<{ cx: number; floor: number }>> = [];
  for (const k of stranded) {
    if (seen.has(k)) continue;
    const members: Array<{ cx: number; floor: number }> = [];
    const stack = [k];
    seen.add(k);
    while (stack.length) {
      const cur = stack.pop()!;
      members.push(nodeOf(cur));
      for (const n of undirected.get(cur) ?? []) {
        if (stranded.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
      }
    }
    components.push(members);
  }
  return { reached: [...reachedKeys].map(nodeOf), components };
}

/**
 * True when `from` already satisfies mobPath's goal test for `to` (same
 * nearest floor, within attackRange columns) — the case where mobPath
 * returns [] meaning "already here", as opposed to "unreachable"
 * (#487 review). Callers that fall back to alternate targets on an empty
 * path must not treat the already-here case as unreachable: the local
 * approach (walk the last px into bite range) is still correct there.
 */
export function mobAtGraphGoal(
  terrain: AiTerrain,
  from: { x: number; y: number },
  to: { x: number; y: number },
): boolean {
  const maxCx = Math.ceil(WORLD_W / 4) - 1;
  const columnOf = (x: number) => Math.max(0, Math.min(maxCx, Math.floor(x / 4)));
  const nearestFloor = (cx: number, feetY: number): number | null => {
    const x = cx * 4 + 2;
    let prevAir = false;
    let best: number | null = null;
    for (let y = 0; y < terrain.waterY; y += 4) {
      const solid = terrain.isSolid(x, y);
      if (solid && prevAir && (best === null || Math.abs(y - feetY) < Math.abs(best - feetY))) best = y;
      prevAir = !solid;
    }
    return best;
  };
  const startCx = columnOf(from.x);
  const startFloor = nearestFloor(startCx, from.y + MOB.radius);
  const goalFloor = nearestFloor(columnOf(to.x), to.y);
  if (startFloor === null || goalFloor === null) return false;
  return startFloor === goalFloor && Math.abs(startCx * 4 + 2 - to.x) <= MOB.attackRange;
}

/**
 * Defensive value of standing at pos: share of enemies without a line to the
 * pose, plus a refuge bonus when mobs are near but cannot walk there. Chest
 * height (-12) keeps standing ground out of the segment. Uses no sim budget.
 */
export function coverBonus(
  terrain: AiTerrain,
  pos: { x: number; y: number },
  enemies: AiWorm[],
  mobs: AiWorm[],
  weights: CpuProfileWeights,
): number {
  let bonus = 0;
  if (enemies.length > 0 && weights.coverScale > 0) {
    const blocked = enemies.filter((e) => segmentBlocked(terrain, pos.x, pos.y - 12, e.x, e.y - 12)).length;
    bonus += weights.coverScale * (blocked / enemies.length);
  }
  if (weights.refugeScale > 0 && mobs.length > 0) {
    const near = mobs.filter((m) => Math.hypot(m.x - pos.x, m.y - pos.y) <= AI.threatRadius);
    if (near.length > 0 && near.every((m) => !mobReachable(terrain, m, pos))) bonus += weights.refugeScale;
  }
  return bonus;
}

function walkablePath(terrain: AiTerrain, from: { x: number; y: number }, toX: number): boolean {
  const dir = Math.sign(toX - from.x);
  let y = from.y;
  for (let x = from.x; dir !== 0 && (dir > 0 ? x < toX : x > toX); ) {
    x = dir > 0 ? Math.min(x + 4, toX) : Math.max(x - 4, toX);
    // shortcut: a ledge counts as blocked rather than measuring the fall, so
    // the AI may skip a safe drop-down retreat; revisit with a real walk sim.
    const ground = terrain.groundY(x, y - 18, 260);
    if (ground === null || ground > terrain.waterY - 30) return false;
    if (terrain.isSolid(x, ground - 12)) return false;
    y = ground;
  }
  return true;
}

function range(start: number, end: number, step: number): number[] {
  const values: number[] = [];
  for (let value = start; value <= end + step / 2; value += step) values.push(Number(value.toFixed(2)));
  return values;
}

export function mirrorAngle(angle: number): number {
  return -Math.PI - angle;
}

export function clampAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return Math.min(AIM.max, Math.max(AIM.min, a));
}

/** Keep the fall math shared between worms and projectiles. */
export const PHYSICS = { gravity: GRAVITY, waterY: WATER_Y, windAccel: WIND_ACCEL, worm: WORM };
