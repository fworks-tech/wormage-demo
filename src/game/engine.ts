import {
  ACTION,
  AI,
  AIM,
  BOUNCE,
  CAVE_MOB_GAP,
  CAVE_TEAM_GAP,
  CHARGE_SECONDS,
  CRUST_MIN,
  DIFFICULTY,
  GRAVITY,
  JUMP_REACH,
  MOB_JUMP_REACH,
  LOOT,
  MOB,
  PROJECTILE_GRAVITY,
  RETREAT_SECONDS,
  ROPE,
  SHOTGUN,
  SIGHT,
  SPEECH,
  TEAM_PALETTE,
  WEAPONS,
  WIND_ACCEL,
  WIND_FACTOR,
  WORM,
  WORLD_W,
  humanCountFor,
  resolveTeamProfile,
  worldClamp,
} from './config';
import { TEAM_COLOR_TOKENS, cssColorVariable } from './palette';
import type { TeamColorToken } from './palette';
import { Terrain, CELL, COLS, ROWS, mulberry32 } from './terrain';
import type { TerrainChamber } from './terrain';
import { clampAngle, isUsefulAiShot, mirrorAngle, mobAtGraphGoal, mobBodyClear, mobEdgeKey, mobJumpArcClear, mobJumpCarries, mobPath, mobReachable, mobSeatCrossesRock, planAiShot, planAiTurn, planRopeClimb, simulateShot } from './ai';
import type { AiTurnPlan, MobArcCacheEntry } from './ai';
import { configKey } from './types';
import type {
  ActionInput,
  ActionLogEntry,
  CpuProfile,
  DebugLogEntry,
  EndReason,
  GameAction,
  GameEvent,
  GameSnapshot,
  MatchConfig,
  Phase,
  Projectile,
  Team,
  WeaponId,
  Worm,
} from './types';

export { WEAPONS } from './config';

const WORM_NAMES = [
  ['Sarge', 'Biscuit', 'Mags'],
  ['Crank', 'Nyx', 'Dust'],
  ['Pip', 'Rook', 'Tansy'],
  ['Bramble', 'Quill', 'Hodge'],
];

/** Blast damage at a distance: linear falloff, floored at 22% inside the radius. */
/** Held-input equality for change-only replay logging (#511). */
function sameActionInput(a: ActionInput, b: ActionInput): boolean {
  return (
    a.moveDir === b.moveDir &&
    a.aimAngle === b.aimAngle &&
    a.jump === b.jump &&
    a.fire === b.fire &&
    a.weapon === b.weapon &&
    (a.rope ?? false) === (b.rope ?? false) &&
    (a.reel ?? 0) === (b.reel ?? 0)
  );
}

export function blastFalloff(distance: number, radius: number): number {
  return Math.max(0.22, 1 - distance / radius);
}

interface LootItem {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  kind: 'ammo' | 'mine' | 'secret' | 'plate';
  armed: boolean;
  fuse: number;
  ammoGrant: number;
  /** Team whose worm armed the proximity fuse; action-mode kill credit source. */
  armedByTeam?: number | null;
}

export interface Mob {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Standing on ground vs. in any fall or jump (worm-style physics, #477). */
  onGround: boolean;
  fallDistance: number;
  /** Ragdoll state while knocked through the air; rotation/spin drive the view. */
  launched: boolean;
  rotation: number;
  spin: number;
  /** Blocked-jump attempts spent on the current order. */
  jumpAttempts: number;
  hp: number;
  maxHp: number;
  damage: number;
  speed: number;
  radius: number;
  alive: boolean;
  moveDir: -1 | 0 | 1;
  moveLeft: number;
  /** Movement already spent this order, for the hard 240px allowance (#486 review). */
  moveSpent: number;
  /** Stored alarm 0..maxThreat from proximity, noise and retaliation. */
  threat: number;
  /** Strongest known disturbance, used to retaliate or flee. */
  alertX: number;
  alertTeam: number | null;
  /** Seconds since the last stimulus; the source is forgotten after MOB.alertMemory. */
  alertAge: number;
  /** 0..1 fear from lost HP, read by the renderer. */
  fear: number;
  /** True while a flee order from fleeIfScared is playing out (mobFear event edge). */
  fleeing?: boolean;
}

/** One worm as a mob senses it during a hostile phase. */
interface MobSenses {
  w: Worm;
  d: number;
  visible: boolean;
  canAttack: boolean;
}

export class GameEngine {
  readonly config: MatchConfig;
  readonly terrain: Terrain;
  readonly teams: Team[];
  phase: Phase = 'aim';
  turn = 1;
  /** Fixed steps taken so far. Inputs are replayed against this counter. */
  tick = 0;
  readonly log: ActionLogEntry[] = [];
  activeTeam = 0;
  activeWormId: string | null = null;
  /** Active-worm sight cache, dropped as soon as the worm moves or terrain changes (no memory). */
  private sightCache: { wormId: string; x: number; y: number; revision: number; cells: Map<number, boolean>; corridor: Int32Array | null } | null = null;
  /** Reused BFS scratch buffers: corridor rebuilds must not allocate per rebuild. */
  private corridorDistBuf: Int32Array | null = null;
  private corridorQueueBuf: Int32Array | null = null;
  /** Mouth-distance grid (terrain.entranceDistances), computed once per terrain. */
  private entranceDistCache: Int32Array | null = null;
  wind = 0;
  timeLeft: number;
  power = 0;
  charging = false;
  weapon: WeaponId = 'bazooka';
  moveDir: -1 | 0 | 1 = 0;
  reelDir: -1 | 0 | 1 = 0;
  events: GameEvent[] = [];
  winnerTeam: number | null = null;
  endReason: EndReason | null = null;
  hasFired = false;
  kills: number[] = [];
  readonly sessionId = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
    ? globalThis.crypto.randomUUID()
    : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  readonly matchId = `M-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  debugLog: DebugLogEntry[] = [];
  private debugSeq = 0;
  private readonly debugLogLimit = 5000;
  debugSnapshots: Array<{ reason: string; snapshot: GameSnapshot }> = [];
  private readonly debugSnapshotLimit = 200;
  private aiBlockedLogged = false;
  elapsed = 0;
  aiThinking = false;
  retreatTimer = 0;

  private projectiles: Projectile[] = [];
  private settleTimer = 0;
  private aiTimer = 0;
  private aiPlan: AiTurnPlan | null = null;
  private aiStall = 0;
  private aiLastX = -1;
  private aiJumpDeadline: number | null = null;
  private aiRopeDeadline: number | null = null;
  private aiJumpCount = 0;
  private aiRopeCount = 0;
  /** Plan adoptions this turn (planner + fallback shot), including ones that died without firing (#451). */
  private aiPlanAttempts = 0;
  /** No-plan fallback: walk target while closing distance for a later retry. */
  private aiFallbackX: number | null = null;
  /** Salvage gait: flee keeps backing off across retries, advance closes in. */
  private aiSalvageMode: 'advance' | 'flee' | null = null;
  /** In-place retargets since the worm last moved: bound the aim-reject loop. */
  private aiSalvageX: number | null = null;
  private aiSalvageShots = 0;
  private aiFallbackRetry = 0;
  private projectileId = 0;
  private revengeFocusByTeam: Record<number, { x: number; y: number } | null> = {};
  private revengeTurnsByTeam: Record<number, number> = {};
  private readonly rng: () => number;
  loot: LootItem[] = [];
  mobs: Mob[] = [];
  /** Per-mob floor-graph routes from the last hostile phase (#480). */
  private readonly mobPaths = new Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>();
  /** Jump edges a mob seated loose on at a route reversal (#495), per mob;
   * cleared whenever the terrain changes (a blast may open a new line).
   * Deterministic: entries derive from seats in the fixed-step sim. */
  private readonly mobBlockedEdges = new Map<number, Set<string>>();
  private mobBlockedRevision = -1;
  /** Stall tracker for mid-turn replans (#480): position sampled while pathed. */
  private readonly mobStall = new Map<number, { x: number; y: number; ticks: number }>();
  /** Scripted jump-arc targets: validated planned arcs fly until they seat (#480, #487 failsafe). */
  private readonly mobJumpTargets = new Map<number, { cx: number; floor: number }>();
  /** Walk-to-launch hints (#487): validated launch x per jump edge, cached per order. */
  // Launch hints keyed by mob, then by jump edge (#495): a single slot per
  // mob let two failing edges in one sweep overwrite each other's hint
  // (and forget its failed points) every tick, oscillating the mob at the
  // face forever instead of walking to a validated launch.
  private readonly mobLaunchHints = new Map<number, Map<string, { x: number | null; failed: number[] }>>();
  /** Teams that start in the caverns, mapped to their chamber (#425). */
  readonly caveTeams: ReadonlyMap<number, TerrainChamber>;
  private mobId = 0;
  private lootId = 0;
  private readonly lastWormByTeam: Record<number, string> = {};
  /** Teams that already began a turn, so mobs cannot hit a cave team before it plays (#425). */
  private readonly hasActed = new Set<number>();
  /** Real-time action mode (#509): per-worm held inputs, sampled per fixed step. */
  readonly actionMode: boolean;
  /** Change-only continuous input log for replay (#511); external inputs only. */
  readonly actionLog: import('./types').ActionInputLogEntry[] = [];
  private readonly actionInputs = new Map<string, ActionInput>();
  private readonly actionExternalInputs = new Set<string>();
  private actionMobTimer = 0;
  /** Per-worm continuous-bot brain (#508): next decision tick, target, strafe. */
  private readonly actionCpuBrain = new Map<string, {
    nextDecisionTick: number;
    targetId: string | null;
    strafeDir: -1 | 0 | 1;
    strafeUntilTick: number;
    fireAtTick: number;
    lastX: number;
    stuckSinceTick: number;
    failedJumpTick: number;
    ropeAttachTick: number;
    lootGoalId: number | null;
  }>();

  constructor(config: MatchConfig) {
    this.config = config;
    this.actionMode = config.actionMode === true;
    this.terrain = new Terrain(config.seed, config.map);
    this.rng = mulberry32(config.seed ^ 0x9e3779b9);
    this.timeLeft = config.turnSeconds;

    const teamCount = Math.min(4, Math.max(2, config.teamCount ?? 2));
    // Action roster (ADR 0013): each human fields exactly one worm (their
    // avatar). CPU combatants stay individual bots at wormsPerTeam — several
    // may share a team (deathmatch) or each field alone (free-for-all shape).
    const humans = this.actionMode ? 1 : humanCountFor(config);
    this.caveTeams = this.caveSpawnPlan(teamCount, config.wormsPerTeam);
    const margin = 120;
    const usable = WORLD_W - margin * 2;
    const bandW = usable / teamCount;
    const deathmatchCpu =
      (config.mode ?? 'deathmatch') === 'deathmatch' &&
      teamCount === 2 &&
      !(config.hotseat ?? false);
    // Bands are ordered left-to-right by team index; worms inside a band march left-to-right.
    const usedColorTokens = new Set<TeamColorToken>();
    this.teams = Array.from({ length: teamCount }, (_, teamIndex) => {
      const palette = TEAM_PALETTE[teamIndex];
      const bandStart = margin + teamIndex * bandW;
      const isAi = teamIndex >= humans;
      const count = this.actionMode && !isAi ? 1 : config.wormsPerTeam;
      const worms: Worm[] = [];
      const spacing = Math.min(95, Math.max(40, (bandW - 40) / Math.max(1, config.wormsPerTeam - 1)));
      const bandCenter = bandStart + bandW / 2;
      const facing: 1 | -1 = (this.caveTeams.get(teamIndex)?.x ?? bandCenter) < WORLD_W / 2 ? 1 : -1;
      // Keep the standard CPU beyond the central mob encounter; other layouts retain their bands.
      const spawnStart = deathmatchCpu && teamIndex === 1
        ? WORLD_W - margin - (config.wormsPerTeam - 1) * spacing
        : bandStart + 40;
      const caveChamber = this.caveTeams.get(teamIndex);
      const caveSpan = caveChamber ? this.caveSpan(caveChamber, config.wormsPerTeam) : 0;
      // Relocated worms stay inside the planned line so the team gap holds.
      const caveReach = ((config.wormsPerTeam - 1) / 2) * caveSpan;
      const caveTaken: number[] = [];
      for (let i = 0; i < count; i += 1) {
        // Whole team in one chamber, spread across its floor.
        const spot = caveChamber
          ? this.caveSpawnSpot(caveChamber, caveChamber.x + (i - (count - 1) / 2) * caveSpan, caveReach, caveTaken)
          : null;
        if (spot) caveTaken.push(spot.x);
        let x: number;
        let y: number;
        if (spot) {
          x = spot.x;
          y = spot.y;
        } else {
          x = Math.round(spawnStart + i * spacing);
          // A shaft mouth would drop the spawn into the caverns; step aside.
          for (const nudge of [48, -48, 96, -96]) {
            if (this.clearOfShafts(x)) break;
            x = Math.round(spawnStart + i * spacing + nudge);
          }
          y = this.terrain.surfaceGroundY(x) ?? 470;
        }
        worms.push({
          id: `t${teamIndex}-w${i}`,
          name: WORM_NAMES[teamIndex % WORM_NAMES.length][i % WORM_NAMES[teamIndex % WORM_NAMES.length].length],
          teamId: teamIndex,
          x,
          y,
          vy: 0,
          vx: 0,
          hp: WORM.maxHp,
          maxHp: WORM.maxHp,
          alive: true,
          facing,
          aimAngle: facing === 1 ? -0.55 : mirrorAngle(-0.55),
          onGround: true,
          fallDistance: 0,
          rope: null,
          launched: false,
          rotation: 0,
          spin: 0,
          actionWeapon: 'bazooka',
          actionAmmo: { grenade: WEAPONS.grenade.ammo ?? 0, shotgun: WEAPONS.shotgun.ammo ?? 0 },
          cooldowns: {},
          litFuse: null,
          actionFireHeld: false,
          actionRopeHeld: false,
          lives: this.actionMode ? ACTION.lives : 1,
          respawnLeft: null,
          parachuting: false,
          vest: 0,
        });
      }
      const name = config.teamNames?.[teamIndex]?.trim() || palette.name;
      const token = config.teamColors?.[teamIndex];
      let color: TeamColorToken =
        token !== undefined && (TEAM_COLOR_TOKENS as readonly string[]).includes(token)
          ? token as TeamColorToken
          : palette.color;
      // Teams must never share a hue (#473): duplicates from stored settings
      // or online config fall back to the first unused palette token.
      if (usedColorTokens.has(color)) {
        color = TEAM_COLOR_TOKENS.find((candidate) => !usedColorTokens.has(candidate)) ?? color;
      }
      usedColorTokens.add(color);
      return {
        id: teamIndex,
        name,
        color,
        accent: cssColorVariable(color),
        isAi,
        worms,
        ammo: {
          bazooka: WEAPONS.bazooka.ammo ?? Infinity,
          grenade: WEAPONS.grenade.ammo ?? 0,
          shotgun: WEAPONS.shotgun.ammo ?? 0,
          dynamite: WEAPONS.dynamite.ammo ?? 0,
          medkit: WEAPONS.medkit.ammo ?? 0,
          shield: WEAPONS.shield.ammo ?? 0,
        },
      };
    });
    this.kills = this.teams.map(() => 0);

    // Spawn after the teams so loot and mobs can stay clear of worm spawns.
    this.spawnLoot();
    this.spawnMobs();
    this.logDebug('loot.spawn', 'Loot spawned', { items: this.loot.map((l) => ({ id: l.id, x: Math.round(l.x), y: Math.round(l.y), kind: l.kind })) }, 'system');
    this.logDebug('mob.spawn', 'Mobs spawned', { mobs: this.mobs.map((m) => ({ id: m.id, x: Math.round(m.x), y: Math.round(m.y), hp: m.hp })) }, 'system');

    this.logDebug('match.start', 'Match started', {
      seed: config.seed,
      teamCount,
      wormsPerTeam: config.wormsPerTeam,
      map: config.map ?? 'island',
      mode: config.mode ?? 'deathmatch',
      turnSeconds: config.turnSeconds,
      wind: config.wind,
      difficulty: config.difficulty,
      waterLevel: this.terrain.waterY,
    }, 'system');
    this.beginTurn(true);
    this.captureDebugSnapshot('match.start');
  }

  get configurationKey(): string {
    return configKey(this.config);
  }

  get activeWorm(): Worm | null {
    const team = this.teams[this.activeTeam];
    return team.worms.find((w) => w.id === this.activeWormId) ?? null;
  }

  /**
   * Whether the active worm can see a point right now. Surface worms see the
   * surface; underground, sight follows the corridor: air-cell distance from
   * the worm, capped at SIGHT.range — the same path a projectile travels,
   * around bends, never through rock. (Straight-line LOS would hide a mob
   * just past a floor lip that an arced shot can still reach.) Cached until
   * the worm moves 4 px or the terrain changes, without any memory; cached
   * corridor hits shrink their range by the observer's movement since the
   * cache origin, so a target cached at the range edge cannot survive the
   * worm stepping away from it.
   */
  canActiveSee(x: number, y: number): boolean {
    const worm = this.activeWorm;
    if (!worm) return true;
    let cache = this.sightCache;
    if (!cache || cache.wormId !== worm.id || cache.revision !== this.terrain.revision || Math.hypot(worm.x - cache.x, worm.y - cache.y) > 4) {
      cache = { wormId: worm.id, x: worm.x, y: worm.y, revision: this.terrain.revision, cells: new Map(), corridor: null };
      this.sightCache = cache;
    }
    const key = ((y / CELL) | 0) * COLS + ((x / CELL) | 0);
    const depth = worm.y - this.terrain.surfaceY(worm.x);
    // Same classification as the renderer's sight latch: strict subsoil
    // (rock overhead) or generated cave air (entrance grid reached, seeded
    // at every generation cut) once below the surface line by more than a
    // body radius. A blast crater is open surface play even when deep —
    // depth alone must not switch a surface worm to corridor sight, or
    // surface enemies past SIGHT.range would vanish. In cave air the rule
    // holds in every state (grounded, jumping, falling) — never a
    // straight-line fallback that would hide a mob past a bend the darkness
    // circle covers. The corridor array is indexed directly (no per-cell
    // memo), so results always reflect the current position's margin.
    // Eyes cell, like corridorDistances: the centre cell can sit in a rock
    // seam between overlapping ramp circles on a scalloped floor.
    const wormCell = ((((worm.y - WORM.radius) / CELL) | 0) * COLS) + ((worm.x / CELL) | 0);
    const entranceDistances = (this.entranceDistCache ??= this.terrain.entranceDistances());
    const mouthDist = wormCell >= 0 && wormCell < entranceDistances.length ? entranceDistances[wormCell] : -1;
    if (depth > WORM.radius && (mouthDist >= 0 || this.isSubsoil(worm.x, worm.y))) {
      if (!cache.corridor) cache.corridor = this.corridorDistances(worm);
      const moved = Math.hypot(worm.x - cache.x, worm.y - cache.y);
      const limit = Math.ceil(SIGHT.range / CELL) - Math.ceil((moved * 1.5) / CELL);
      const d = key >= 0 && key < cache.corridor.length ? cache.corridor[key] : -1;
      return d >= 0 && d <= limit;
    }
    // The subsoil boundary (surfaceY + radius) can fall inside a 4px cell;
    // include the exact point's side of it in the key so a cached result
    // never leaks across the boundary to a neighbouring point.
    const cacheKey = key * 2 + (y > this.terrain.surfaceY(x) + WORM.radius ? 1 : 0);
    const seen = cache.cells.get(cacheKey);
    if (seen !== undefined) return seen;
    const visible = this.canWormSee(worm, x, y);
    cache.cells.set(cacheKey, visible);
    return visible;
  }

  /** Air-cell BFS distance from the worm's eyes, capped at SIGHT.range. */
  private corridorDistances(worm: Worm): Int32Array {
    const dist = (this.corridorDistBuf ??= new Int32Array(COLS * ROWS)).fill(-1);
    const maxSteps = Math.ceil(SIGHT.range / CELL);
    const queue = (this.corridorQueueBuf ??= new Int32Array(COLS * ROWS));
    let head = 0;
    let tail = 0;
    const startCx = Math.max(0, Math.min(COLS - 1, (worm.x / CELL) | 0));
    const startCy = Math.max(0, Math.min(ROWS - 1, ((worm.y - WORM.radius) / CELL) | 0));
    const start = startCy * COLS + startCx;
    dist[start] = 0;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++];
      const d = dist[i] + 1;
      if (d > maxSteps) continue;
      const cx = i % COLS;
      const cy = (i / COLS) | 0;
      const push = (j: number) => {
        if (j < 0 || j >= dist.length || dist[j] !== -1 || this.terrain.mask[j] !== 0) return;
        dist[j] = d;
        queue[tail++] = j;
      };
      if (cx > 0) push(i - 1);
      if (cx < COLS - 1) push(i + 1);
      if (cy > 0) push(i - COLS);
      if (cy < ROWS - 1) push(i + COLS);
    }
    return dist;
  }

  /** True while the active worm is inside the subsoil (rock above it). */
  get activeSubsoil(): boolean {
    const worm = this.activeWorm;
    return worm !== null && this.isSubsoil(worm.x, worm.y);
  }

  get activeAmmo(): Record<WeaponId, number> {
    return this.teams[this.activeTeam].ammo;
  }

  get projectilesInFlight(): readonly Projectile[] {
    return this.projectiles;
  }

  /** True while the shooter may still walk away after firing. */
  get retreatActive(): boolean {
    return this.retreatTimer > 0 && (this.phase === 'projectile' || this.phase === 'settle');
  }

  /** True while the CPU stands still and visibly slews its reticle to the plan. */
  get aiAiming(): boolean {
    const worm = this.activeWorm;
    return (
      worm !== null &&
      this.teams[this.activeTeam].isAi &&
      this.phase === 'aim' &&
      !this.hasFired &&
      this.aiPlan !== null &&
      this.moveDir === 0 &&
      !worm.rope
    );
  }

  logDebug(
    category: string,
    message: string,
    data?: Record<string, unknown>,
    actorType: 'cpu' | 'mob' | 'system' = 'system',
    actorId?: string,
    level: 'info' | 'warn' | 'error' = 'info',
  ): void {
    this.debugSeq += 1;
    this.debugLog.push({
      seq: this.debugSeq,
      sessionId: this.sessionId,
      matchId: this.matchId,
      t: Math.round(this.elapsed * 1000) / 1000,
      tick: this.tick,
      turn: this.turn,
      actorType,
      actorId,
      category,
      level,
      message,
      data,
    });
    if (this.debugLog.length > this.debugLogLimit) {
      this.debugLog.splice(0, this.debugLog.length - this.debugLogLimit);
    }
  }

  clearDebugLog(): void {
    this.debugLog = [];
    this.debugSeq = 0;
  }

  captureDebugSnapshot(reason: string): void {
    this.debugSnapshots.push({ reason, snapshot: this.snapshot() });
    if (this.debugSnapshots.length > this.debugSnapshotLimit) {
      this.debugSnapshots.splice(0, this.debugSnapshots.length - this.debugSnapshotLimit);
    }
  }

  clearDebugSnapshots(): void {
    this.debugSnapshots = [];
  }

  private settleWorms(): void {
    for (const team of this.teams) {
      for (const worm of team.worms) {
        if (!worm.alive || worm.onGround) continue;
        const ground = this.terrain.groundY(worm.x, worm.y - 6, Math.max(0, this.terrain.waterY - worm.y));
        if (ground !== null) worm.y = ground;
        worm.vx = 0;
        worm.vy = 0;
        worm.spin = 0;
        worm.rotation = 0;
        worm.launched = false;
        worm.onGround = true;
        worm.fallDistance = 0;
        worm.rope = null;
      }
    }
  }
  private beginTurn(first = false): void {
    // A turn never starts with a worm still mid-flight: land it where it stands.
    this.settleWorms();
    // Skip eliminated teams (no alive worms).
    if (!this.teams[this.activeTeam].worms.some((w) => w.alive)) {
      this.logDebug('turn.skip', 'Skipped eliminated team', { teamId: this.activeTeam }, 'system');
      if (this.teams.filter((t) => t.worms.some((w) => w.alive)).length <= 1) {
        const alive = this.teams.filter((t) => t.worms.some((w) => w.alive));
        this.finish(alive.length === 1 ? alive[0].id : null, 'wipeout');
        return;
      }
      this.activeTeam = this.nextAliveTeam(this.activeTeam);
      this.beginTurn(false);
      return;
    }
    const team = this.teams[this.activeTeam];
    this.hasActed.add(this.activeTeam);
    const next = this.nextAliveWorm(team);
    if (!next) {
      // Team fully eliminated mid-cycle.
      this.logDebug('turn.skip', 'Skipped eliminated team', { teamId: this.activeTeam }, 'system');
      if (this.teams.filter((t) => t.worms.some((w) => w.alive)).length <= 1) {
        const alive = this.teams.filter((t) => t.worms.some((w) => w.alive));
        this.finish(alive.length === 1 ? alive[0].id : null, 'wipeout');
        return;
      }
      this.activeTeam = this.nextAliveTeam(this.activeTeam);
      this.beginTurn(false);
      return;
    }
    this.activeWormId = next.id;
    this.logDebug('turn.start', 'Turn started', {
      teamId: team.id,
      teamName: team.name,
      wormId: next.id,
      wormName: next.name,
      x: next.x,
      y: next.y,
      wind: this.wind,
      timeLeft: this.timeLeft,
      first,
      revengeFocus: this.revengeFocusByTeam[team.id] ?? null,
      revengeTurns: this.revengeTurnsByTeam[team.id] ?? 0,
    }, team.isAi ? 'cpu' : 'system', next.id);
    this.captureDebugSnapshot('turn.start');
    this.lastWormByTeam[team.id] = next.id;
    // Decay revenge state for the acting team.
    const turns = (this.revengeTurnsByTeam[team.id] ?? 0) - 1;
    this.revengeTurnsByTeam[team.id] = Math.max(0, turns);
    if (turns <= 0) this.revengeFocusByTeam[team.id] = null;
    this.timeLeft = this.config.turnSeconds;
    this.phase = 'aim';
    this.power = 0;
    this.charging = false;
    this.weapon = 'bazooka';
    this.moveDir = 0;
    this.reelDir = 0;
    this.hasFired = false;
    this.settleTimer = 0;
    this.retreatTimer = 0;
    this.aiTimer = 0.9;
    this.aiPlan = null;
    this.aiStall = 0;
    this.aiLastX = -1;
    this.aiJumpDeadline = null;
    this.aiRopeDeadline = null;
    this.aiJumpCount = 0;
    this.aiRopeCount = 0;
    this.aiPlanAttempts = 0;
    this.aiFallbackX = null;
    this.aiFallbackRetry = 0;
    this.aiThinking = team.isAi;
    const maxWind = WIND_ACCEL[this.config.wind];
    this.wind = first ? 0 : (Math.round((this.rng() * 2 - 1) * maxWind) || 0);
    this.events.push({ type: 'turn', teamId: team.id, wormId: next.id });
  }

  private nextAliveWorm(team: Team): Worm | null {
    const currentIndex = team.worms.findIndex((w) => w.id === this.lastWormByTeam[team.id]);
    for (let i = 1; i <= team.worms.length; i += 1) {
      const candidate = team.worms[(currentIndex + i + team.worms.length) % team.worms.length];
      if (candidate.alive) return candidate;
    }
    return null;
  }

  private nextAliveTeam(from: number): number {
    const n = this.teams.length;
    for (let i = 1; i <= n; i += 1) {
      const idx = (from + i) % n;
      if (this.teams[idx].worms.some((w) => w.alive)) return idx;
    }
    return from;
  }

  setMove(dir: -1 | 0 | 1): void {
    this.moveDir = dir;
  }

  setReel(dir: -1 | 0 | 1): void {
    this.reelDir = dir;
  }

  /** Record a move only when the direction changes, so a held key does not flood the log. */
  recordMove(dir: -1 | 0 | 1): void {
    if (dir === this.moveDir) return;
    this.record({ type: 'move', dir });
  }

  /** Record a reel only when the direction changes, for the same reason. */
  recordReel(dir: -1 | 0 | 1): void {
    if (dir === this.reelDir) return;
    this.record({ type: 'reel', dir });
  }

  /**
   * Snapshot the current aim/power into the log. Call before every fire or
   * release so a replay reproduces the shot without local state (issue #280).
   */
  recordShotState(): void {
    const worm = this.activeWorm;
    if (!worm || !worm.alive) return;
    this.record({ type: 'aimAt', angle: worm.aimAngle });
    this.record({ type: 'setPower', power: this.power });
  }

  /** Player rope input (duel). Action mode drives the rope via ActionInput. */
  useRope(): void {
    if (this.actionMode) return;
    if (this.teams[this.activeTeam].isAi) return;
    this.toggleRope(this.activeWorm!);
  }

  /**
   * Attach or release a worm's rope (#517). Duel callers pass the active worm
   * and keep the turn gates; action callers pass any controlled worm and the
   * phase/charging gates are skipped (continuous play has no turn state).
   */
  private toggleRope(worm: Worm): void {
    if (!worm || !worm.alive || this.phase === 'gameover' || this.charging) return;
    if (worm.rope) {
      this.releaseRope(worm);
      return;
    }
    if (!this.actionMode && this.phase !== 'aim' && !this.retreatActive) return;
    const anchor = this.ropeAnchor(worm);
    if (!anchor) return;
    const dx = worm.x - anchor.x;
    const dy = worm.y - 14 - anchor.y;
    const length = Math.hypot(dx, dy);
    if (length < ROPE.minLength || length > ROPE.range) return;
    worm.rope = {
      anchorX: anchor.x,
      anchorY: anchor.y,
      length,
      angle: Math.atan2(dx, dy),
      angularVelocity: 0,
    };
    worm.vx = 0;
    worm.vy = 0;
    worm.onGround = false;
    worm.fallDistance = 0;
    if (!this.actionMode) this.reelDir = 0;
    this.events.push({ type: 'rope', x: anchor.x, y: anchor.y, wormId: worm.id });
  }

  /** First solid point on the aim ray, within rope range. */
  private ropeAnchor(worm: Worm): { x: number; y: number } | null {
    const originX = worm.x;
    const originY = worm.y - 14;
    const dirX = Math.cos(worm.aimAngle);
    const dirY = Math.sin(worm.aimAngle);
    for (let distance = 8; distance <= ROPE.range; distance += 4) {
      const x = originX + dirX * distance;
      const y = originY + dirY * distance;
      if (this.terrain.isSolid(x, y)) return { x, y };
    }
    return null;
  }

  private releaseRope(wormArg?: Worm): void {
    const worm = wormArg ?? this.activeWorm;
    if (!worm?.rope) return;
    const rope = worm.rope;
    worm.rope = null;
    worm.onGround = false;
    worm.fallDistance = 0;
    worm.vx = rope.length * Math.cos(rope.angle) * rope.angularVelocity;
    worm.vy = -rope.length * Math.sin(rope.angle) * rope.angularVelocity;
    if (!this.actionMode) this.reelDir = 0;
  }

  private clearRopes(): void {
    for (const team of this.teams) for (const worm of team.worms) worm.rope = null;
  }

  aimBy(delta: number): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase !== 'aim') return;
    worm.aimAngle = clampAngle(worm.aimAngle + delta);
    worm.facing = Math.cos(worm.aimAngle) >= 0 ? 1 : -1;
  }

  /** Absolute aim in radians, clamped to the same arc as pointer input. */
  setAim(angle: number): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase !== 'aim') return;
    worm.aimAngle = clampAngle(angle);
    worm.facing = Math.cos(worm.aimAngle) >= 0 ? 1 : -1;
  }

  /** Charge level, clamped to the range pointer input can produce. */
  setPower(power: number): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase !== 'aim') return;
    this.power = Math.min(1, Math.max(0, power));
  }

  /** Apply an input and keep it in the log for replay. */
  record(action: GameAction): void {
    this.log.push({ tick: this.tick, action });
    this.applyAction(action);
  }

  /** Same path as `record`, without logging. A replay drives the engine through here. */
  applyAction(action: GameAction): void {
    switch (action.type) {
      case 'move':
        this.setMove(action.dir);
        break;
      case 'aim':
        this.aimBy(action.delta);
        break;
      case 'aimAt':
        this.setAim(action.angle);
        break;
      case 'setPower':
        this.setPower(action.power);
        break;
      case 'jump':
        this.jump(action.dir);
        break;
      case 'rope':
        this.useRope();
        break;
      case 'reel':
        this.setReel(action.dir);
        break;
      case 'weapon':
        this.selectWeapon(action.id);
        break;
      case 'startCharge':
        this.startCharge();
        break;
      case 'releaseCharge':
        this.releaseCharge();
        break;
      case 'fire':
        this.fire();
        break;
      case 'endTurn':
        this.endTurn();
        break;
    }
  }

  setAimFromPoint(x: number, y: number): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase !== 'aim') return;
    const angle = Math.atan2(y - (worm.y - 14), x - worm.x);
    worm.aimAngle = clampAngle(angle);
    worm.facing = Math.cos(worm.aimAngle) >= 0 ? 1 : -1;
  }

  startCharge(): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm?.alive || this.phase !== 'aim' || this.teams[this.activeTeam].isAi || this.hasFired || worm.rope) return;
    this.charging = true;
    this.power = Math.max(this.power, 0);
  }

  releaseCharge(): void {
    if (this.actionMode || !this.charging) return;
    this.charging = false;
    this.fire();
  }

  cancelCharge(): void {
    this.charging = false;
    this.power = 0;
  }

  selectWeapon(id: WeaponId): void {
    if (this.actionMode) return;
    if (this.phase !== 'aim' || this.activeWorm?.rope) return;
    const ammo = this.teams[this.activeTeam].ammo[id];
    if (WEAPONS[id].ammo !== null && ammo <= 0) return;
    this.weapon = id;
  }

  /** Player jump input. The AI uses `aiJump`; this guard is authoritative against stale UI snapshots. */
  jump(dir: -1 | 0 | 1 = this.moveDir): void {
    if (this.actionMode) return;
    if (this.teams[this.activeTeam].isAi) return;
    if (this.activeWorm?.rope) {
      this.releaseRope(this.activeWorm);
      return;
    }
    this.applyJump(dir);
  }

  private aiJump(dir: -1 | 0 | 1): void {
    this.applyJump(dir);
  }

  private applyJump(dir: -1 | 0 | 1): void {
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase === 'gameover' || !worm.onGround) return;
    worm.vx = dir * WORM.jumpPush;
    worm.vy = -WORM.jumpVelocity;
    const keepPlannedAim =
      this.teams[worm.teamId].isAi && worm.id === this.activeWormId && this.aiPlan !== null;
    if (dir !== 0 && worm.facing !== dir && !keepPlannedAim) {
      worm.facing = dir;
      worm.aimAngle = mirrorAngle(worm.aimAngle);
    }
    worm.onGround = false;
    worm.fallDistance = 0;
    this.events.push({ type: 'jump', x: worm.x, y: worm.y, wormId: worm.id });
  }

  fire(): void {
    if (this.actionMode) return;
    const worm = this.activeWorm;
    if (!worm || !worm.alive || this.phase !== 'aim' || this.hasFired || worm.launched) return;
    if (worm.rope) this.releaseRope(worm);
    const team = this.teams[this.activeTeam];
    const weapon = WEAPONS[this.weapon];
    if (weapon.ammo !== null && team.ammo[this.weapon] <= 0) return;

    if (weapon.kind === 'utility') {
      if (weapon.ammo !== null) team.ammo[this.weapon] -= 1;
      this.hasFired = true;
      this.charging = false;
      if (weapon.heal) worm.hp = Math.min(worm.maxHp, worm.hp + weapon.heal);
      if (weapon.shield) worm.hp = Math.min(worm.maxHp + (weapon.shield ?? 0), worm.hp + (weapon.shield ?? 0));
      this.events.push({ type: 'fire', x: worm.x, y: worm.y - 14, angle: worm.aimAngle, weapon: this.weapon, teamId: team.id, wormId: worm.id });
      this.finishTurn();
      return;
    }

    const power = Math.max(0.12, this.power);
    const angle = worm.aimAngle;
    const speed = weapon.speedMin + (weapon.speedMax - weapon.speedMin) * power;

    if (weapon.ammo !== null) team.ammo[this.weapon] -= 1;
    this.hasFired = true;
    this.charging = false;
    this.phase = 'projectile';
    this.retreatTimer = RETREAT_SECONDS;

    if (weapon.kind === 'drop') {
      this.projectiles.push({
        id: (this.projectileId += 1),
        weapon: this.weapon,
        teamId: team.id,
        shooterId: worm.id,
        x: worm.x,
        y: worm.y - 8,
        vx: 0,
        vy: 0,
        age: 0,
        fuse: weapon.fuse,
        trailTimer: 0,
      });
      this.events.push({ type: 'fire', x: worm.x, y: worm.y - 8, angle, weapon: this.weapon, teamId: team.id, wormId: worm.id });
    } else {
      const muzzleX = worm.x + Math.cos(angle) * 18;
      const muzzleY = worm.y - 14 + Math.sin(angle) * 18;
      this.projectiles.push({
        id: (this.projectileId += 1),
        weapon: this.weapon,
        teamId: team.id,
        shooterId: worm.id,
        x: muzzleX,
        y: muzzleY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        fuse: weapon.fuse,
        trailTimer: 0,
      });
      this.events.push({ type: 'fire', x: muzzleX, y: muzzleY, angle, weapon: this.weapon, teamId: team.id, wormId: worm.id });
      if (this.weapon === 'shotgun') {
        this.events.push({ type: 'shotgun', x: muzzleX, y: muzzleY, angle });
        // Second shell with a slight spread (two-shot, like Worms).
        const spread = SHOTGUN.spread;
        const speed2 = speed;
        this.projectiles.push({
          id: (this.projectileId += 1),
          weapon: this.weapon,
          teamId: team.id,
          shooterId: worm.id,
          x: muzzleX,
          y: muzzleY,
          vx: Math.cos(angle + spread) * speed2,
          vy: Math.sin(angle + spread) * speed2,
          age: 0,
          fuse: weapon.fuse,
          trailTimer: 0,
        });
      }
    }
    // Muzzle noise wakes nearby mobs that can see the flash.
    this.alertNearbyMobs(worm.x, worm.y - 14, MOB.shotNoiseThreat, team.id);
  }

  endTurn(): void {
    if (this.actionMode) return;
    if (this.phase !== 'aim' || this.charging) return;
    this.finishTurn();
  }

  surrender(): void {
    if (this.phase === 'gameover') return;
    const survivors = this.teams.filter((t) => t.id !== this.activeTeam && t.worms.some((w) => w.alive));
    this.finish(survivors.length === 1 ? survivors[0].id : null, 'surrender');
  }

  /**
   * Lottery for which teams start in the caverns (#425). Uses its own stream so
   * two-team layouts and the shared loot/mob sequence never shift.
   */
  private caveSpawnPlan(teamCount: number, wormsPerTeam: number): Map<number, TerrainChamber> {
    const plan = new Map<number, TerrainChamber>();
    if (teamCount < 3) return plan;
    const minWidth = (wormsPerTeam - 1) * 40 + 80;
    const chambers = this.terrain.chambers.filter((chamber) => chamber.width >= minWidth);
    if (chambers.length === 0) return plan;
    const rng = mulberry32((this.config.seed ^ 0xca7ecafe) >>> 0);
    const wanted = teamCount === 3 ? 1 : rng() < 0.5 ? 1 : 2;
    const teams = Array.from({ length: teamCount }, (_, i) => i);
    for (let i = teams.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [teams[i], teams[j]] = [teams[j], teams[i]];
    }
    const used: TerrainChamber[] = [];
    const spread = (chamber: TerrainChamber) => ((wormsPerTeam - 1) / 2) * this.caveSpan(chamber, wormsPerTeam);
    for (const team of teams) {
      if (plan.size >= wanted) break;
      // Gap between the worm lines, not just the chamber centres.
      const chamber = chambers.find((c) => used.every((u) => Math.abs(u.x - c.x) >= CAVE_TEAM_GAP + spread(u) + spread(c)));
      if (!chamber) continue;
      plan.set(team, chamber);
      used.push(chamber);
    }
    return plan;
  }

  /** Horizontal spread of a team lined up on a chamber floor. */
  private caveSpan(chamber: TerrainChamber, wormsPerTeam: number): number {
    return Math.min(95, Math.max(40, (chamber.width - 80) / Math.max(1, wormsPerTeam - 1)));
  }

  /** Floor under x near the chamber's own floor; null when the probe lands on another level. */
  private caveFloor(chamber: TerrainChamber, x: number): number | null {
    const floor = this.terrain.groundY(x, chamber.y - 30, 60);
    return floor !== null && Math.abs(floor - chamber.y) <= 24 ? floor : null;
  }

  /** Nearest walkable floor spot to `desiredX` inside the team's line and the chamber; its centre as last resort. */
  private caveSpawnSpot(chamber: TerrainChamber, desiredX: number, reach: number, taken: readonly number[]): { x: number; y: number } {
    const minX = Math.max(chamber.x - reach, chamber.x - chamber.width / 2 + 8);
    const maxX = Math.min(chamber.x + reach, chamber.x + chamber.width / 2 - 8);
    const free = (x: number) => taken.every((other) => Math.abs(other - x) >= 22);
    // The worm body is 22 px wide: a clear centre column can still clip a wall.
    const bodyClear = (x: number, floor: number) => {
      for (const dy of [4, 8, 12, 16, 20, 22]) {
        if (this.terrain.isSolid(x, floor - dy) || this.terrain.isSolid(x - WORM.radius, floor - dy) || this.terrain.isSolid(x + WORM.radius, floor - dy)) return false;
      }
      return true;
    };
    const scan = (maxDeviation: number, respectTaken: boolean, respectReach: boolean): { x: number; y: number } | null => {
      const lo = respectReach ? minX : chamber.x - chamber.width / 2 + 8;
      const hi = respectReach ? maxX : chamber.x + chamber.width / 2 - 8;
      for (let step = 0; step <= chamber.width; step += 8) {
        for (const candidate of step === 0 ? [desiredX] : [desiredX - step, desiredX + step]) {
          const x = Math.round(Math.max(lo, Math.min(hi, candidate)));
          if (respectTaken && !free(x)) continue;
          const floor = this.terrain.groundY(x, chamber.y - 30, 60);
          if (floor !== null && Math.abs(floor - chamber.y) <= maxDeviation && bodyClear(x, floor)) return { x, y: floor };
        }
      }
      return null;
    };
    // Prefer the chamber's own floor and a free spot; widen only when nothing fits.
    return scan(24, true, true) ?? scan(30, true, true) ?? scan(Infinity, true, false) ?? scan(Infinity, false, false)
      ?? { x: chamber.x, y: this.terrain.groundY(chamber.x, chamber.y - 30, 60) ?? chamber.y };
  }

  /** Shaft mouths swallow spawns into the caverns; keep the openings clear. */
  private clearOfShafts(x: number, minDist = 48): boolean {
    return this.terrain.shafts.every((s) => Math.abs(s - x) >= minDist);
  }

  private spawnLoot(): void {
    const rng = this.rng;
    const ground = (x: number) => this.terrain.surfaceGroundY(x) ?? 470;
    // Keep loot clear of worm spawn bands so mines cannot arm on turn 1.
    const clearX = (minDist: number) => {
      for (let tries = 0; tries < 40; tries += 1) {
        const x = 200 + rng() * (WORLD_W - 400);
        if (this.clearOfShafts(x) && this.teams.every((t) => t.worms.every((w) => Math.abs(w.x - x) >= minDist))) return x;
      }
      return 200 + rng() * (WORLD_W - 400);
    };
    for (let i = 0; i < 6; i += 1) {
      const x = clearX(70);
      this.loot.push({ id: ++this.lootId, x, y: ground(x) - 12, vx: 0, vy: 0, kind: 'ammo', armed: false, fuse: 0, ammoGrant: 1 });
    }
    for (let i = 0; i < 4; i += 1) {
      const x = clearX(70);
      this.loot.push({ id: ++this.lootId, x, y: ground(x) - 12, vx: 0, vy: 0, kind: 'mine', armed: false, fuse: 1.5, ammoGrant: 0 });
    }
    for (let i = 0; i < 3; i += 1) {
      const x = clearX(70);
      this.loot.push({ id: ++this.lootId, x, y: ground(x) - 12, vx: 0, vy: 0, kind: 'secret', armed: false, fuse: 0, ammoGrant: 2 });
    }
    // Vest plate pickups only exist in action mode (#512): spawning them in a
    // duel would change the seeded loot stream for turn-based matches.
    if (this.actionMode) {
      for (let i = 0; i < 4; i += 1) {
        const x = clearX(70);
        this.loot.push({ id: ++this.lootId, x, y: ground(x) - 12, vx: 0, vy: 0, kind: 'plate', armed: false, fuse: 0, ammoGrant: 0 });
      }
    }
    // Cavern crates give a team that starts underground something to fight for.
    // Only multi-team matches have cave teams, so two-team draws are unchanged.
    for (const chamber of this.caveTeams.values()) {
      const crates = 1 + (rng() < 0.5 ? 1 : 0);
      for (let i = 0; i < crates; i += 1) {
        for (let tries = 0; tries < 4; tries += 1) {
          const x = chamber.x + (rng() - 0.5) * Math.max(20, chamber.width - 60);
          const y = this.caveFloor(chamber, x);
          if (y === null) continue;
          if (this.teams.some((t) => t.worms.some((w) => Math.hypot(w.x - x, w.y - y) < 70))) continue;
          if (this.loot.some((item) => Math.hypot(item.x - x, item.y - (y - 12)) < 48)) continue;
          this.loot.push({ id: ++this.lootId, x, y: y - 12, vx: 0, vy: 0, kind: i === 0 ? 'ammo' : 'secret', armed: false, fuse: 0, ammoGrant: i === 0 ? 1 : 2 });
          break;
        }
      }
    }
  }

  private updateLoot(dt: number): void {
    const teamOf = (w: { teamId: number }) => this.teams[w.teamId];
    for (const item of this.loot) {
      this.stepLoot(item, dt);
      if (item.kind === 'mine') {
        if (!item.armed) {
          for (const t of this.teams) for (const w of t.worms) {
            if (!w.alive) continue;
            const dx = w.x - item.x; const dy = w.y - item.y;
            // Proximity fuse with line of sight: a worm in a tunnel below
            // must not set off a mine on the surface through solid rock.
            // The chest (not the feet grazing the floor) is the seen point.
            if (Math.hypot(dx, dy) <= 80 && this.losClear(item.x, item.y, w.x, w.y - 12)) {
              if (!item.armed) item.armedByTeam = w.teamId;
              item.armed = true;
            }
          }
        }
        if (item.armed) {
          item.fuse -= dt;
          if (item.fuse <= 0) {
            this.detonateMine(item, new Set(), this.actionMode ? (item.armedByTeam ?? null) : this.activeTeam);
            if ((this.phase as string) === 'gameover') return;
          }
        }
      }
    }
    // pickup
    for (const t of this.teams) for (const w of t.worms) {
      if (!w.alive) continue;
      for (const item of this.loot) {
        if (item.x < 0) continue;
        if (item.kind === 'mine') continue;
        const d = Math.hypot(w.x - item.x, w.y - item.y);
        if (d <= 28) {
          if (item.kind === 'ammo') {
            // Grant a finite weapon (grenade) so crates are not a no-op.
            if (this.actionMode) {
              const ammo = this.actionAmmoOf(w);
              ammo.grenade = (ammo.grenade ?? 0) + item.ammoGrant;
            } else {
              teamOf(w).ammo.grenade += item.ammoGrant;
            }
          } else if (item.kind === 'secret') {
            w.hp = Math.min(w.maxHp, w.hp + 20);
          } else if (item.kind === 'plate' && this.actionMode) {
            const maxVest = ACTION.maxVestPlates * ACTION.plateDurability;
            if (w.vest >= maxVest) continue;
            w.vest = Math.min(maxVest, w.vest + ACTION.plateDurability);
          }
          this.events.push({ type: 'loot', x: item.x, y: item.y, wormId: w.id });
          item.x = -10000; // consumed
        }
      }
    }
    // remove consumed
    this.loot = this.loot.filter((l) => l.x >= 0);
  }

  /** Items obey gravity and settle on terrain, so a crater makes them drop. */
  private stepLoot(item: LootItem, dt: number): void {
    if (item.x < 0) return;
    item.vy += LOOT.gravity * dt;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(item.vx * dt), Math.abs(item.vy * dt)) / 5));
    for (let i = 0; i < steps; i += 1) {
      const nextX = worldClamp(item.x + (item.vx * dt) / steps, LOOT.radius, WORLD_W - LOOT.radius);
      if (nextX === LOOT.radius || nextX === WORLD_W - LOOT.radius || this.terrain.isSolid(nextX, item.y)) {
        item.vx = 0;
      } else {
        item.x = nextX;
      }
      const nextY = item.y + (item.vy * dt) / steps;
      if (this.terrain.isSolid(item.x, nextY + LOOT.radius)) {
        const ground = this.terrain.groundY(item.x, nextY - 12, 24);
        item.y = (ground ?? nextY + LOOT.radius) - LOOT.radius;
        const impact = Math.abs(item.vy);
        item.vy = impact > LOOT.bounceSpeed ? -item.vy * LOOT.restitution : 0;
        if (item.vy === 0) {
          item.vx *= LOOT.friction;
          if (Math.abs(item.vx) < 4) item.vx = 0;
        }
        break;
      }
      item.y = nextY;
      if (item.y > this.terrain.waterY - LOOT.radius) {
        // Rest on the water surface instead of sinking.
        item.y = this.terrain.waterY - LOOT.radius;
        item.vy = 0;
        item.vx *= LOOT.friction;
        if (Math.abs(item.vx) < 4) item.vx = 0;
        break;
      }
    }
  }

  /** Blasts throw nearby loot, same as worms. */
  private blastLoot(x: number, y: number, radius: number, scale = 1): void {
    for (const item of this.loot) {
      if (item.x < 0) continue;
      const dx = item.x - x;
      const dy = item.y - y;
      const distance = Math.hypot(dx, dy);
      if (distance > radius) continue;
      const dirX = distance === 0 ? 0 : dx / distance;
      const dirY = distance === 0 ? -1 : dy / distance;
      const push = LOOT.blastSpeed * scale * (1 - distance / radius);
      item.vx += dirX * push;
      item.vy += dirY * push - 60;
    }
  }

  /** One mob with its alarm state at rest; spawns differ only in position. */
  private newMob(x: number, y: number): Mob {
    return {
      id: ++this.mobId,
      x,
      y,
      vx: 0,
      vy: 0,
      onGround: true,
      fallDistance: 0,
      launched: false,
      rotation: 0,
      spin: 0,
      jumpAttempts: 0,
      hp: MOB.maxHp,
      maxHp: MOB.maxHp,
      damage: MOB.damage,
      speed: MOB.speed,
      radius: MOB.radius,
      alive: true,
      moveDir: 0,
      moveLeft: 0,
      moveSpent: 0,
      threat: 0,
      alertX: x,
      alertTeam: null,
      alertAge: MOB.alertMemory,
      fear: 0,
    };
  }

  private spawnMobs(): void {
    const rng = this.rng;
    const ground = (x: number) => this.terrain.surfaceGroundY(x) ?? 470;
    const teamSize = this.config.wormsPerTeam ?? 3;
    const count = teamSize * 4;
    const center = WORLD_W / 2;
    // Mobs are subsoil creatures (#480): on cave maps they all spawn below
    // the crust and climb out over turns; the surface band below is only the
    // fallback (island has no caverns, or the subsoil runs out of room).
    let placed = this.terrain.chambers.length > 0 ? this.spawnSubsoilMobs(count) : 0;
    for (let i = placed; i < count; i += 1) {
      let x = center;
      const isClear = (candidate: number) => {
        const clearOfWorms = this.teams.every((t) => t.worms.every((w) => Math.abs(w.x - candidate) >= 60));
        const clearOfMobs = this.mobs.every((m) => Math.abs(m.x - candidate) >= 48);
        const clearOfMines = this.loot.every((item) => item.kind !== 'mine' || Math.abs(item.x - candidate) >= 48);
        return clearOfWorms && clearOfMobs && clearOfMines && this.clearOfShafts(candidate);
      };
      for (let tries = 0; tries < 40; tries += 1) {
        const cand = center + (rng() - 0.5) * 1200;
        if (isClear(cand)) { x = cand; break; }
      }
      if (!isClear(x)) {
        // Band full: step outward from it so the mob stays as close to the
        // encounter as the 48 px spacing allows instead of stacking at center.
        for (let step = 48; step < WORLD_W; step += 48) {
          const left = center - 600 - step;
          const right = center + 600 + step;
          if (left >= 60 && isClear(left)) { x = left; break; }
          if (right <= WORLD_W - 60 && isClear(right)) { x = right; break; }
        }
      }
      x = Math.max(60, Math.min(WORLD_W - 60, x));
      this.mobs.push(this.newMob(x, ground(x) - MOB.radius));
    }

  }

  /**
   * First standable tunnel floor under the crust at a column (#480): the
   * air-to-solid transition below CRUST_MIN, with mob-height air above it.
   * The surface top is excluded by the crust offset; deeper levels follow
   * when a shallower interior is too low at this x.
   */
  private tunnelFloorsAt(x: number): number[] {
    const surface = this.terrain.surfaceGroundY(x);
    if (surface === null) return [];
    const floors: number[] = [];
    let inAir = false;
    for (let y = surface + CRUST_MIN; y < this.terrain.waterY - MOB.radius * 2; y += 4) {
      if (!this.terrain.isSolid(x, y)) {
        inAir = true;
      } else if (inAir) {
        if (this.mobFits(x, y)) floors.push(y);
        inAir = false;
      }
    }
    return floors;
  }

  /**
   * Place up to `count` mobs underground (#480): chamber floors first
   * (widest first), then tunnel floors anywhere. Spots keep 48 px from other
   * mobs/loot, CAVE_MOB_GAP from worms, and clear of shaft mouths and
   * cave-team chambers so nobody wakes at a worm's feet (#425).
   */
  private spawnSubsoilMobs(count: number): number {
    const rng = this.rng;
    let placed = 0;
    const clearSpot = (x: number, y: number) =>
      this.clearOfShafts(x) &&
      !this.teams.some((t) => t.worms.some((w) => Math.hypot(w.x - x, w.y - y) < CAVE_MOB_GAP)) &&
      !this.loot.some((item) => Math.hypot(item.x - x, item.y - y) < 48) &&
      !this.mobs.some((mob) => Math.hypot(mob.x - x, mob.y - y) < 48);
    const caveChambers = new Set(this.caveTeams.values());
    for (const chamber of this.terrain.chambers) {
      if (placed >= count) break;
      if (caveChambers.has(chamber)) continue;
      for (let tries = 0; tries < 40 && placed < count; tries += 1) {
        const x = chamber.x + (rng() - 0.5) * Math.max(20, chamber.width - 60);
        const floor = this.caveFloor(chamber, x);
        if (floor === null || !this.mobFits(x, floor)) continue;
        const y = floor - MOB.radius;
        if (!clearSpot(x, y)) continue;
        this.mobs.push(this.newMob(x, y));
        placed += 1;
      }
    }
    // Tunnel pass in two phases (#480 review): shallowest fitting floor
    // first (the original distribution), then deeper floors at the same x
    // when the shallow spot is taken. Cave-team chambers are excluded in
    // both phases.
    for (const deeper of [false, true]) {
      for (let tries = 0; tries < 300 && placed < count; tries += 1) {
        const x = 60 + rng() * (WORLD_W - 120);
        if (Array.from(caveChambers).some((c) => Math.abs(x - c.x) <= c.width / 2)) continue;
        const floors = this.tunnelFloorsAt(x);
        const candidates = deeper ? floors : floors.slice(0, 1);
        for (const floor of candidates) {
          if (placed >= count) break;
          const y = floor - MOB.radius;
          if (!clearSpot(x, y)) continue;
          this.mobs.push(this.newMob(x, y));
          placed += 1;
        }
      }
    }
    return placed;
  }

  private hostilePhase(): void {
    this.logDebug('mob.phase', 'Hostile phase started', {
      aliveMobs: this.mobs.filter((m) => m.alive).length,
      aliveWorms: this.teams.flatMap((t) => t.worms).filter((w) => w.alive).length,
    }, 'system');
    // One floor-graph cache for every mob path planned this phase (#480);
    // terrain changes between turns, so it never outlives the phase.
    const mobFloorCache = new Map<number, number[]>();
    const mobArcCache = new Map<string, MobArcCacheEntry>();
    for (const mob of this.mobs) {
      if (!mob.alive) continue;
      const seen = this.senseWorms(mob);
      this.raiseProximityAlarm(mob, seen);
      if (this.fleeIfScared(mob)) continue;
      const target = this.retaliationTarget(mob, seen) ?? this.huntTarget(seen);
      if (!target) {
        mob.moveDir = 0;
        mob.moveLeft = 0;
        mob.fleeing = false;
        this.logDebug('mob.idle', 'Mob found no target', {
          mobId: mob.id,
          x: mob.x,
          y: mob.y,
          threat: Math.round(mob.threat * 100) / 100,
        }, 'mob', `mob-${mob.id}`);
        continue;
      }
      this.orderMob(mob, target, mobFloorCache, seen, mobArcCache);
    }
    this.captureDebugSnapshot('mob.phase');
    this.checkWipeout();
  }

  /** Live worms the mob could consider, with sight and bite flags. */
  private senseWorms(mob: Mob): MobSenses[] {
    const seen: MobSenses[] = [];
    for (const t of this.teams) for (const w of t.worms) {
      if (!w.alive) continue;
      // A cave team that has not played yet is not a mob target: the spawn
      // gap alone cannot survive the mob's walk between turns (#425).
      if (this.caveTeams.has(t.id) && !this.hasActed.has(t.id)) continue;
      const d = Math.hypot(w.x - mob.x, w.y - mob.y);
      const visible = d <= MOB.senseRange && this.mobHasLineOfSight(mob, w, d);
      seen.push({ w, d, visible, canAttack: d <= MOB.attackRange && visible });
    }
    return seen;
  }

  /** Old hunt order: a worm in bite range first, then the nearest one. */
  private huntTarget(seen: MobSenses[]): MobSenses | null {
    let best: MobSenses | null = null;
    for (const v of seen) {
      if (!best || (v.canAttack && !best.canAttack) || (v.canAttack === best.canAttack && v.d < best.d)) {
        best = v;
      }
    }
    return best;
  }

  /** Proximity tops up the alarm only for a worm it can see and walk to. */
  private raiseProximityAlarm(mob: Mob, seen: MobSenses[]): void {
    let nearest: MobSenses | null = null;
    for (const v of seen) {
      if (!v.visible || !mobReachable(this.terrain, mob, v.w)) continue;
      if (!nearest || v.d < nearest.d) nearest = v;
    }
    if (!nearest) return;
    const proximity = MOB.proximityThreat * (1 - 0.6 * (nearest.d / MOB.senseRange));
    if (proximity <= mob.threat) return;
    mob.threat = proximity;
    mob.alertX = nearest.w.x;
    mob.alertTeam = nearest.w.teamId;
    mob.alertAge = 0;
  }

  /** Fear scales with lost HP; returns true when the mob fled this phase. */
  private fleeIfScared(mob: Mob): boolean {
    const hpRatio = mob.hp / mob.maxHp;
    mob.fear = hpRatio < MOB.fearHp ? 1 - hpRatio / MOB.fearHp : 0;
    // Fear only tips the balance: a calm full-HP mob still hunts.
    if (mob.threat * (0.5 + mob.fear) < MOB.fleeThreshold) return false;
    const wasFleeing = mob.fleeing ?? false;
    mob.fleeing = true;
    mob.moveDir = mob.x >= mob.alertX ? 1 : -1;
    this.mobPaths.delete(mob.id);
    mob.moveLeft = mob.speed * MOB.orderSeconds;
    mob.moveSpent = 0;
    mob.jumpAttempts = 0;
    if (!wasFleeing && mob.alertTeam !== null) {
      this.events.push({ type: 'mobFear', x: mob.x, y: mob.y, alertTeam: mob.alertTeam });
    }
    this.logDebug('mob.flee', 'Mob flees', {
      mobId: mob.id,
      threat: Math.round(mob.threat * 100) / 100,
      fear: Math.round(mob.fear * 100) / 100,
      fromX: Math.round(mob.alertX),
      direction: mob.moveDir,
    }, 'mob', `mob-${mob.id}`);
    return true;
  }

  /**
   * The remembered source when the mob can see and reach it, ranked like the
   * hunt (bite first, then nearest) instead of by worm array order.
   */
  private retaliationTarget(mob: Mob, seen: MobSenses[]): MobSenses | null {
    let revenge: MobSenses | null = null;
    for (const v of seen) {
      if (!v.visible || v.w.teamId !== mob.alertTeam) continue;
      if (!v.canAttack && !mobReachable(this.terrain, mob, v.w)) continue;
      if (!revenge || (v.canAttack && !revenge.canAttack) || (v.canAttack === revenge.canAttack && v.d < revenge.d)) {
        revenge = v;
      }
    }
    return revenge;
  }

  /**
   * Nearest launch point in a jump edge's window whose exact arc
   * validates from the floor there (#487, walk-to-launch): scans the
   * 64px window from the landing column, taking the floor top nearest
   * the takeoff floor at each column within the ±8px gate, and returns
   * the passing position closest to the mob (excluding spots that
   * already failed from the mob's actual feet).
   */
  private findJumpLaunch(
    fromX: number,
    edgeDir: number,
    landX: number,
    landFloor: number,
    takeoffFloor: number,
    failed: number[],
  ): number | null {
    let best: number | null = null;
    let bestDist = Infinity;
    for (let x = landX - edgeDir * 64; edgeDir > 0 ? x <= landX : x >= landX; x += edgeDir * 2) {
      if (failed.some((f) => Math.abs(f - x) <= 1)) continue;
      // Validate from the feet the mob will actually stand on at x (the
      // grounded glue's probe, #495): probing segment tops ±8px found
      // launch points the flown arc could never take (a hint inside the
      // landing face, or arcs valid only from a feet level the mob's
      // ground snap never gives), and the mob oscillated at the face
      // between re-searched hints forever (highlands4242 west stall).
      const launchFeet = this.terrain.groundY(
        x,
        Math.max(0, takeoffFloor - MOB.groundProbe),
        MOB.supportRange + MOB.maxGroundStep,
      );
      if (launchFeet === null || Math.abs(launchFeet - takeoffFloor) > 8) continue;
      // The mob must be able to stand at the hint: a point inside the
      // landing face passes the feet probe from above but can never be
      // stood on, and the mob presses the face forever (#495).
      if (!mobBodyClear(this.terrain, x, launchFeet - MOB.radius)) continue;
      for (const candidate of mobJumpCarries(Math.abs(landX - x))) {
        if (mobJumpArcClear(this.terrain, x, launchFeet, edgeDir as -1 | 1, candidate, landX, landFloor) !== null) {
          const d = Math.abs(x - fromX);
          if (d < bestDist) {
            best = x;
            bestDist = d;
          }
          break;
        }
      }
    }
    return best;
  }

  /**
   * Steer a grounded mob along its planned route (#480): drop reached nodes
   * (same column, feet within a supported step of the node floor) and head
   * for the next — including turning back for a junction it overshot within
   * the turn, which a per-turn fixed direction cannot do.
   */
  private steerMobByPath(mob: Mob): void {
    const state = this.mobPaths.get(mob.id);
    if (!state) return;
    const { nodes } = state;
    const cx = Math.floor(mob.x / 4);
    const feet = mob.y + mob.radius;
    while (state.idx < nodes.length) {
      const node = nodes[state.idx];
      const atNode = node.cx === cx && Math.abs(feet - node.floor) <= MOB.maxGroundStep;
      // Passed: beyond the node's column in its travel direction while at
      // its floor level (e.g. landed on the slab past the jump node). The
      // level check matters: crossing a drop node's column on the slab
      // above it must not count as reaching it (#480 desert).
      const travelDir =
        state.idx > 0
          ? Math.sign(node.cx - nodes[state.idx - 1].cx)
          : nodes.length > 1
            ? Math.sign(nodes[1].cx - node.cx)
            : 0;
      const passed =
        Math.abs(feet - node.floor) <= MOB.maxGroundStep &&
        ((travelDir > 0 && cx > node.cx) || (travelDir < 0 && cx < node.cx));
      if (atNode || passed) {
        // Overshoot node (#487): this node reverses the route direction
        // and the edge after the reversal is a jump that has not fired
        // yet — its validated launch point can lie a few px past this
        // node's column in the incoming direction (the via-east route
        // to a westward shaft jump). Dropping the node here would turn
        // the mob back before it ever reaches that launch point, so
        // keep walking the incoming direction; the jump loop below
        // fires as soon as the exact arc validates, and the seat
        // advance then skips past the spent nodes.
        const after = nodes[state.idx + 1];
        const jumpNode = nodes[state.idx + 2];
        if (after && jumpNode && state.idx > 0) {
          const inDir = Math.sign(node.cx - nodes[state.idx - 1].cx);
          const outDir = Math.sign(after.cx - node.cx);
          if (inDir !== 0 && outDir === -inDir && after.floor - jumpNode.floor > MOB.maxGroundStep) break;
        }
        state.idx += 1;
      } else break;
    }
    const next = nodes[state.idx];
    if (!next) return;
    // Drop node ahead (#480): when the mob is well above the node's floor
    // (still on the upper segment past its column), keep the route direction
    // and walk off the segment edge instead of turning back at the column.
    const prevNode = state.idx > 0 ? nodes[state.idx - 1] : null;
    const routeDir = prevNode ? Math.sign(next.cx - prevNode.cx) : 0;
    if (feet < next.floor - MOB.maxGroundStep && routeDir !== 0) {
      mob.moveDir = routeDir as -1 | 1;
    } else if (next.cx > cx) mob.moveDir = 1;
    else if (next.cx < cx) mob.moveDir = -1;
    // Scripted drop edge (#480): standing on the takeoff node of a drop to
    // the next node — step off now. Slab-overhead probes in walkMob can
    // misread the edge as a face and cancel the order instead.
    if (
      mob.onGround &&
      !mob.launched &&
      prevNode &&
      cx === prevNode.cx &&
      next.floor > feet + MOB.maxGroundStep &&
      routeDir !== 0
    ) {
      mob.moveDir = routeDir as -1 | 1;
      mob.vx = mob.moveDir * mob.speed;
      mob.vy = 0;
      mob.onGround = false;
      mob.fallDistance = 0;
      // Nudge into the drop column so the next airborne step falls there
      // instead of re-landing on the same floor (#495).
      const dropNx = next.cx * 4 + 2;
      const dropDx = Math.abs(dropNx - mob.x);
      if (dropDx <= mob.moveLeft && !this.terrain.isSolid(dropNx, mob.y) && !this.terrain.isSolid(dropNx, mob.y + mob.radius * 0.35)) {
        mob.x = dropNx;
        mob.moveSpent += dropDx;
        mob.moveLeft = Math.max(0, mob.moveLeft - dropDx);
      }
      return;
    }
    // Planned jump edge (#480): when the mob stands on an edge's takeoff
    // node (or in the approach window heading its way), jump it now with
    // carry timed to reach the landing column near apex — face probes at
    // trench junctions trigger too late or never.
    if (mob.onGround && !mob.launched && mob.jumpAttempts < MOB.jumpAttemptsPerOrder) {
      // Look ahead 20 nodes (80px): the launch window reaches 64px before
      // the landing column, so a jump edge must enter the sweep before
      // the mob walks past its validated launch points (#487).
      for (let j = Math.max(1, state.idx); j < Math.min(nodes.length, state.idx + 20); j += 1) {
        const prev = nodes[j - 1];
        const node = nodes[j];
        const rise = prev.floor - node.floor;
        if (rise <= MOB.maxGroundStep || rise > MOB_JUMP_REACH) continue;
        const distX = node.cx * 4 + 2 - mob.x;
        const edgeDir = Math.sign(node.cx - prev.cx);
        if (edgeDir === 0) continue;
        const inWindow = Math.abs(distX) >= 20 && Math.abs(distX) <= 64 && Math.sign(distX) === edgeDir;
        const atTakeoff = Math.abs(cx - prev.cx) <= 3 && Math.abs(distX) <= 64;
        const edgeKey = `${prev.cx},${prev.floor}->${node.cx},${node.floor}`;
        const hint = this.mobLaunchHints.get(mob.id)?.get(edgeKey);
        const hasHint = hint !== undefined && hint.x !== null;
        // A known launch point keeps the mob heading there even outside
        // the launch window/gate (walking a slope approach); firing
        // itself still requires the window and the ±8px takeoff gate.
        if (!inWindow && !atTakeoff && !hasHint) continue;
        if (Math.abs(feet - prev.floor) > 8 && !hasHint) continue;
        // Launch only a validated exact arc (#485/#487): from the edge's
        // own takeoff floor (not an approach slope below it, whose arc
        // crosses the roof band above a cave tunnel), with the precise
        // position/carry about to be flown body-clear. The planner proves
        // some candidate in the window can fly; the executor sweeps the
        // window tick by tick and tries the carry grid
        // (mobJumpCarries), deferring — keep walking toward the takeoff —
        // until a launch clears. The launch funds its own flight
        // (#486 review): if the distance-capped order budget is short,
        // raise it to flightNeed at launch only, so ordinary grounded
        // approaches still stop at the worm instead of overshooting it.
        const allowanceLeft = MOB.speed * MOB.orderSeconds - mob.moveSpent;
        let carry = 0;
        let flightNeed = 0;
        const feetAtTakeoff = Math.abs(feet - prev.floor) <= 8;
        // The planner validated launches at integer positions; some edges
        // pass at exactly one such x and nowhere else (desert junction,
        // #495). Walking in continuous float steps never lands on it, so
        // within 1px of the hint launch from the hint's exact x instead.
        const hintX = hint?.x ?? null;
        const launchX = hasHint && hintX !== null && Math.abs(hintX - mob.x) <= 1 && mobBodyClear(this.terrain, hintX, mob.y) ? hintX : mob.x;
        const snapDist = Math.abs(launchX - mob.x);
        for (const candidate of feetAtTakeoff ? mobJumpCarries(Math.abs(node.cx * 4 + 2 - launchX)) : []) {
          // Fund the flight to the seat this exact arc validated (#487
          // review): the validator may accept a floor below the planned
          // node, farther than the planned-rise estimate reaches, so the
          // budget is the validated travel distance (+16 slack), checked
          // against the hard per-order allowance — distance already spent
          // this order stays spent (#486 review), and a launch that
          // cannot fit defers instead of restoring spent budget.
          const seatDist = mobJumpArcClear(this.terrain, launchX, feet, edgeDir as -1 | 1, candidate, node.cx * 4 + 2, node.floor);
          if (seatDist === null) continue;
          const need = seatDist + 16;
          if (allowanceLeft < need + snapDist) continue;
          carry = candidate;
          flightNeed = need;
          break;
        }
        if (carry === 0) {
          // Walk to a validated launch (#487): no launch clears from
          // here, but the planner proved one exists in the window from
          // the approach floors. Walk toward the nearest such point
          // (even backtracking past the takeoff node); the sweep above
          // fires on arrival. Without this, reversal jumps and
          // slope-approach jumps whose only valid launch sits behind
          // the mob press the face forever.
          const landX = node.cx * 4 + 2;
          let launchHint = this.mobLaunchHints.get(mob.id)?.get(edgeKey);
          if (!launchHint) {
            launchHint = { x: null, failed: [] };
            let byEdge = this.mobLaunchHints.get(mob.id);
            if (!byEdge) {
              byEdge = new Map();
              this.mobLaunchHints.set(mob.id, byEdge);
            }
            byEdge.set(edgeKey, launchHint);
          }
          if (launchHint.x !== null && Math.abs(launchHint.x - mob.x) <= 1) {
            // Arrived but the exact arc from the mob's actual feet did
            // not validate (feet a few px off the searched floor):
            // exclude this spot and search again.
            launchHint.failed.push(launchHint.x);
            launchHint.x = null;
          }
          if (launchHint.x === null) {
            launchHint.x = this.findJumpLaunch(mob.x, edgeDir, landX, node.floor, prev.floor, launchHint.failed);
          }
          if (launchHint.x !== null && Math.abs(launchHint.x - mob.x) > 1) {
            mob.moveDir = Math.sign(launchHint.x - mob.x) as -1 | 1;
          }
          continue;
        }
        // Charge the exact-x snap to the same hard order allowance before
        // funding the flight, so relocation never escapes accounting.
        mob.moveSpent += snapDist;
        mob.moveLeft = Math.max(0, mob.moveLeft - snapDist);
        if (mob.moveLeft < flightNeed) mob.moveLeft = flightNeed;
        mob.x = launchX;
        mob.moveDir = edgeDir as -1 | 1;
        mob.jumpAttempts += 1;
        this.mobLaunchHints.get(mob.id)?.delete(edgeKey);
        mob.vx = mob.moveDir * carry;
        mob.vy = -MOB.jumpVelocity;
        mob.onGround = false;
        mob.fallDistance = 0;
        this.mobJumpTargets.set(mob.id, { cx: node.cx, floor: node.floor });
        break;
      }
    }
  }

  /** Walk toward the target, or bite it when in range, and log the order. */
  private activeBlockedEdges(mob: Mob): ReadonlySet<string> {
    if (this.terrain.revision !== this.mobBlockedRevision) {
      this.mobBlockedEdges.clear();
      this.mobBlockedRevision = this.terrain.revision;
    }
    return this.mobBlockedEdges.get(mob.id) ?? new Set();
  }

  private orderMob(mob: Mob, target: MobSenses, mobFloorCache?: Map<number, number[]>, seen?: MobSenses[], mobArcCache?: Map<string, MobArcCacheEntry>): void {
    // Only reached when fleeIfScared declined, so any order replaces a flee in progress.
    mob.fleeing = false;
    mob.jumpAttempts = 0;
    this.mobStall.delete(mob.id);
    // A turn change can order an airborne mob mid-scripted-flight (#482
    // review): keep the jump target so the arc still seats on its planned
    // landing. Knockback still cancels unconditionally in knockMob.
    if (mob.onGround) {
      this.mobJumpTargets.delete(mob.id);
      this.mobLaunchHints.delete(mob.id);
    }
    const attacked = target.canAttack;
    mob.moveSpent = 0;
    // Route from the floor graph (#480), followed waypoint by waypoint in
    // stepMobs; greedy sign(dx) only when no path exists (sealed pocket,
    // target mid-air) — zombies press on. When the chosen worm has no
    // graph route at all (its shaft faces now require body-clear arcs,
    // #487), fall back to the nearest worm that does have one instead of
    // pressing greedily toward an unreachable face forever; bite-range
    // worms are never routed around.
    let routed = target;
    if (attacked) {
      mob.moveLeft = 0;
      this.mobPaths.delete(mob.id);
      mob.moveDir = 0;
    } else {
      const blockedEdges = this.activeBlockedEdges(mob);
      let path = mobPath(this.terrain, mob, target.w, mobFloorCache, mobArcCache, blockedEdges);
      // An empty path also means "already at the graph goal" (same floor
      // within attackRange columns, but outside 2D bite range): keep the
      // local approach to that worm instead of routing around it.
      if (path.length === 0 && seen && !mobAtGraphGoal(this.terrain, mob, target.w)) {
        const alternatives = seen
          .filter((v) => v.w !== target.w && !v.canAttack)
          .sort((a, b) => a.d - b.d);
        for (const alt of alternatives) {
          const altPath = mobPath(this.terrain, mob, alt.w, mobFloorCache, mobArcCache, blockedEdges);
          if (altPath.length > 0) {
            path = altPath;
            routed = alt;
            break;
          }
        }
      }
      // Assign the new order budget BEFORE steering (#486 review): the
      // planned-launch gate must check this order's budget, not the
      // previous order's remainder. A launch that needs more than the
      // distance-capped budget funds its own flight in steerMobByPath.
      mob.moveLeft = Math.min(mob.speed * MOB.orderSeconds, routed.d);
      if (path.length > 0) this.mobPaths.set(mob.id, { nodes: path, idx: 0, tx: routed.w.x, ty: routed.w.y });
      else this.mobPaths.delete(mob.id);
      mob.moveDir = routed.w.x >= mob.x ? 1 : -1;
      this.steerMobByPath(mob);
    }
    if (attacked) this.biteWorm(mob, target.w);
    this.logDebug('mob.order', 'Mob movement ordered', {
      mobId: mob.id,
      from: { x: Math.round(mob.x), y: Math.round(mob.y) },
      targetId: routed.w.id,
      targetTeam: routed.w.teamId,
      distance: Math.round(routed.d),
      direction: mob.moveDir,
      budget: Math.round(mob.moveLeft),
      attacked,
      damage: attacked ? mob.damage : 0,
      killed: attacked && target.w.hp <= 0,
      threat: Math.round(mob.threat * 100) / 100,
      fear: Math.round(mob.fear * 100) / 100,
      retaliating: routed.w.teamId === mob.alertTeam,
    }, 'mob', `mob-${mob.id}`);
    if (attacked && target.w.hp <= 0) {
      this.logDebug('mob.kill', 'Mob killed worm', { mobId: mob.id, wormId: target.w.id }, 'mob', `mob-${mob.id}`);
    }
  }

  /** Apply a mob bite: damage, hurt/death events and the combat log. */
  private biteWorm(mob: Mob, worm: Worm): void {
    worm.hp = Math.max(0, worm.hp - this.vestSplit(worm, mob.damage));
    // Surface the hit the same way weapon damage does: without a hurt event
    // the HUD total moves with no visible cause (reported in #337). Physics
    // stay untouched; a mob bite must not ragdoll the worm.
    this.events.push({ type: 'hurt', x: worm.x, y: worm.y - 26, amount: mob.damage, wormId: worm.id, source: 'mob', sourceTeam: null, hp: Math.round(worm.hp) });
    this.logDebug('combat.hurt', 'Worm hurt by mob', {
      wormId: worm.id,
      teamId: worm.teamId,
      amount: mob.damage,
      mobId: mob.id,
      x: Math.round(worm.x),
      y: Math.round(worm.y),
    }, 'mob', `mob-${mob.id}`);
    if (worm.hp > 0) return;
    this.events.push({ type: 'death', x: worm.x, y: worm.y, color: this.teams[worm.teamId].color, wormId: worm.id, sourceTeam: null, cause: 'mob' });
    this.killWorm(worm, 'mob', null);
  }

  /** Voxel line of sight: true when no rock cell lies between two points. */
  private losClear(ax: number, ay: number, bx: number, by: number): boolean {
    return this.terrain.lineOfSight(ax, ay, bx, by);
  }

  /**
   * Whether a worm can see a point. Surface play stays open; the subsoil is
   * shadow from outside and only visible from inside it, by line of sight.
   */
  private canWormSee(worm: Worm, x: number, y: number): boolean {
    const wormSubsoil = this.isSubsoil(worm.x, worm.y);
    const pointSubsoil = this.isSubsoil(x, y);
    if (!wormSubsoil) return !pointSubsoil;
    return this.terrain.lineOfSight(worm.x, worm.y - WORM.radius, x, y, SIGHT.range);
  }

  /** True when the point (or its eyes cell) is generated cave air. */
  private inCaveAir(x: number, y: number): boolean {
    const dist = (this.entranceDistCache ??= this.terrain.entranceDistances());
    for (const py of [y, y - WORM.radius]) {
      const cell = (((py / CELL) | 0) * COLS) + ((x / CELL) | 0);
      if (cell >= 0 && cell < dist.length && dist[cell] >= 0) return true;
    }
    return false;
  }

  /**
   * True inside the subsoil: rock lies above this point, or it is generated
   * cave air in an open-sky trench (no rock overhead, still underground
   * sight). Surface points return false, so ordinary artillery play keeps
   * its line over the hills; a deep open crater stays surface.
   */
  private isSubsoil(x: number, y: number): boolean {
    // Under a floating shelf is still the surface, not the subsoil.
    if (y <= this.terrain.surfaceY(x) + WORM.radius) return false;
    if (this.inCaveAir(x, y)) return true;
    const col = Math.floor(x / CELL);
    if (col < 0 || col >= COLS) return false;
    for (let cy = Math.floor(y / CELL) - 1; cy >= 0; cy -= 1) {
      if (this.terrain.isSolid(col * CELL + CELL / 2, cy * CELL + CELL / 2)) return true;
    }
    return false;
  }

  /** Revenge focus only when the worm can actually see where it points. */
  private visibleRevengeFocus(worm: Worm): { x: number; y: number } | null {
    const focus = this.revengeFocusByTeam[this.activeTeam] ?? null;
    return focus && this.canWormSee(worm, focus.x, focus.y) ? focus : null;
  }

  private mobHasLineOfSight(mob: Mob, worm: Worm, distance: number): boolean {
    if (distance <= 0) return true;
    return this.losClear(mob.x, mob.y, worm.x, worm.y);
  }

  /**
   * Raise one mob's alarm from a noise it can see: in range through open air.
   * Shots and blasts use this; retaliation sets the alarm directly because a
   * mob that was hit knows the source even through a wall.
   */
  private alertMob(mob: Mob, x: number, y: number, amount: number, team: number | null): void {
    if (!mob.alive) return;
    const d = Math.hypot(x - mob.x, y - mob.y);
    if (d > MOB.senseRange || !this.losClear(mob.x, mob.y, x, y)) return;
    const scaled = amount * (1 - 0.6 * (d / MOB.senseRange));
    if (scaled <= mob.threat) return;
    mob.threat = Math.min(MOB.maxThreat, scaled);
    mob.alertX = x;
    mob.alertTeam = team;
    mob.alertAge = 0;
  }

  private alertNearbyMobs(x: number, y: number, amount: number, team: number | null): void {
    for (const mob of this.mobs) this.alertMob(mob, x, y, amount, team);
  }

  private finishTurn(): void {
    if (this.phase === 'gameover') return;
    const endingTeam = this.activeTeam;
    const endingWorm = this.activeWorm;
    this.logDebug('turn.end', 'Turn ended', {
      teamId: endingTeam,
      wormId: endingWorm?.id,
      wormName: endingWorm?.name,
      x: endingWorm?.x,
      y: endingWorm?.y,
      hasFired: this.hasFired,
      turn: this.turn,
    }, this.teams[endingTeam].isAi ? 'cpu' : 'system', endingWorm?.id);
    this.captureDebugSnapshot('turn.end');
    this.moveDir = 0;
    this.reelDir = 0;
    this.charging = false;
    this.aiThinking = false;
    this.aiSalvageMode = null;
    this.aiSalvageX = null;
    this.aiSalvageShots = 0;
    this.retreatTimer = 0;
    this.projectiles = [];
    this.clearRopes();
    this.activeTeam = this.nextAliveTeam(this.activeTeam);
    this.turn += 1;
    // Mobs act every turn so they feel alive instead of once per full cycle.
    this.hostilePhase();
    this.checkWipeout();
    if ((this.phase as string) === 'gameover') {
      return;
    }
    if (this.config.mode === 'sudden-death' && this.config.turnSeconds > 0) {
      // damage all alive worms per turn after threshold (threshold stored in config? use 6 turns)
      if (this.turn >= 6) {
        for (const t of this.teams) for (const w of t.worms) {
          if (w.alive) {
            w.hp = Math.max(0, w.hp - 5);
            this.events.push({ type: 'hurt', x: w.x, y: w.y - 26, amount: 5, wormId: w.id, source: 'sudden', sourceTeam: null, hp: Math.round(w.hp) });
            if (w.hp <= 0) { w.alive = false; this.events.push({ type: 'death', x: w.x, y: w.y, color: t.color, wormId: w.id, sourceTeam: null, cause: 'sudden' }); }
          }
        }
        this.checkWipeout();
      }
      if (this.turn >= 6) this.logDebug('suddenDeath.damage', 'Sudden death damage applied', { turn: this.turn }, 'system');
    }
    if ((this.phase as string) === 'gameover') return;
    this.beginTurn();
  }

  private finish(winner: number | null, reason: EndReason): void {
    if (this.phase === 'gameover') return;
    // Mode + per-team survivors go with match.end: a wipeout in assassinate
    // (leader fell, others standing) is otherwise indistinguishable from a
    // real deathmatch wipeout in the logs.
    const teams = this.teams.map((t) => ({
      id: t.id,
      alive: t.worms.filter((w) => w.alive).length,
      hp: Math.round(t.worms.reduce((sum, w) => sum + (w.alive ? w.hp : 0), 0)),
    }));
    this.logDebug('match.end', 'Match ended', { winnerTeam: winner, reason, mode: this.config.mode ?? 'deathmatch', elapsed: Math.round(this.elapsed), teams }, 'system');
    this.phase = 'gameover';
    this.winnerTeam = winner;
    this.endReason = reason;
    this.charging = false;
    this.moveDir = 0;
    this.reelDir = 0;
    this.projectiles = [];
    this.clearRopes();
    this.events.push({ type: 'gameover', winnerTeamId: winner });
    // Capture after the terminal state so the snapshot reports the winner and end reason.
    this.captureDebugSnapshot('match.end');
  }

  private hurt(worm: Worm, amount: number, sourceX: number, sourceY: number, sourceTeam: number | null, impulseScale = 1.0, source: 'mob' | 'weapon' | 'fall' = 'weapon'): void {
    if (!worm.alive || amount <= 0) return;
    const hpDamage = this.vestSplit(worm, amount);
    worm.hp = Math.max(0, worm.hp - hpDamage);
    this.events.push({ type: 'hurt', x: worm.x, y: worm.y - 26, amount: Math.round(amount), wormId: worm.id, source, sourceTeam, hp: Math.round(worm.hp) });
    this.logDebug('combat.hurt', 'Worm hurt', { wormId: worm.id, teamId: worm.teamId, amount: Math.round(amount), sourceTeam, x: worm.x, y: worm.y }, 'system');
    // A hit cancels any in-progress charge so it is not released while tumbling.
    if (worm.id === this.activeWormId) {
      this.charging = false;
      this.power = 0;
    }
    // Ragdoll impulse: throw the worm along the blast vector (replaces the old
    // <=14 px teleport). impulseScale tunes per-source feel (shotgun < mine < explosion).
    const dx = worm.x - sourceX;
    const dy = (worm.y - 13) - sourceY;
    const dist = Math.hypot(dx, dy) || 1;
    const bx = dx / dist;
    const by = dy / dist;
    const impulse = Math.min(WORM.knockbackMax, (amount / 100) * WORM.knockbackScale * impulseScale);
    worm.vx += bx * impulse;
    worm.vy += by * impulse;
    // Launch state: disables air-steering, enables bounce, drives spin.
    worm.rope = null;
    worm.parachuting = false;
    worm.onGround = false;
    worm.launched = true;
    worm.fallDistance = 0;
    worm.spin = bx * WORM.spinScale;
    if (worm.hp <= 0) {
      this.events.push({ type: 'death', x: worm.x, y: worm.y, color: this.teams[worm.teamId].color, wormId: worm.id, sourceTeam, cause: source });
      this.logDebug('combat.death', 'Worm died', { wormId: worm.id, teamId: worm.teamId, sourceTeam, x: worm.x, y: worm.y }, 'system');
      this.killWorm(worm, source, sourceTeam);
    }
    // Revenge: an ally was hurt by an enemy.
    if (sourceTeam !== null && sourceTeam !== worm.teamId) {
      this.revengeFocusByTeam[worm.teamId] = { x: worm.x, y: worm.y };
      this.revengeTurnsByTeam[worm.teamId] = AI.revengeDecayTurns;
    }
  }

  /** True while a team still has a worm in the match (alive or respawning). */
  private teamInPlay(team: Team): boolean {
    return team.worms.some((w) => w.alive || (this.actionMode && w.respawnLeft !== null));
  }

  /** Clear a worm's held action input to neutral (death/respawn transition). */
  private clearHeldActionInput(worm: Worm): void {
    this.actionInputs.set(worm.id, { moveDir: 0, aimAngle: null, jump: false, fire: false, weapon: 'bazooka', rope: false, reel: 0 });
    worm.actionFireHeld = false;
    worm.actionRopeHeld = false;
  }

  /**
   * Shared worm-death resolution (#512). In action mode a death with a life
   * left schedules a parachute respawn instead of removing the worm; in duel
   * mode (and on the last life) it is final. Callers keep their events.
   */
  private killWorm(worm: Worm, cause: 'weapon' | 'mob' | 'fall' | 'drown' | 'sudden', sourceTeam: number | null): void {
    worm.rope = null;
    worm.parachuting = false;
    worm.alive = false;
    if (sourceTeam !== null && sourceTeam !== worm.teamId) this.kills[sourceTeam] += 1;
    if (!this.actionMode) {
      // Mob deaths in duel defer wipeout to the end of the hostile phase
      // (hostilePhase checks once after every mob acted), so simultaneous
      // last-worm deaths resolve as a draw instead of first-bite wins.
      if (cause !== 'mob') this.checkWipeout();
      return;
    }
    worm.lives = Math.max(0, worm.lives - 1);
    if (worm.lives > 0) {
      worm.respawnLeft = ACTION.respawnDelay;
      worm.vx = 0;
      worm.vy = 0;
      worm.spin = 0;
      worm.rotation = 0;
      worm.launched = false;
      worm.litFuse = null;
      this.clearHeldActionInput(worm);
      worm.vest = 0;
      // A worm awaiting respawn is still in play: only wipeout when no life remains.
      return;
    }
    worm.respawnLeft = null;
    this.checkWipeout();
  }

  /** Deterministic respawn column: clear of shafts, far from living enemies. */
  private actionRespawnSpot(worm: Worm): { x: number; groundY: number } | null {
    let best: { x: number; groundY: number; score: number } | null = null;
    for (let tries = 0; tries < 24; tries += 1) {
      const x = 200 + this.rng() * (WORLD_W - 400);
      if (!this.clearOfShafts(x)) continue;
      const groundY = this.terrain.surfaceGroundY(x);
      if (groundY === null) continue;
      let score = Infinity;
      for (const t of this.teams) {
        if (t.id === worm.teamId) continue;
        for (const w of t.worms) {
          if (!w.alive) continue;
          score = Math.min(score, Math.hypot(w.x - x, w.y - groundY));
        }
      }
      if (!best || score > best.score) best = { x, groundY, score };
    }
    return best;
  }

  /** Land a scheduled parachute respawn at the start of the action tick. */
  private stepRespawns(dt: number): void {
    if (!this.actionMode) return;
    for (const team of this.teams) {
      for (const worm of team.worms) {
        if (worm.respawnLeft === null) continue;
        worm.respawnLeft -= dt;
        if (worm.respawnLeft > 0) continue;
        worm.respawnLeft = null;
        const spot = this.actionRespawnSpot(worm);
        if (!spot) {
          // No safe column found: keep the worm pending for the next tick's retry
          // rather than dropping it inside rock.
          worm.respawnLeft = ACTION.respawnRetrySeconds;
          continue;
        }
        worm.x = spot.x;
        worm.y = Math.max(0, spot.groundY - ACTION.parachuteAltitude);
        worm.hp = worm.maxHp;
        worm.vx = 0;
        worm.vy = 0;
        worm.spin = 0;
        worm.rotation = 0;
        worm.fallDistance = 0;
        worm.onGround = false;
        worm.launched = false;
        worm.rope = null;
        worm.parachuting = true;
        worm.vest = 0;
        worm.litFuse = null;
        worm.actionWeapon = 'bazooka';
        worm.actionAmmo = { grenade: WEAPONS.grenade.ammo ?? 0, shotgun: WEAPONS.shotgun.ammo ?? 0 };
        worm.cooldowns = {};
        this.clearHeldActionInput(worm);
        worm.alive = true;
        this.events.push({ type: 'jump', x: worm.x, y: worm.y, wormId: worm.id });
      }
    }
  }

  /**
   * Split incoming damage between vest and hp in action mode (#512): the vest
   * absorbs ACTION.vestAbsorbFraction of the hit up to its remaining
   * durability, the rest reaches hp. Returns the hp damage to apply.
   */
  private vestSplit(worm: Worm, amount: number): number {
    if (!this.actionMode || worm.vest <= 0 || amount <= 0) return amount;
    const absorbable = amount * ACTION.vestAbsorbFraction;
    const absorbed = Math.min(worm.vest, absorbable);
    worm.vest -= absorbed;
    return amount - absorbed;
  }

  private checkWipeout(): void {
    if (this.config.mode === 'assassinate') {
      for (const team of this.teams) {
        const leader = team.worms[0];
        if (leader && !leader.alive && !(this.actionMode && leader.respawnLeft !== null)) {
          const survivors = this.teams.filter((t) => t.id !== team.id && this.teamInPlay(t));
          // Name the fallen leader and who is still standing: the end screen
          // claims a wipeout while enemy HP may remain on the field.
          this.logDebug('match.assassinate', 'Leader fell, match ends at once', {
            eliminatedTeam: team.id,
            leaderWormId: leader.id,
            survivors: survivors.map((t) => ({
              id: t.id,
              alive: t.worms.filter((w) => w.alive).length,
            })),
          }, 'system');
          this.finish(survivors.length === 1 ? survivors[0].id : null, 'wipeout');
          return;
        }
      }
    }
    const alive = this.teams.filter((t) => this.teamInPlay(t));
    if (alive.length <= 1) {
      this.finish(alive.length === 1 ? alive[0].id : null, 'wipeout');
    }
  }

  private explode(x: number, y: number, weapon: WeaponId, sourceTeam: number | null): void {
    const def = WEAPONS[weapon];
    this.logDebug('combat.explosion', 'Explosion', { x: Math.round(x), y: Math.round(y), weapon, sourceTeam, terrainRadius: def.terrainRadius }, 'system');
    this.blast(x, y, def.damage, def.radius, def.terrainRadius, sourceTeam, 'explosion');
    this.chainMines(x, y, def.radius, new Set(), sourceTeam);
  }

  /** Shared blast logic used by weapons and mines. */
  private blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, sourceTeam: number | null, eventType: 'explosion' | 'mineExplosion'): void {
    this.terrain.carve(x, y, terrainRadius);
    this.blastLoot(x, y, radius);
    for (const mob of this.mobs) {
      if (!mob.alive) continue;
      const d = Math.hypot(mob.x - x, mob.y - y);
      if (d <= radius) {
        const amount = damage * blastFalloff(d, radius);
        mob.hp = Math.max(0, mob.hp - amount);
        // Retaliation: it remembers the blast and who fired it, rock or not.
        mob.threat = Math.min(MOB.maxThreat, MOB.retaliateThreat);
        mob.alertX = x;
        mob.alertTeam = sourceTeam;
        mob.alertAge = 0;
        this.logDebug('combat.mobHurt', 'Mob hurt by blast', {
          mobId: mob.id,
          amount: Math.round(amount),
          remainingHp: Math.round(mob.hp),
          distance: Math.round(d),
          eventType,
        }, 'system', `mob-${mob.id}`);
        if (mob.hp <= 0) {
          this.logDebug('combat.mobDeath', 'Mob killed by blast', {
            mobId: mob.id,
            eventType,
          }, 'system', `mob-${mob.id}`);
          this.killMob(mob, sourceTeam);
        } else {
          // Ragdoll impulse along the blast vector, same scale as worms (#477).
          this.knockMob(mob, mob.x - x, mob.y - y, amount);
        }
      } else {
        this.alertMob(mob, x, y, MOB.blastNoiseThreat, sourceTeam);
      }
    }
    this.events.push({ type: eventType, x, y, radius });
    for (const team of this.teams) {
      for (const worm of team.worms) {
        if (!worm.alive) continue;
        const dx = worm.x - x;
        const dy = worm.y - 13 - y;
        const distance = Math.hypot(dx, dy);
        if (distance > radius + WORM.radius) continue;
        this.hurt(worm, damage * blastFalloff(distance, radius + WORM.radius), x, y, sourceTeam);
      }
    }
    // Near miss: the closest unhurt enemy just outside reach gets to mock the shot.
    if (sourceTeam !== null) {
      const reach = radius + WORM.radius;
      let nearest: { worm: Worm; distance: number } | null = null;
      for (const team of this.teams) {
        for (const worm of team.worms) {
          if (!worm.alive || worm.teamId === sourceTeam) continue;
          const distance = Math.hypot(worm.x - x, worm.y - 13 - y);
          if (distance > reach && distance <= reach + SPEECH.nearMissBandPx && (!nearest || distance < nearest.distance)) {
            nearest = { worm, distance };
          }
        }
      }
      if (nearest) {
        this.events.push({
          type: 'nearMiss', x: nearest.worm.x, y: nearest.worm.y - 26,
          wormId: nearest.worm.id, sourceTeam, distance: Math.round(nearest.distance),
        });
      }
    }
  }

  /** Detonate any mine within radius of a blast (chain reaction). */
  private chainMines(x: number, y: number, radius: number, visited: Set<number>, sourceTeam: number | null): void {
    for (const item of this.loot) {
      if (item.kind !== 'mine' || item.x < 0) continue;
      if (visited.has(item.id)) continue;
      if (Math.hypot(item.x - x, item.y - y) > radius) continue;
      this.detonateMine(item, visited, sourceTeam);
    }
  }

  private detonateMine(item: LootItem, visited: Set<number>, sourceTeam: number | null): void {
    if (item.x < 0 || item.kind !== 'mine') return;
    if (visited.has(item.id)) return;
    visited.add(item.id);
    const x = item.x; const y = item.y;
    // consume first to prevent re-entry
    item.kind = 'ammo';
    item.x = -10000;
    this.blast(x, y, 40, 60, 40, sourceTeam, 'mineExplosion');
    this.chainMines(x, y, 60, visited, sourceTeam);
  }

  /** Pendulum around the anchor, with gravity pulling the worm toward straight down. */
  private stepRopedWorm(worm: Worm, dt: number): void {
    const rope = worm.rope;
    if (!rope) return;
    if (!this.terrain.isSolid(rope.anchorX, rope.anchorY)) {
      worm.rope = null;
      return;
    }

    // Duel reads the global pads (active worm only); action reads this worm's
    // held input so any controlled worm can swing and reel (#517).
    const isActive = worm.id === this.activeWormId;
    const actionInput = this.actionMode ? this.actionInputs.get(worm.id) : undefined;
    const swing = actionInput ? actionInput.moveDir : isActive ? this.moveDir : 0;
    const reel = actionInput ? (actionInput.reel ?? 0) : isActive ? this.reelDir : 0;
    const previous = { x: worm.x, y: worm.y, angle: rope.angle, length: rope.length };
    const accel = -(GRAVITY / rope.length) * Math.sin(rope.angle) + swing * ROPE.swingAccel;
    rope.angularVelocity = (rope.angularVelocity + accel * dt) * ROPE.damping;
    rope.angularVelocity = worldClamp(
      rope.angularVelocity,
      -ROPE.maxAngularSpeed,
      ROPE.maxAngularSpeed,
    );
    rope.angle += rope.angularVelocity * dt;
    rope.length = worldClamp(rope.length + reel * ROPE.reelSpeed * dt, ROPE.minLength, ROPE.range);

    const chestX = rope.anchorX + Math.sin(rope.angle) * rope.length;
    const chestY = rope.anchorY + Math.cos(rope.angle) * rope.length;
    const nextY = chestY + 14;

    if (nextY > this.terrain.waterY) {
      worm.x = chestX;
      worm.y = nextY;
      this.drown(worm);
      return;
    }

    if (this.terrain.isSolid(chestX, chestY) || this.terrain.isSolid(chestX, nextY - 6)) {
      // The swing ran into terrain: hold the last valid pose. Reeling in still
      // lifts the worm clear instead of dropping the rope on the first frame.
      rope.angle = previous.angle;
      rope.length = previous.length;
      rope.angularVelocity = 0;
      worm.x = previous.x;
      worm.y = previous.y;
      worm.onGround = false;
      worm.fallDistance = 0;
      return;
    }

    worm.x = chestX;
    worm.y = nextY;
    worm.vx = rope.length * Math.cos(rope.angle) * rope.angularVelocity;
    worm.vy = -rope.length * Math.sin(rope.angle) * rope.angularVelocity;
    worm.onGround = false;
    worm.fallDistance = 0;
  }

  /** Shared mob death: event plus the ammo drop violent deaths leave behind. */
  private killMob(mob: Mob, sourceTeam: number | null): void {
    mob.alive = false;
    this.events.push({ type: 'mobDeath', x: mob.x, y: mob.y, sourceTeam });
    this.loot.push({ id: ++this.lootId, x: mob.x, y: mob.y - 12, vx: 0, vy: 0, kind: 'ammo', armed: false, fuse: 0, ammoGrant: 1 });
  }

  /** Ragdoll impulse along a direction, same scale as worm knockback (#477). */
  private knockMob(mob: Mob, dirX: number, dirY: number, amount: number): void {
    const dist = Math.hypot(dirX, dirY) || 1;
    const bx = dirX / dist;
    const by = dirY / dist;
    const impulse = Math.min(WORM.knockbackMax, (amount / 100) * WORM.knockbackScale);
    mob.vx += bx * impulse;
    mob.vy += by * impulse;
    mob.onGround = false;
    mob.launched = true;
    mob.fallDistance = 0;
    mob.spin = bx * WORM.spinScale;
    this.mobJumpTargets.delete(mob.id);
  }

  /** Worm fall formula on a mob landing; zombies do not look where they walk (#477). */
  private damageMobFall(mob: Mob): void {
    const drop = mob.fallDistance;
    mob.fallDistance = 0;
    if (drop <= WORM.fallSafePx) return;
    const amount = (drop - WORM.fallSafePx) * WORM.fallDamagePerPx;
    if (amount < 1) return;
    mob.hp = Math.max(0, mob.hp - amount);
    this.logDebug('mob.fall', 'Mob hurt by falling', {
      mobId: mob.id,
      amount: Math.round(amount),
      remainingHp: Math.round(mob.hp),
      drop: Math.round(drop),
    }, 'system', `mob-${mob.id}`);
    if (mob.hp <= 0 && mob.alive) this.killMob(mob, null);
  }

  /**
   * Airborne mob integration (#477): gravity, horizontal carry (jump, ledge
   * walk-off, knockback), ceiling bonks, ground bounce while launched, and a
   * grounded settle that re-arms walking. Substepped like the old fall code.
   */
  private stepMobAirborne(mob: Mob, dt: number): void {
    // Scripted jump arc (#480): a planned jump flies its ballistic arc
    // without bonk or side blocking (junction channels are pixel-tight
    // against emergent samples), then seats on the real floor near the
    // target node when falling onto it — thin ramp slabs are routinely
    // missed by a few px under emergent landing checks. The planner only
    // creates jump edges whose sampled arc stays center-clear for some
    // launch in the execution window (#483).
    const jumpTarget = mob.launched ? undefined : this.mobJumpTargets.get(mob.id);
    if (jumpTarget) {
      mob.vy += GRAVITY * dt;
      const travel = Math.max(Math.abs(mob.vx * dt), Math.abs(mob.vy * dt));
      const steps = Math.max(1, Math.ceil(travel / MOB.collisionStep));
      const h = dt / steps;
      for (let i = 0; i < steps && mob.alive; i += 1) {
        // Scripted flight spends the same order budget as ordinary voluntary
        // air travel (#482 review): cap the step by the remaining budget and
        // charge the distance flown; gravity and the landing check below
        // keep running after the budget is exhausted.
        const prevX = mob.x;
        const prevY = mob.y;
        const prevMoveLeft = mob.moveLeft;
        const prevMoveSpent = mob.moveSpent;
        const prevVx = mob.vx;
        const prevFallDistance = mob.fallDistance;
        const stepX = Math.sign(mob.vx) * Math.min(Math.abs(mob.vx * h), mob.moveLeft);
        mob.x = worldClamp(mob.x + stepX, MOB.radius, WORLD_W - MOB.radius);
        const travelled = Math.abs(mob.x - prevX);
        if (travelled > 0) {
          mob.moveSpent += travelled;
          mob.moveLeft = Math.max(0, mob.moveLeft - travelled);
          if (mob.moveLeft === 0) mob.vx = 0;
        }
        const dy = mob.vy * h;
        mob.y += dy;
        if (mob.vy > 0) mob.fallDistance += dy;
        const feet = mob.y + mob.radius;
        if (mob.vy > 0 && Math.abs(mob.x - (jumpTarget.cx * 4 + 2)) <= 80) {
          // Seat on the nearest real top under the feet (#487): scanning
          // down from seatSnapMax above the feet finds the slope/ramp top
          // the arc actually descends onto (within 60px below the planned
          // floor, same window the planner validates), instead
          // of the unrelated upper bands a scan from the planned height
          // finds in layered cave columns.
          // The snap stays bounded (MOB.seatSnapMax) and the seated pose
          // must be body-clear, so seating is a landing, never a
          // teleport through a slab. shortcut: no apex tracking — apex
          // guards stranded mobs at the mesa4242/desert777 junctions.
          const actual = this.terrain.groundY(
            mob.x,
            feet - MOB.seatSnapMax,
            MOB.seatSnapMax + MOB.collisionStep + 6,
          );
          if (
            actual !== null &&
            actual <= jumpTarget.floor + 60 &&
            feet >= actual &&
            feet - actual <= MOB.seatSnapMax &&
            mobBodyClear(this.terrain, mob.x, actual - mob.radius) &&
            (actual >= jumpTarget.floor - MOB.maxGroundStep || !mobSeatCrossesRock(this.terrain, mob.x, mob.y, actual))
          ) {
            mob.y = actual - mob.radius;
            const jumpDir = Math.sign(mob.vx);
            mob.vx = 0;
            mob.vy = 0;
            mob.onGround = true;
            this.mobJumpTargets.delete(mob.id);
            // Advance past the jump target (and any following nodes this
            // landing already overshot along the route, #480): the flight
            // crosses columns airborne, where grounded reached-checks do
            // not run, so without this the route steers back down-slope.
            const st = this.mobPaths.get(mob.id);
            if (st) {
              const mobCx = Math.floor(mob.x / 4);
              const targetIdx = st.nodes.findIndex(
                (n, i) => i >= st.idx && n.cx === jumpTarget.cx && n.floor === jumpTarget.floor,
              );
              if (targetIdx >= 0) {
                const postDir =
                  targetIdx + 1 < st.nodes.length ? Math.sign(st.nodes[targetIdx + 1].cx - st.nodes[targetIdx].cx) : 0;
                // Loose seat on a reversal (#495): the arc seated well below
                // the planned tread and the route turns back here, so the
                // seat is not the node the route continues from (canyon4242
                // tread jump seated 32px low 60px west; advancing stranded
                // the route). Block the edge for this mob so the next plan
                // routes around it, drop the route, and let greedy walking
                // take the rest of the turn from the seat.
                const prevNode = targetIdx > 0 ? st.nodes[targetIdx - 1] : null;
                // Reversal at the target or one node past it (a tread
                // switchback steps once along the tread, then turns back):
                // the loose seat is never stood on by the continuation.
                const afterNext =
                  targetIdx + 2 < st.nodes.length
                    ? Math.sign(st.nodes[targetIdx + 2].cx - st.nodes[targetIdx + 1].cx)
                    : 0;
                const reverses =
                  jumpDir !== 0 &&
                  (postDir === -jumpDir || (postDir === jumpDir && afterNext === -jumpDir));
                if (prevNode && reverses && actual > jumpTarget.floor + MOB.collisionStep * 2) {
                  // Sync the revision stamp first: a blast during the flight
                  // advanced it, and recording under the stale stamp would
                  // let the next order clear this failure unread.
                  this.activeBlockedEdges(mob);
                  const entries = this.mobBlockedEdges.get(mob.id) ?? new Set<string>();
                  entries.add(mobEdgeKey(prevNode.cx, prevNode.floor, jumpTarget.cx, jumpTarget.floor));
                  this.mobBlockedEdges.set(mob.id, entries);
                  this.mobPaths.delete(mob.id);
                  this.damageMobFall(mob);
                  return;
                }
                let j = targetIdx;
                // Stay on the seat's floor band: overshoot seats land past
                // the target column, and advancing by column alone skips
                // nodes on other floors the mob never stood on (#495,
                // highlands777 tread switchback seated 55px east).
                if (postDir > 0) {
                  while (j < st.nodes.length && st.nodes[j].cx <= mobCx && Math.abs(st.nodes[j].floor - actual) <= MOB.maxGroundStep) j += 1;
                } else if (postDir < 0) {
                  while (j < st.nodes.length && st.nodes[j].cx >= mobCx && Math.abs(st.nodes[j].floor - actual) <= MOB.maxGroundStep) j += 1;
                }
                else if (mobCx >= jumpTarget.cx) j = targetIdx + 1;
                if (j > targetIdx) st.idx = j;
              }
            }
            this.damageMobFall(mob);
            return;
          }
        }
        // Failsafe (#487): a validated arc never reaches a solid pose, but
        // an order change can freeze the carry mid-flight (bite orders),
        // the budget can run out, or terrain can change under the arc.
        // Cancel the scripted flight at the last clear pose and let the
        // ordinary airborne physics (bonk/land) take over next tick
        // instead of crossing the rock the arc now points into.
        if (!mobBodyClear(this.terrain, mob.x, mob.y)) {
          // Rejected substep: restore position AND accounting — the mob
          // never travelled this substep, so it must not spend budget,
          // record fall distance, or lose its carry into the handoff.
          mob.x = prevX;
          mob.y = prevY;
          mob.moveLeft = prevMoveLeft;
          mob.moveSpent = prevMoveSpent;
          mob.vx = prevVx;
          mob.fallDistance = prevFallDistance;
          this.mobJumpTargets.delete(mob.id);
          return;
        }
        if (feet >= this.terrain.waterY) {
          mob.alive = false;
          this.mobJumpTargets.delete(mob.id);
          this.logDebug('mob.death', 'Mob drowned', { mobId: mob.id }, 'mob', `mob-${mob.id}`);
          this.events.push({ type: 'mobDeath', x: mob.x, y: mob.y, sourceTeam: null });
          return;
        }
        if (mob.vy > 0 && feet > jumpTarget.floor + 60) {
          this.mobJumpTargets.delete(mob.id);
          return;
        }
      }
      return;
    }
    mob.vy += GRAVITY * dt;
    if (mob.launched) {
      mob.rotation += mob.spin * dt;
      mob.spin *= 0.985;
    }
    const travel = Math.max(Math.abs(mob.vx * dt), Math.abs(mob.vy * dt));
    const steps = Math.max(1, Math.ceil(travel / MOB.collisionStep));
    const h = dt / steps;
    for (let i = 0; i < steps && mob.alive; i += 1) {
      if (mob.vx !== 0) {
        // Cap voluntary air travel at the remaining order budget before
        // moving, so the final substep cannot overshoot it (#479 review);
        // launched knockback travel is uncapped and excluded from the budget.
        const stepX = mob.launched ? mob.vx * h : Math.sign(mob.vx) * Math.min(Math.abs(mob.vx * h), mob.moveLeft);
        if (stepX === 0) mob.vx = 0;
        const nx = worldClamp(mob.x + stepX, MOB.radius, WORLD_W - MOB.radius);
        const dir = Math.sign(mob.vx);
        const edgeX = nx + dir * mob.radius;
        // Samples at center and low body (worm jump uses one low sample too):
        // a high upper sample would block ledge mounts the apex clears (#480).
        // While falling, ignore a low-body obstruction only when solid rock
        // is continuous to foot level (a thick face/tread the landing check
        // will seat the mob on). A thin slab, or two separate bands with air
        // between them, must still block: the center would cross while feet
        // never land on it (#495 review).
        const lowBodyY = mob.y + mob.radius * 0.35;
        const footY = mob.y + mob.radius;
        const midBodyY = (lowBodyY + footY) * 0.5;
        const blocked =
          this.terrain.isSolid(edgeX, mob.y) ||
          (this.terrain.isSolid(edgeX, lowBodyY) &&
            !(mob.vy >= 0 && this.terrain.isSolid(edgeX, footY) && this.terrain.isSolid(edgeX, midBodyY)));
        if (!blocked) {
          const travelled = Math.abs(nx - mob.x);
          mob.x = nx;
          // Voluntary air travel (jump, ledge walk-off) spends the same order
          // budget as walking; knockback is free. Budget spent mid-air stops
          // the carry and landing finishes on gravity alone (#479 review).
          if (!mob.launched && travelled > 0) {
            mob.moveSpent += travelled;
            mob.moveLeft = Math.max(0, mob.moveLeft - travelled);
            if (mob.moveLeft === 0) mob.vx = 0;
          }
        } else if (mob.launched && Math.abs(mob.vx) > WORM.landingStopSpeed) {
          mob.vx = -mob.vx * WORM.wallRestitution;
        } else if (mob.launched) {
          mob.vx = 0;
        }
        // Not launched: keep vx and press — rising along a wall clears the
        // ledge top within a few substeps, which is how the jump mounts it.
      }
      const dy = mob.vy * h;
      const nextY = mob.y + dy;
      if (mob.vy > 0) {
        mob.fallDistance += dy;
        if (this.terrain.isSolid(mob.x, nextY + mob.radius)) {
          const landing = this.terrain.groundY(
            mob.x,
            Math.max(0, mob.y + mob.radius - MOB.groundProbe),
            MOB.landingRange + Math.abs(dy) + MOB.collisionStep,
          );
          mob.y = (landing ?? nextY + mob.radius) - mob.radius;
          if (mob.launched && Math.hypot(mob.vx, mob.vy) > WORM.landingStopSpeed) {
            mob.vy = -mob.vy * WORM.restitution;
            mob.vx *= 0.55;
            mob.fallDistance = 0;
            break;
          }
          mob.vy = 0;
          mob.vx = 0;
          mob.launched = false;
          mob.rotation = 0;
          mob.spin = 0;
          mob.onGround = true;
          this.damageMobFall(mob);
          break;
        }
        mob.y = nextY;
        if (mob.y + mob.radius >= this.terrain.waterY) {
          mob.alive = false;
          this.logDebug('mob.death', 'Mob drowned', { mobId: mob.id }, 'mob', `mob-${mob.id}`);
          this.events.push({ type: 'mobDeath', x: mob.x, y: mob.y, sourceTeam: null });
          break;
        }
      } else if (mob.vy < 0) {
        // Ceiling bonk (low tunnel roofs): kill the rise, keep the drift.
        if (!this.terrain.isSolid(mob.x, nextY - mob.radius)) mob.y = nextY;
        else mob.vy = 0;
      } else {
        mob.y = nextY;
      }
    }
  }

  private stepMobs(dt: number): void {
    for (const mob of this.mobs) {
      if (!mob.alive) continue;
      // Alarm fades; the remembered source expires after MOB.alertMemory.
      mob.alertAge += dt;
      if (mob.alertAge >= MOB.alertMemory) mob.alertTeam = null;
      mob.threat = Math.max(0, mob.threat - MOB.threatDecay * dt);
      if (mob.launched || !mob.onGround) {
        this.stepMobAirborne(mob, dt);
      } else {
        // Grounded: glue to the floor underfoot, or start falling when the
        // terrain was carved away (#477).
        const feet = mob.y + mob.radius;
        const ground = this.terrain.groundY(
          mob.x,
          Math.max(0, feet - MOB.groundProbe),
          Math.max(0, this.terrain.waterY - feet + MOB.groundProbe),
        );
        if (ground !== null && feet >= ground - MOB.groundTolerance) {
          mob.y = ground - mob.radius;
          mob.vy = 0;
        } else {
          mob.onGround = false;
          mob.vy = 0;
          mob.fallDistance = 0;
          this.stepMobAirborne(mob, dt);
        }
      }
      if (mob.alive && mob.onGround && !mob.launched && mob.moveLeft > 0) {
        this.steerMobByPath(mob);
        if (mob.onGround && mob.moveDir !== 0) {
          // Pathed mobs follow their graph floors directly (#480): walkMob's
          // scan probes misread overhead slabs at junctions, while a feet
          // probe on the planned floor cannot.
          const state = this.mobPaths.get(mob.id);
          if (state && state.idx < state.nodes.length) this.followMobPath(mob, dt);
          else this.walkMob(mob, dt);
        }
        // Stall replan (#480): a pathed mob that stops progressing (stale
        // route after a fall, junction it cannot mount) replans from here
        // instead of burning the whole order oscillating.
        const stallState = this.mobPaths.get(mob.id);
        if (mob.alive && mob.onGround && stallState && mob.moveLeft > 0) {
          const rec = this.mobStall.get(mob.id);
          if (rec && Math.abs(mob.x - rec.x) < 4 && Math.abs(mob.y - rec.y) < 4) {
            rec.ticks += 1;
            if (rec.ticks > 30) {
              const path = mobPath(this.terrain, mob, { x: stallState.tx, y: stallState.ty }, undefined, undefined, this.activeBlockedEdges(mob));
              if (path.length > 0) this.mobPaths.set(mob.id, { nodes: path, idx: 0, tx: stallState.tx, ty: stallState.ty });
              else this.mobPaths.delete(mob.id);
              this.mobStall.delete(mob.id);
            }
          } else {
            this.mobStall.set(mob.id, { x: mob.x, y: mob.y, ticks: 0 });
          }
        } else if (!mob.onGround || !this.mobPaths.has(mob.id)) {
          this.mobStall.delete(mob.id);
        }
      }
    }
  }

  /** Headroom a mob needs to stand on a floor: its full body in open air. */
  private mobFits(x: number, floor: number): boolean {
    for (let dy = 4; dy <= MOB.radius * 2; dy += 4) {
      if (this.terrain.isSolid(x, floor - dy)) return false;
    }
    return true;
  }

  /**
   * Path-following walk (#480): move toward the steered direction while
   * snapping to the floor under the feet — the planned floors are already
   * graph-validated, so no scan probes that overhead slabs can fool.
   * Drops become walk-offs; rises beyond a walk step jump reactively.
   */
  private followMobPath(mob: Mob, dt: number): void {
    const budget = Math.min(mob.moveLeft, mob.speed * dt);
    const steps = Math.max(1, Math.ceil(budget / MOB.collisionStep));
    let moved = 0;
    for (let i = 0; i < steps; i += 1) {
      const previousX = mob.x;
      const nx = worldClamp(previousX + mob.moveDir * budget / steps, MOB.radius, WORLD_W - MOB.radius);
      if (nx === previousX) {
        mob.moveLeft = 0;
        break;
      }
      const feet = mob.y + mob.radius;
      // Feet probe first (#480): from feet-6 a ledge column reads as its own
      // side cell and would snap the mob into the rock — when the low probe
      // lands above the feet with rock at body level, it is a face side
      // cell, so fall back to the high probe that finds the ledge top.
      let ground = this.terrain.groundY(nx, Math.max(0, feet - MOB.groundProbe), MOB.supportRange + MOB.maxGroundStep);
      if (ground !== null && ground < feet - MOB.groundTolerance && this.terrain.isSolid(nx, feet - 4)) {
        const high = this.terrain.groundY(
          nx,
          Math.max(0, feet - MOB.maxGroundStep - MOB.groundProbe),
          MOB.supportRange + MOB.maxGroundStep + MOB.maxGroundStep + MOB.groundProbe,
        );
        // Only a ledge top well above the side cell and within a walk step
        // is a face to snap onto; on a slope the high probe is barely above
        // the low one and the low snap is right. The 8px margin matters:
        // a face whose top sits 9-20px above the low probe's inside-the-face
        // landing otherwise never snaps (canyon4242 (2743,888)->868, #495).
        if (high !== null && high < ground - 8 && high >= feet - MOB.maxGroundStep) ground = high;
        // Wall-side snap guard (#482 review, narrowed #483): a floor kept
        // beside a rock face can have rock where the mob CENTER would
        // stand, and snapping there embeds the mob in the wall. Stop the
        // order; the next hostile phase replans from here. Only the center
        // corridor is judged: low ledges under thin slabs legitimately
        // give less than a full body of headroom (trench pinches), and the
        // center staying out of rock is the traversal invariant.
        const fitFloor = high !== null && ground - high <= 8 ? high : ground;
        // dy steps of 4 never land on MOB.radius=18, so check the actual
        // post-snap center (ground - radius) explicitly (#483 review).
        let centerClear = !this.terrain.isSolid(nx, ground - MOB.radius);
        for (let dy = 4; dy <= MOB.radius; dy += 4) {
          if (this.terrain.isSolid(nx, fitFloor - dy)) {
            centerClear = false;
            break;
          }
        }
        if (!centerClear) {
          // Pinch skim (#483): when snapping up to the probed floor would
          // put the center in an overhead slab but the CURRENT height is
          // center-clear at nx, slide forward without snapping — the feet
          // ride a few px inside the bump top until the floor resumes,
          // instead of deadlocking the order at the pinch. A genuine wall
          // face blocks the current height too and still stops the order.
          if (!this.terrain.isSolid(nx, mob.y)) {
            mob.x = nx;
            moved += Math.abs(nx - previousX);
            continue;
          }
          mob.moveLeft = 0;
          break;
        }
      }
      // Face top missed by the low probe (#487): when the low probe found
      // a floor at/below the feet, scanning from feet-6 starts under a
      // ledge top a walk-step above and misses it entirely (the tread
      // slab sits in the corridor above the feet, not at body level), so
      // the mob walked under the tread and oscillated at its face. Probe
      // the top from a step above; snap up only when it is within a walk
      // step, well above the low floor, and the snapped center is clear —
      // otherwise fall through to the normal ground snap below.
      if (ground !== null && ground >= feet - MOB.groundTolerance) {
        const high = this.terrain.groundY(
          nx,
          Math.max(0, feet - MOB.maxGroundStep - MOB.groundProbe),
          MOB.supportRange + MOB.maxGroundStep + MOB.maxGroundStep + MOB.groundProbe,
        );
        // Only snap up onto the floor the route is actually heading for
        // (#487 review): a shelf above a straight same-floor route must
        // not divert the mob when the route continues underneath it.
        const routeState = this.mobPaths.get(mob.id);
        const upcoming = routeState && routeState.idx < routeState.nodes.length ? routeState.nodes[routeState.idx] : null;
        if (
          high !== null &&
          upcoming !== null &&
          Math.abs(high - upcoming.floor) <= MOB.collisionStep &&
          high >= feet - MOB.maxGroundStep &&
          high < feet - MOB.groundTolerance &&
          high < ground - 20
        ) {
          let snapClear = !this.terrain.isSolid(nx, high - MOB.radius);
          for (let dy = 4; snapClear && dy <= MOB.radius; dy += 4) {
            if (this.terrain.isSolid(nx, high - dy)) snapClear = false;
          }
          if (snapClear) {
            mob.x = nx;
            mob.y = high - mob.radius;
            moved += Math.abs(nx - previousX);
            continue;
          }
        }
      }
      if (ground !== null && ground > feet + MOB.maxGroundStep && ground <= feet + 72) {
        // Slope step-down (#480): snap instead of walk-off — falling at walk
        // speed overshoots diagonal trench slopes into the level below.
        mob.x = nx;
        mob.y = ground - mob.radius;
        moved += Math.abs(nx - previousX);
        continue;
      }
      if (ground === null || ground > feet + MOB.maxGroundStep) {
        // Edge ahead: step off and fall with the order intact.
        mob.x = nx;
        mob.onGround = false;
        mob.vx = mob.moveDir * mob.speed;
        mob.vy = 0;
        mob.fallDistance = 0;
        moved += Math.abs(nx - previousX);
        break;
      }
      if (ground < feet - MOB.maxGroundStep) {
        // Rise too tall to walk (#480): planned jumps fire in steer; a
        // reactive jump here mostly misfires on overhead-slab probes, so
        // just give up this order and let the next replan sort it out.
        mob.moveLeft = 0;
        break;
      }
      mob.x = nx;
      mob.y = ground - mob.radius;
      moved += Math.abs(nx - previousX);
    }
    mob.moveSpent += moved;
    mob.moveLeft = Math.max(0, mob.moveLeft - moved);
    if (mob.moveLeft === 0) { mob.moveDir = 0; mob.fleeing = false; }
  }

  private walkMob(mob: Mob, dt: number): void {
    // Support/current probes start at the feet (#480): a slab intruding at
    // body level (trench edges) must not masquerade as the floor.
    const feetY = mob.y + mob.radius;
    const support = this.terrain.groundY(mob.x, Math.max(0, feetY - MOB.groundProbe), MOB.supportRange);
    if (support === null || Math.abs(mob.y + mob.radius - support) > MOB.groundTolerance) return;
    const budget = Math.min(mob.moveLeft, mob.speed * dt);
    const steps = Math.max(1, Math.ceil(budget / MOB.collisionStep));
    let moved = 0;
    for (let i = 0; i < steps; i += 1) {
      const previousX = mob.x;
      const nx = worldClamp(previousX + mob.moveDir * budget / steps, MOB.radius, WORLD_W - MOB.radius);
      if (nx === previousX) {
        mob.moveLeft = 0;
        break;
      }
      const currentGround = this.terrain.groundY(mob.x, Math.max(0, feetY - MOB.groundProbe), MOB.supportRange);
      // Include the allowed upward step so groundY finds the ledge top, not a point inside its wall.
      const scanStart = Math.max(0, mob.y - MOB.groundProbe - MOB.maxGroundStep);
      let nextGround: number | null;
      let rescanned = false;
      if (this.terrain.isSolid(nx, scanStart)) {
        // The scan would start inside a tunnel roof and mistake ceiling rock
        // for the floor: rescan from the mob's own (open) level instead.
        rescanned = true;
        // Probe from the feet (#480): from the center this finds slab-side
        // cells at body level instead of the floor top ahead.
        const below = this.terrain.groundY(
          nx,
          feetY - MOB.groundProbe,
          this.terrain.waterY - (feetY - MOB.groundProbe),
        );
        // Accept any genuine floor top (air immediately above, #480): from
        // the feet this probe finds the floor ahead even under low ceilings
        // and trench pinches full-body fits would reject; a slab-side cell
        // has solid above it and is not a floor.
        nextGround = below !== null && !this.terrain.isSolid(nx, below - 4) ? below : null;
      } else {
        nextGround = this.terrain.groundY(nx, scanStart, MOB.supportRange + MOB.maxGroundStep);
      }
      if (currentGround === null) {
        mob.moveLeft = 0;
        break;
      }
      // Same-level continuation (#480): an overhead slab can masquerade as a
      // tall step in the scan. If the mob's own floor continues ahead at its
      // level (air above it, below the center), walk on that instead of
      // jumping or cancelling against the slab.
      if (nextGround === null || Math.abs(nextGround - currentGround) > MOB.maxGroundStep) {
        const levelFloor = this.terrain.groundY(nx, mob.y, MOB.supportRange + MOB.maxGroundStep);
        if (
          levelFloor !== null &&
          levelFloor > mob.y &&
          !this.terrain.isSolid(nx, levelFloor - 4) &&
          Math.abs(levelFloor - currentGround) <= MOB.maxGroundStep
        ) {
          nextGround = levelFloor;
          rescanned = false;
        }
      }
      if (nextGround === null) {
        // Open-air scan found no floor in reach: a cliff edge. Step off and
        // fall with the order intact (#477). The rescan branch means rock
        // with no fittable floor ahead: truly blocked.
        if (rescanned) {
          mob.moveLeft = 0;
        } else {
          mob.onGround = false;
          mob.vx = mob.moveDir * mob.speed;
          mob.vy = 0;
          mob.fallDistance = 0;
        }
        break;
      }
      if (currentGround - nextGround > MOB.maxGroundStep) {
        // Too tall to walk: jump it only within mount reach, else give up
        // until the next order (#479 review: a rise over the mount reach
        // cannot be mounted, so attempts there would only waste the order).
        const rise = currentGround - nextGround;
        if (rise <= MOB_JUMP_REACH && mob.jumpAttempts < MOB.jumpAttemptsPerOrder) {
          mob.jumpAttempts += 1;
          mob.onGround = false;
          mob.vx = mob.moveDir * WORM.jumpPush;
          mob.vy = -MOB.jumpVelocity;
          mob.fallDistance = 0;
        } else {
          mob.moveLeft = 0;
        }
        break;
      }
      if (nextGround - currentGround > MOB.maxGroundStep) {
        // Steep drop within scan reach: walk off and fall (#477).
        mob.onGround = false;
        mob.vx = mob.moveDir * mob.speed;
        mob.vy = 0;
        mob.fallDistance = 0;
        break;
      }
      mob.x = nx;
      mob.y = nextGround - mob.radius;
      moved += Math.abs(nx - previousX);
    }
    mob.moveSpent += moved;
    mob.moveLeft = Math.max(0, mob.moveLeft - moved);
    if (mob.moveLeft === 0) { mob.moveDir = 0; mob.fleeing = false; }
  }

  private stepWorm(worm: Worm, dt: number): void {
    if (!worm.alive) return;
    if (worm.rope) {
      this.stepRopedWorm(worm, dt);
      return;
    }
    const isActive = worm.id === this.activeWormId;
    const keepPlannedAim = isActive && this.teams[worm.teamId].isAi && this.aiPlan !== null;
    // Action mode (#509): every worm is driven by its own sampled input, no
    // turn ownership or phase gate. Turn mode keeps the active-worm rules.
    const actionInput = this.actionMode ? this.actionInputs.get(worm.id) : undefined;
    const controlDir = actionInput ? actionInput.moveDir : this.moveDir;
    const canWalk =
      worm.onGround &&
      controlDir !== 0 &&
      (this.actionMode || (isActive && (this.phase === 'aim' || this.retreatActive)));

    if (canWalk) {
      const dir = controlDir;
      worm.vx = 0;
      const nx = worldClamp(worm.x + dir * WORM.walkSpeed * dt, 12, WORLD_W - 12);
      const bodyBlocked = this.terrain.isSolid(nx, worm.y - 12);
      const ahead = this.terrain.groundY(nx, worm.y - 18, 42);
      const slope = ahead === null ? null : ahead - worm.y;
      if (!bodyBlocked && (slope === null || slope <= 14)) {
        worm.x = nx;
        if (worm.facing !== dir && !keepPlannedAim) {
          worm.facing = dir as 1 | -1;
          if (!this.charging && !this.actionMode) worm.aimAngle = mirrorAngle(worm.aimAngle);
        }
        if (ahead !== null) {
          worm.y = ahead;
          worm.vy = 0;
          worm.onGround = true;
          worm.fallDistance = 0;
        } else {
          worm.onGround = false;
        }
      }
    }

    // Holding a direction in the air steers the jump, so a vertical hop can
    // still clear a ledge sideways. Disabled while launched (ragdoll) so the
    // explosion impulse is not fought.
    if (
      !worm.onGround &&
      !worm.launched &&
      controlDir !== 0 &&
      (this.actionMode || (isActive && (this.phase === 'aim' || this.retreatActive)))
    ) {
      worm.vx = controlDir * WORM.jumpPush;
    }

    // Ragdoll spin integration while off the ground.
    if (!worm.onGround) {
      worm.rotation += worm.spin * dt;
      worm.spin *= 0.985;
    }

    if (!worm.onGround) {
      worm.vy += GRAVITY * dt;
      // Parachute descent (#512): cap the sink rate so the drop is readable
      // and safe; launched/rope worms keep full gravity. No fall damage is
      // accumulated while the chute is open (landing branch clears it).
      if (worm.parachuting && !worm.launched && !worm.rope) {
        worm.vy = Math.min(worm.vy, ACTION.parachuteSpeed);
        worm.fallDistance = 0;
      }
      const dy = worm.vy * dt;
      const dx = worm.vx * dt;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dy), Math.abs(dx)) / 5));
      for (let i = 0; i < steps; i += 1) {
        if (worm.vx !== 0) {
          const nextX = worldClamp(worm.x + dx / steps, 12, WORLD_W - 12);
          if (nextX === 12 || nextX === WORLD_W - 12 || this.terrain.isSolid(nextX, worm.y - 12)) {
            if (worm.launched && Math.abs(worm.vx) > WORM.landingStopSpeed) {
              worm.vx = -worm.vx * WORM.wallRestitution;
            } else {
              worm.vx = 0;
            }
          } else {
            worm.x = nextX;
          }
        }
        const nextY = worm.y + dy / steps;
        if (dy < 0 && this.terrain.isSolid(worm.x, nextY - 24)) {
          // Rising head-first into rock bonks: back the feet out below the
          // ceiling and keep falling. The landing branch below would plant the
          // feet inside the ceiling with onGround set, then walk the worm up
          // through it.
          let airY = nextY - 24;
          let guard = 0;
          while (guard++ < 64 && this.terrain.isSolid(worm.x, airY)) airY += 1;
          // Only take the corrected pose when the feet land in open space: a
          // body taller than the gap holds position instead of clipping the floor.
          if (!this.terrain.isSolid(worm.x, airY) && !this.terrain.isSolid(worm.x, airY + 24)) worm.y = airY + 24;
          worm.vy = 0;
          break;
        }
        const hit = this.terrain.isSolid(worm.x, nextY);
        if (hit) {
          const landing = this.terrain.groundY(worm.x, nextY - Math.abs(dy / steps) - 6, 18);
          worm.y = landing ?? Math.floor(nextY / 4) * 4;
          const impactSpeed = Math.hypot(worm.vx, worm.vy);
          if (worm.launched && impactSpeed > WORM.landingStopSpeed) {
            // Tumble: reflect and keep flying.
            worm.vy = -worm.vy * WORM.restitution;
            worm.vx *= 0.55;
            worm.onGround = false;
            worm.fallDistance = 0;
            // keep launched true
          } else {
            worm.vy = 0;
            worm.vx = 0;
            worm.onGround = true;
            worm.launched = false;
            worm.spin = 0;
            worm.rotation = 0;
            this.applyFallDamage(worm);
          }
          break;
        }
        const stepDelta = dy / steps;
        worm.y = nextY;
        // Unlimited flips must not carry the worm out of the top of the world.
        if (worm.y < 0) {
          worm.y = 0;
          worm.vy = 0;
        }
        if (stepDelta > 0) worm.fallDistance += stepDelta;
        if (worm.y > this.terrain.waterY) {
          this.drown(worm);
          return;
        }
      }
    } else {
      const ground = this.terrain.groundY(worm.x, worm.y - 6, 24);
      if (ground === null) {
        worm.onGround = false;
        worm.vy = 0;
        worm.vx = 0;
        worm.fallDistance = 0;
      } else {
        worm.y = ground;
      }
    }
    // Walking and rope swings can reach the water without the falling branch
    // seeing it; the water is the one place a worm dies on contact.
    if (worm.y >= this.terrain.waterY) this.drown(worm);
  }

  private drown(worm: Worm): void {
    if (!worm.alive) return;
    worm.y = this.terrain.waterY;
    worm.hp = 0;
    this.events.push({ type: 'splash', x: worm.x, y: this.terrain.waterY });
    this.events.push({ type: 'death', x: worm.x, y: worm.y, color: this.teams[worm.teamId].color, wormId: worm.id, sourceTeam: null, cause: 'drown' });
    this.killWorm(worm, 'drown', null);
  }

  private applyFallDamage(worm: Worm): void {
    const drop = worm.fallDistance;
    worm.fallDistance = 0;
    if (worm.parachuting) {
      worm.parachuting = false;
      return;
    }
    if (drop > WORM.fallSafePx) {
      const amount = (drop - WORM.fallSafePx) * WORM.fallDamagePerPx;
      if (amount < 1) return;
      const hpDamage = this.vestSplit(worm, amount);
      worm.hp = Math.max(0, worm.hp - hpDamage);
      this.events.push({ type: 'hurt', x: worm.x, y: worm.y - 26, amount: Math.round(amount), wormId: worm.id, source: 'fall', sourceTeam: null, hp: Math.round(worm.hp) });
      if (worm.hp <= 0 && worm.alive) {
        this.events.push({ type: 'death', x: worm.x, y: worm.y, color: this.teams[worm.teamId].color, wormId: worm.id, sourceTeam: null, cause: 'fall' });
        this.killWorm(worm, 'fall', null);
      }
    }
  }

  private chunksFor(speed: number): number {
    return Math.max(1, Math.ceil((speed * (1 / 60)) / 5));
  }

  private stepProjectiles(dt: number): void {
    const survivors: Projectile[] = [];
    for (const p of this.projectiles) {
      // finish() clears the list when a pellet ends the match mid-step; stop
      // so a later pellet cannot mutate mob and loot state after the snapshot.
      if (this.phase === 'gameover') break;
      const def = WEAPONS[p.weapon];
      const drops = def.kind === 'drop';
      p.age += dt;
      p.trailTimer += dt;

      if (p.fuse !== null && p.age >= p.fuse) {
        this.explode(p.x, p.y, p.weapon, p.teamId);
        continue;
      }

      p.vy += PROJECTILE_GRAVITY * def.gravityScale * dt;
      p.vx += this.wind * def.windScale * WIND_FACTOR * dt;

      const speed = Math.hypot(p.vx, p.vy);
      const steps = this.chunksFor(speed);
      const sdt = dt / steps;
      let consumed = false;
      let hitWormOrMob = false;

      for (let i = 0; i < steps; i += 1) {
        const nx = p.x + p.vx * sdt;
        const ny = p.y + p.vy * sdt;

        if (p.weapon === 'shotgun') {
          for (const team of this.teams) {
            for (const w of team.worms) {
              if (!w.alive || w.teamId === p.teamId) continue;
              const d = Math.hypot(w.x - nx, w.y - 13 - ny);
              if (d < (p.nearDistance ?? Infinity)) {
                p.nearDistance = d;
                p.nearWormId = w.id;
              }
            }
          }
        }

        const mobVictim =
          p.weapon === 'shotgun'
            ? this.mobs.find((m) => m.alive && Math.hypot(m.x - nx, m.y - ny) < m.radius)
            : undefined;
        if (mobVictim) {
          mobVictim.hp = Math.max(0, mobVictim.hp - def.damage);
          this.logDebug('combat.mobHurt', 'Mob hurt by shotgun', {
            mobId: mobVictim.id,
            amount: def.damage,
            remainingHp: Math.round(mobVictim.hp),
            eventType: 'shotgun',
          }, 'system', `mob-${mobVictim.id}`);
          if (mobVictim.hp <= 0) {
            this.logDebug('combat.mobDeath', 'Mob killed by shotgun', { mobId: mobVictim.id, eventType: 'shotgun' }, 'system', `mob-${mobVictim.id}`);
            this.killMob(mobVictim, p.teamId);
          } else {
            this.knockMob(mobVictim, p.vx, p.vy, def.damage);
          }
          this.events.push({ type: 'impact', x: nx, y: ny });
          consumed = true;
          hitWormOrMob = true;
          break;
        }

        const victim = drops
          ? undefined
          : this.teams
              .flatMap((team) => team.worms)
              .find(
                (w) =>
                  w.alive &&
                  !(w.id === (p.shooterId ?? this.activeWormId) && p.age < 0.14) &&
                  Math.hypot(w.x - nx, w.y - 13 - ny) < 14 + WORM.radius * 0.4,
              );
        if (victim) {
          if (p.weapon === 'shotgun') {
            this.hurt(victim, def.damage, p.x, p.y, p.teamId, 0.35);
            this.events.push({ type: 'impact', x: nx, y: ny });
            consumed = true;
            hitWormOrMob = true;
            break;
          }
          this.explode(nx, ny, p.weapon, p.teamId);
          consumed = true;
          break;
        }

        if (this.terrain.isSolid(nx, ny)) {
          if (drops) {
            // A thrown charge rests where it lands; only the fuse sets it off.
            p.vx = 0;
            p.vy = 0;
            break;
          }
          if (def.bounces) {
            const hitX = this.terrain.isSolid(nx, p.y);
            const hitY = this.terrain.isSolid(p.x, ny);
            if (hitX) p.vx = -p.vx * BOUNCE.x;
            if (hitY) p.vy = -p.vy * BOUNCE.y;
            if (!hitX && !hitY) {
              p.vx = -p.vx * BOUNCE.x;
              p.vy = -p.vy * BOUNCE.y;
            }
            p.x += p.vx * sdt;
            p.y += p.vy * sdt;
            if (p.age > 0.1) this.events.push({ type: 'bounce', x: p.x, y: p.y });
          } else {
            this.explode(nx, ny, p.weapon, p.teamId);
            consumed = true;
            break;
          }
        }

        p.x = nx;
        p.y = ny;

        if (p.x < -60 || p.x > WORLD_W + 60 || p.y > this.terrain.waterY) {
          this.events.push({ type: 'splash', x: Math.max(0, Math.min(WORLD_W, p.x)), y: this.terrain.waterY });
          consumed = true;
          break;
        }
        const life = def.life;
        if (life !== null && p.age >= life) {
          consumed = true;
          break;
        }
      }

      // A shotgun pellet that whistled past an enemy without touching anyone
      // earns that worm a mockery line (same event the blast path uses).
      if (p.weapon === 'shotgun' && consumed && !hitWormOrMob && p.nearWormId) {
        const hitRadius = 14 + WORM.radius * 0.4;
        const distance = p.nearDistance ?? Infinity;
        if (distance > hitRadius && distance <= hitRadius + SPEECH.shotgunNearMissBandPx) {
          const worm = this.teams.flatMap((t) => t.worms).find((w) => w.id === p.nearWormId && w.alive);
          if (worm) {
            this.events.push({
              type: 'nearMiss', x: worm.x, y: worm.y - 26,
              wormId: worm.id, sourceTeam: p.teamId, distance: Math.round(distance),
            });
          }
        }
      }

      if (!consumed) survivors.push(p);
    }
    // finish() clears the list when an explosion ends the match mid-step.
    this.projectiles = this.phase === 'gameover' ? [] : survivors;
  }

  private nearestEnemy(worm: Worm, visibleOnly = false): Worm | null {
    const targets = this.teams
      .filter((t) => t.id !== worm.teamId)
      .flatMap((t) => t.worms)
      .filter((w) => w.alive && (!visibleOnly || this.canWormSee(worm, w.x, w.y - WORM.radius)));
    return (
      targets.sort(
        (a, b) => Math.hypot(a.x - worm.x, a.y - worm.y) - Math.hypot(b.x - worm.x, b.y - worm.y),
      )[0] ?? null
    );
  }

  private aliveAiWorms() {
    return this.teams.flatMap((team) =>
      team.worms.filter((w) => w.alive).map((w) => ({ id: w.id, teamId: w.teamId, x: w.x, y: w.y, hp: w.hp })),
    );
  }

  /** Planner scope: worms plus live mobs inside melee range (#125: target mobs when the closer threat), so the CPU reacts to an adjacent mob instead of idling. -1 is not a real team, so mobs never count as allies. Only what the worm can see is a target (#491). */
  private aiScopeWorms(worm: Worm) {
    return [
      ...this.aliveAiWorms().filter((v) => v.teamId === worm.teamId || this.canWormSee(worm, v.x, v.y - WORM.radius)),
      ...this.mobs
        .filter((m) => m.alive && Math.hypot(m.x - worm.x, m.y - worm.y) <= MOB.attackRange && this.canWormSee(worm, m.x, m.y - MOB.radius * 0.5))
        .map((m) => ({ id: `mob-${m.id}`, teamId: -1, x: m.x, y: m.y, hp: m.hp })),
    ];
  }

  /** Hidden enemy worms: not targets, but real bodies projectiles collide with. */
  private aiWormBlockers(worm: Worm) {
    return this.aliveAiWorms().filter((v) => v.teamId !== worm.teamId && !this.canWormSee(worm, v.x, v.y - WORM.radius));
  }

  /** Every live mob: shotgun pellets collide far beyond melee range. */
  private aiMobBlockers() {
    return this.mobs
      .filter((m) => m.alive)
      .map((m) => ({ id: `mob-${m.id}`, teamId: -1, x: m.x, y: m.y, hp: m.hp }));
  }

  /** Run the planner from the worm's current spot. */
  private buildAiPlan(worm: Worm): AiTurnPlan | null {
    const plan = planAiTurn({
      terrain: this.terrain,
      worm: { id: worm.id, teamId: worm.teamId, x: worm.x, y: worm.y, hp: worm.hp },
      worms: this.aiScopeWorms(worm),
      mobBlockers: this.aiMobBlockers(),
      wormBlockers: this.aiWormBlockers(worm),
      ammo: { ...this.teams[this.activeTeam].ammo },
      wind: this.wind,
      timeLeft: this.timeLeft,
      difficulty: DIFFICULTY[this.config.difficulty],
      rng: this.rng,
      revengeFocus: this.visibleRevengeFocus(worm),
      mines: this.loot.filter(l=>l.kind==='mine' && l.x>=0).map(l=>({x:l.x,y:l.y})),
      pickups: this.loot.filter((l) => l.x >= 0 && l.kind !== 'mine').map((l) => ({ x: l.x, y: l.y, kind: l.kind as 'ammo' | 'secret' })),
      exploreTargets: this.terrain.shafts.map((x) => ({ x, y: this.terrain.surfaceY(x) })),
      profile: resolveTeamProfile(this.config, this.activeTeam),
    });
    if (plan) this.aiPlanAttempts += 1;
    return plan;
  }

  private aiShotIsUseful(worm: Worm, weapon: WeaponId, retreatX: number | null = null): boolean {
    return isUsefulAiShot({
      terrain: this.terrain,
      shooter: { id: worm.id, teamId: worm.teamId, x: worm.x, y: worm.y, hp: worm.hp },
      worms: this.aiScopeWorms(worm),
      mobBlockers: this.aiMobBlockers(),
      wormBlockers: this.aiWormBlockers(worm),
      weapon,
      angle: worm.aimAngle,
      power: Math.max(0.12, this.power),
      wind: this.wind,
      revengeFocus: this.visibleRevengeFocus(worm),
      retreatX,
      profile: resolveTeamProfile(this.config, worm.teamId),
    });
  }

  /**
   * The plan died but the clock did not: retarget in place, else spend the
   * remaining time like it matters — close distance for a later retry, or
   * back off when weak and crowded. Passes when the per-turn plan budget
   * is spent (#451) or time is truly out.
   * shortcut: no hide-in-cover pose; the planner scores no cover, revisit with a cover model.
   */
  private aiSalvageTurn(worm: Worm, retreatX: number): boolean {
    // A rejected replacement shot from the same spot must not loop forever:
    // one in-place retarget, then move. Progress resets the bound.
    if (this.aiSalvageX === null || Math.abs(worm.x - this.aiSalvageX) > 6) {
      this.aiSalvageX = worm.x;
      this.aiSalvageShots = 0;
    }
    if (this.aiSalvageShots < 1 && this.tryAiFallbackShot(worm, retreatX)) {
      this.aiSalvageShots += 1;
      return true;
    }
    // Movement resets the per-position shot bound above, so a trapped worm
    // would replan forever; the per-turn budget is the stop (#451).
    if (this.aiPlanAttempts >= AI.maxPlanAttemptsPerTurn) return false;
    const enemy = this.nearestEnemy(worm);
    if (!enemy || this.timeLeft <= 1.5) return false;
    const weak = worm.hp < worm.maxHp * 0.5;
    // Full distance: a worm far below the enemy is not crowded by it.
    const crowded = Math.hypot(enemy.x - worm.x, enemy.y - worm.y) < 260;
    this.aiSalvageMode = weak && crowded ? 'flee' : 'advance';
    if (this.aiSalvageMode === 'flee') {
      const dir = worm.x <= enemy.x ? -1 : 1;
      this.aiFallbackX = Math.min(WORLD_W - 12, Math.max(12, worm.x + dir * 320));
    } else {
      this.aiFallbackX = enemy.x;
    }
    this.aiPlan = null;
    this.aiFallbackRetry = 1;
    // Salvage starts a fresh movement window: unlike a paper plan adoption,
    // it always commands a walk, so the stuck detector must measure the new
    // attempt rather than inheriting blockage from the dead plan.
    this.aiStall = 0;
    this.aiLastX = worm.x;
    this.aiBlockedLogged = false;
    this.logDebug('ai.salvage', 'AI reusing leftover time instead of passing', { wormId: worm.id, mode: this.aiSalvageMode, toX: this.aiFallbackX }, 'cpu', worm.id);
    return true;
  }

  /** Retarget once from the worm's actual pose when movement is blocked. */
  private tryAiFallbackShot(worm: Worm, retreatX = worm.x): boolean {
    // Budget first (#451 review): movement resets aiSalvageShots, so gating
    // only after adoption let a fourth plan in. An already-adopted plan at
    // the budget still gets its firing check; this only refuses new adoptions.
    if (this.aiPlanAttempts >= AI.maxPlanAttemptsPerTurn) return false;
    const target = this.nearestEnemy(worm, true);
    if (!target) {
      // Movement may follow an unseen enemy, but a shot may not (#491).
      if (this.nearestEnemy(worm)) {
        this.logDebug('ai.fallbackHidden', 'AI target is out of sight', { wormId: worm.id }, 'cpu', worm.id);
      }
      return false;
    }
    this.logDebug('ai.fallback', 'AI falling back to shot from current position', { wormId: worm.id, targetId: target.id, targetTeam: target.teamId, fromX: worm.x }, 'cpu', worm.id, 'warn');
    const shot = planAiShot(
      this.terrain,
      { id: worm.id, teamId: worm.teamId, x: worm.x, y: worm.y, hp: worm.hp },
      this.aiScopeWorms(worm),
      this.wind,
      DIFFICULTY[this.config.difficulty],
      this.rng,
      undefined,
      resolveTeamProfile(this.config, worm.teamId),
      this.aiWormBlockers(worm),
    );
    if (!shot) {
      this.logDebug('ai.noFallbackShot', 'AI found no damaging fallback shot', { wormId: worm.id, targetId: target.id, x: worm.x, y: worm.y }, 'cpu', worm.id, 'warn');
      return false;
    }
    this.logDebug('ai.fallbackShot', 'AI computed fallback shot', { wormId: worm.id, targetId: target.id, angle: shot.angle, power: shot.power }, 'cpu', worm.id);
    this.aiPlan = {
      kind: 'attack',
      weapon: 'bazooka',
      fireX: worm.x,
      fireY: worm.y,
      angle: clampAngle(shot.angle),
      power: shot.power,
      retreatX,
    };
    this.weapon = 'bazooka';
    this.moveDir = 0;
    this.aiFallbackX = null;
    // Fallback adoptions spend the same per-turn budget (#451 review): a
    // planner that only returns null must not bypass it via recovery shots.
    this.aiPlanAttempts += 1;
    return true;
  }

  /** Use the existing bounded recovery when the straight no-plan walk stalls. */
  private tryAiNoPlanRecovery(worm: Worm, dir: -1 | 0 | 1, mineAhead: boolean): boolean {
    const atWorldEdge = (dir === -1 && worm.x <= 12) || (dir === 1 && worm.x >= WORLD_W - 12);
    if (!mineAhead && !atWorldEdge && dir !== 0 && this.aiJumpCount < 2 && (this.aiJumpDeadline === null || this.timeLeft > this.aiJumpDeadline)) {
      if (this.aiJumpDeadline === null) this.aiJumpDeadline = this.timeLeft - AI.jumpWindowSeconds;
      this.aiJump(dir);
      this.aiJumpCount += 1;
      this.logDebug('ai.jump', 'AI jumped over blocked fallback path', { wormId: worm.id, jumpCount: this.aiJumpCount, fromX: worm.x, dir }, 'cpu', worm.id);
      this.aiStall = 0;
      this.aiLastX = worm.x;
      this.aiBlockedLogged = false;
      return true;
    }
    return this.tryAiFallbackShot(worm);
  }

  /** Log the fresh plan with its target, so retries and first tries look the same. */
  private logAiPlan(worm: Worm): void {
    const plan = this.aiPlan;
    if (!plan) return;
    const target = this.nearestEnemy(worm);
    this.logDebug('ai.plan', 'AI planned turn', {
      wormId: worm.id,
      targetId: target?.id,
      targetTeam: target?.teamId,
      kind: plan.kind,
      fireX: plan.fireX,
      fireY: plan.fireY,
      angle: plan.angle,
      power: plan.power,
      weapon: plan.weapon,
      retreatX: plan.retreatX,
      profile: resolveTeamProfile(this.config, worm.teamId),
      wind: this.wind,
      mood: this.revengeFocusByTeam[this.activeTeam] ? 'revenge' : 'normal',
    }, 'cpu', worm.id);
  }

  private aimAt(angle: number, power: number): void {
    const worm = this.activeWorm;
    if (!worm) return;
    worm.aimAngle = clampAngle(angle);
    worm.facing = Math.cos(worm.aimAngle) >= 0 ? 1 : -1;
    this.power = power;
  }

  /** Slew the CPU reticle toward its selected shot instead of teleporting it at fire time. */
  private steerAiAim(angle: number, power: number, dt: number): void {
    const worm = this.activeWorm;
    if (!worm) return;
    const delta = clampAngle(angle) - worm.aimAngle;
    const step = Math.min(Math.abs(delta), AI.aimRadiansPerSecond * dt);
    this.aimAt(worm.aimAngle + Math.sign(delta) * step, power);
  }

  /**
   * The AI walks to its firing spot, fires the planned weapon, then keeps
   * walking to its retreat spot while the post-fire window is open.
   */
  private updateAi(dt: number): void {
    const worm = this.activeWorm;
    if (!worm) return;

    if (worm.rope) {
      const plan = this.aiPlan;
      const targetX = plan?.fireX ?? worm.x;
      const targetGround = plan?.fireY ?? worm.y;
      this.moveDir = Math.abs(targetX - worm.x) <= 6 ? 0 : targetX > worm.x ? 1 : -1;
      this.reelDir = -1;
      if (
        worm.y <= targetGround - 4 ||
        (this.aiRopeDeadline !== null && this.timeLeft <= this.aiRopeDeadline)
      ) {
        this.moveDir = 0;
        this.reelDir = 0;
        this.releaseRope(worm);
        this.aiStall = 0;
        this.aiLastX = worm.x;
      }
      return;
    }

    if (this.retreatActive) {
      const dx = this.aiPlan ? this.aiPlan.retreatX - worm.x : 0;
      this.moveDir = Math.abs(dx) <= 6 ? 0 : dx > 0 ? 1 : -1;
      return;
    }

    if (this.phase !== 'aim' || this.hasFired) return;

    if (!this.aiPlan) {
      // No-plan fallback (#298): the planner found no scoring shot, but time
      // remains. Walk toward the nearest enemy and retry from the new spot
      // instead of passing the turn ~0.9s in. Only pass when truly stuck.
      // shortcut: straight-line walk with bounded jumps, no pathfinding; revisit with a walk simulation.
      if (this.aiFallbackX !== null) {
        const dxFallback = this.aiFallbackX - worm.x;
        const dir: -1 | 0 | 1 = Math.abs(dxFallback) <= 6 ? 0 : dxFallback > 0 ? 1 : -1;
        // Anti-feed: never step onto a mine or off a cliff while blind-rushing.
        const probeX = worm.x + dir * 16;
        const mineAhead =
          dir !== 0 &&
          this.loot.some((l) => l.kind === 'mine' && Math.hypot(l.x - probeX, l.y - worm.y) < 60);
        const groundAhead = dir !== 0 ? this.terrain.groundY(probeX, worm.y - 18, 42) : 0;
        if (dir === 0 || mineAhead || groundAhead === null) {
          this.moveDir = 0;
          this.aiStall += dt;
        } else {
          this.moveDir = dir;
          if (Math.abs(worm.x - this.aiLastX) < 0.5) this.aiStall += dt;
          else {
            this.aiStall = 0;
            this.aiLastX = worm.x;
            this.aiBlockedLogged = false;
          }
        }
        this.aiFallbackRetry -= dt;
        if (this.aiFallbackRetry <= 0) {
          this.aiPlan = this.buildAiPlan(worm);
          this.aiLastX = worm.x;
          // Failed retries must preserve blocked time or a cliff can stall until the turn timer expires.
          if (this.aiPlan) {
            // A fresh plan is not progress: keep the stall clock running
            // until the worm actually moves or fires.
            this.aiBlockedLogged = false;
            this.aiFallbackX = null;
            this.logAiPlan(worm);
          } else {
            this.aiFallbackRetry = 1;
            const enemy = this.nearestEnemy(worm);
            if (enemy && this.aiSalvageMode === 'flee') {
              const dir = worm.x <= enemy.x ? -1 : 1;
              this.aiFallbackX = Math.min(WORLD_W - 12, Math.max(12, worm.x + dir * 320));
            } else if (enemy) {
              this.aiFallbackX = enemy.x;
            }
          }
        }
        if (!this.aiPlan) {
          if (this.aiStall >= 1.5 && worm.onGround && this.tryAiNoPlanRecovery(worm, dir, mineAhead)) return;
          if (this.aiStall >= 1.5 || this.timeLeft <= 0.5) {
            this.moveDir = 0;
            this.aiThinking = false;
            this.aiFallbackX = null;
            this.finishTurn();
          }
          return;
        }
      } else {
        this.aiTimer -= dt;
        if (this.aiTimer > 0) return;

        this.aiPlan = this.buildAiPlan(worm);
        this.aiLastX = worm.x;
        this.aiStall = 0;
        this.aiJumpCount = 0;
        this.aiRopeCount = 0;
        this.aiBlockedLogged = false;

        if (!this.aiPlan) {
          this.logDebug('ai.noPlan', 'AI found no plan', { wormId: worm.id, teamId: worm.teamId }, 'cpu', worm.id, 'warn');
          const enemy = this.nearestEnemy(worm);
          if (!enemy || this.timeLeft <= 1) {
            this.aiThinking = false;
            this.finishTurn();
            return;
          }
          this.aiFallbackX = enemy.x;
          this.aiFallbackRetry = 1;
          this.logDebug('ai.fallbackWalk', 'AI advancing toward enemy without a plan', { wormId: worm.id, targetId: enemy.id, fromX: worm.x, toX: enemy.x }, 'cpu', worm.id);
          return;
        }
        this.logAiPlan(worm);
      }
    }

    const plan = this.aiPlan;
    // Keep the selected weapon visible while the CPU moves into firing position.
    this.weapon = plan.weapon;
    const distance = plan.fireX - worm.x;
    const planGround = this.terrain.groundY(plan.fireX, Math.max(0, worm.y - ROPE.range - 12), this.terrain.waterY);
    const planInReach = planGround !== null && worm.y - planGround <= JUMP_REACH;
    const planTarget = planGround ?? plan.fireY;

    // A high spot is worth an early rope cast from a distance; walking into the
    // wall first only leaves the worm without a shallow anchor angle.
    if (!planInReach && worm.onGround && Math.abs(distance) <= ROPE.range * 0.95 && this.aiRopeCount < 2) {
      if (this.aiRopeDeadline === null) {
        this.aiRopeDeadline = this.timeLeft - AI.ropeWindowSeconds;
      }
      if (this.timeLeft > this.aiRopeDeadline) {
        const ropePlan = planRopeClimb(
          this.terrain,
          { id: worm.id, teamId: worm.teamId, x: worm.x, y: worm.y },
          plan.fireX,
          planTarget,
        );
        if (ropePlan) {
          this.aimAt(ropePlan.angle, this.power);
          this.toggleRope(worm);
          if (worm.rope) {
            this.aiRopeCount += 1;
            this.logDebug('ai.rope', 'AI used rope to climb', { wormId: worm.id, ropeCount: this.aiRopeCount, fireX: plan.fireX, fromX: worm.x }, 'cpu', worm.id);
            this.aiStall = 0;
            this.aiLastX = worm.x;
            return;
          }
        }
      }
    }

    if (Math.abs(distance) > 6) {
      this.moveDir = distance > 0 ? 1 : -1;
      if (Math.abs(worm.x - this.aiLastX) < 0.5) this.aiStall += dt;
      else {
        this.aiStall = 0;
        this.aiLastX = worm.x;
        this.aiBlockedLogged = false;
      }
      // Blocked or out of turn time: take the best bazooka shot from here.
      if (this.aiStall < 1.5 && this.timeLeft > 0.5) return;

      if (!this.aiBlockedLogged) {
        this.aiBlockedLogged = true;
        this.logDebug('ai.blocked', 'AI movement blocked', {
          wormId: worm.id,
          x: worm.x,
          fireX: plan.fireX,
          stall: Math.round(this.aiStall * 100) / 100,
          planInReach,
          ropeCount: this.aiRopeCount,
          jumpCount: this.aiJumpCount,
        }, 'cpu', worm.id, 'warn');
      }

      // A blocked AI walk climbs with the rope when the ledge is too high,
      // otherwise jumps for a bounded window, then shoots from here.
      if (this.aiStall >= 1.5 && worm.onGround) {
        if (!planInReach && this.aiRopeCount < 2) {
          if (this.aiRopeDeadline === null) {
            this.aiRopeDeadline = this.timeLeft - AI.ropeWindowSeconds;
          }
          if (this.timeLeft > this.aiRopeDeadline) {
            const ropePlan = planRopeClimb(
              this.terrain,
              { id: worm.id, teamId: worm.teamId, x: worm.x, y: worm.y },
              plan.fireX,
              planTarget,
            );
            if (ropePlan) {
              this.aimAt(ropePlan.angle, this.power);
              this.toggleRope(worm);
              if (worm.rope) {
                this.logDebug('ai.rope', 'AI used rope after block', { wormId: worm.id, ropeCount: this.aiRopeCount, fromX: worm.x, fireX: plan.fireX }, 'cpu', worm.id);
                this.aiStall = 0;
                this.aiLastX = worm.x;
                return;
              }
            }
          }
        } else if (this.aiJumpCount < 2 && (this.aiJumpDeadline === null || this.timeLeft > this.aiJumpDeadline)) {
          if (this.aiJumpDeadline === null) {
            this.aiJumpDeadline = this.timeLeft - AI.jumpWindowSeconds;
          }
          this.aiJump(this.moveDir);
          this.aiJumpCount += 1;
          this.logDebug('ai.jump', 'AI jumped', { wormId: worm.id, jumpCount: this.aiJumpCount, fromX: worm.x, dir: this.moveDir }, 'cpu', worm.id);
          this.aiStall = 0;
          this.aiLastX = worm.x;
          return;
        }
      }

      this.moveDir = 0;
      // Retarget once, then give the visible reticle time to reach this fallback shot.
      // A dead fallback spends leftover time advancing instead of passing early.
      if (this.aiSalvageTurn(worm, plan.retreatX)) return;
      this.aiPlan = null;
      this.aiThinking = false;
      this.finishTurn();
      return;
    }

    this.moveDir = 0;
    // update() slews the reticle each frame; never fire along a different angle.
    if (Math.abs(clampAngle(plan.angle) - worm.aimAngle) > 1e-6) return;
    // Drop scoring assumes the grounded planting pose; an airborne charge would land elsewhere.
    if (WEAPONS[plan.weapon].kind === 'drop' && !worm.onGround) return;
    if (!this.aiShotIsUseful(worm, plan.weapon, plan.retreatX)) {
      this.logDebug('ai.planInvalid', 'AI plan no longer damages an enemy from the firing pose', { wormId: worm.id, weapon: plan.weapon, angle: worm.aimAngle, power: Math.max(0.12, this.power), x: worm.x, y: worm.y }, 'cpu', worm.id, 'warn');
      // The firing pose failed, not the turn: reuse the clock before passing.
      if (this.aiSalvageTurn(worm, plan.retreatX)) return;
      this.aiPlan = null;
      this.aiThinking = false;
      this.finishTurn();
      return;
    }
    this.weapon = plan.weapon;
    this.aiThinking = false;
    this.logDebug('ai.fire', 'AI fired', { wormId: worm.id, weapon: plan.weapon, angle: worm.aimAngle, power: Math.max(0.12, this.power), x: worm.x, y: worm.y }, 'cpu', worm.id);
    this.fire();
  }

  /** Record one worm's held input for the next fixed step(s) in action mode (#509). */
  setActionInput(wormId: string, input: ActionInput): void {
    if (!this.actionMode) return;
    const prev = this.actionInputs.get(wormId);
    const next = { ...input };
    this.actionInputs.set(wormId, next);
    this.actionExternalInputs.add(wormId);
    // Change-only logging (#511) for humans; externally driven AI worms are
    // logged every call because updateAction clears their override each tick
    // and replay must re-apply it after the bot regenerates its input.
    const isAiWorm = this.teams.some((t) => t.isAi && t.worms.some((w) => w.id === wormId));
    if (isAiWorm || !prev || !sameActionInput(prev, next)) {
      this.actionLog.push({ tick: this.tick, wormId, input: { ...next } });
    }
  }

  /** A worm's finite action ammo, lazily seeded from the weapon defaults. */
  private actionAmmoOf(worm: Worm): Partial<Record<WeaponId, number>> {
    worm.actionAmmo ??= { grenade: WEAPONS.grenade.ammo ?? 0, shotgun: WEAPONS.shotgun.ammo ?? 0 };
    return worm.actionAmmo;
  }

  private fireAction(worm: Worm, weaponId: WeaponId, fuseOverride: number | null): boolean {
    if (!worm.alive) return false;
    const def = WEAPONS[weaponId];
    const team = this.teams[worm.teamId];
    const ammo = this.actionAmmoOf(worm);
    if (def.ammo !== null && (ammo[weaponId] ?? 0) <= 0) return false;
    if (worm.launched || worm.rope) return false;
    const angle = worm.aimAngle;
    const speed = def.speedMax;
    if (def.ammo !== null) ammo[weaponId] = (ammo[weaponId] ?? 0) - 1;
    const muzzleX = worm.x + Math.cos(angle) * 18;
    const muzzleY = worm.y - 14 + Math.sin(angle) * 18;
    this.projectiles.push({
      id: (this.projectileId += 1),
      weapon: weaponId,
      teamId: team.id,
      shooterId: worm.id,
      x: muzzleX,
      y: muzzleY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      age: 0,
      fuse: fuseOverride ?? def.fuse,
      trailTimer: 0,
    });
    this.events.push({ type: 'fire', x: muzzleX, y: muzzleY, angle, weapon: weaponId, teamId: team.id, wormId: worm.id });
    if (weaponId === 'shotgun') {
      this.events.push({ type: 'shotgun', x: muzzleX, y: muzzleY, angle });
      this.projectiles.push({
        id: (this.projectileId += 1),
        weapon: weaponId,
        teamId: team.id,
        shooterId: worm.id,
        x: muzzleX,
        y: muzzleY,
        vx: Math.cos(angle + SHOTGUN.spread) * speed,
        vy: Math.sin(angle + SHOTGUN.spread) * speed,
        age: 0,
        fuse: def.fuse,
        trailTimer: 0,
      });
    }
    worm.cooldowns = { ...worm.cooldowns, [weaponId]: def.cooldown ?? 0 };
    this.alertNearbyMobs(worm.x, worm.y - 14, MOB.shotNoiseThreat, team.id);
    return true;
  }

  /**
   * Continuous bot brain (#508): one Warzone-style bot for every CPU worm.
   * Decisions run on a cadence (not per tick): pick/refresh the nearest
   * visible enemy, choose weapon by range and ammo, lead the target with
   * the shared simulateShot, strafe or retreat, walk to beneficial loot
   * when no shot is scheduled, and fire only after the reaction delay.
   * Jump first on walls, rope as the tall fallback (#517).
   * The duel difficulty setting is intentionally ignored in action mode.
   */
  private actionCpuInput(worm: Worm): ActionInput {
    let brain = this.actionCpuBrain.get(worm.id);
    if (!brain) {
      brain = {
        nextDecisionTick: this.tick,
        targetId: null,
        strafeDir: 0,
        strafeUntilTick: 0,
        fireAtTick: -1,
        lastX: worm.x,
        stuckSinceTick: -1,
        failedJumpTick: -1,
        ropeAttachTick: -1,
        lootGoalId: null,
      };
      this.actionCpuBrain.set(worm.id, brain);
    }

    // Stuck tracking (cheap, per tick): no horizontal progress while trying
    // to move means the next decision must jump/rope out.
    const wantMove = worm.onGround && brain.strafeDir !== 0;
    if (wantMove && Math.abs(worm.x - brain.lastX) < 0.5) {
      if (brain.stuckSinceTick < 0) brain.stuckSinceTick = this.tick;
    } else if (worm.onGround || brain.strafeDir === 0) {
      brain.stuckSinceTick = -1;
      brain.lastX = worm.x;
    }
    const stuckTicks = Math.round(ACTION.cpuStuckSeconds * 60);
    const stuck = brain.stuckSinceTick >= 0 && this.tick - brain.stuckSinceTick >= stuckTicks;

    // Cadence gate: between decisions, repeat the last held movement and
    // keep the current aim; fire is a single pulse at the reaction tick
    // (fireAction enforces cooldown/ammo, the input must not spam held fire).
    const held = this.actionInputs.get(worm.id);
    // A remembered fire pulse must not outlive its decision window: if a new
    // decision is due this tick the block below re-evaluates sight/ammo.
    if (brain.targetId && this.tick < brain.nextDecisionTick && held) {
      const targetNow = this.teams.flatMap((t) => t.worms).find((w) => w.id === brain!.targetId && w.alive);
      if (targetNow) {
        const blockedMove = held.moveDir !== 0 && worm.onGround &&
          this.terrain.isSolid(worm.x + held.moveDir * 30, worm.y - 12);
        const due = this.tick >= brain.fireAtTick &&
          this.canWormSee(worm, targetNow.x, targetNow.y - 14);
        if (this.tick >= brain.fireAtTick) brain.fireAtTick = Number.MAX_SAFE_INTEGER;
        if (stuck || blockedMove) brain.failedJumpTick = this.tick;
        return {
          moveDir: held.moveDir,
          aimAngle: worm.aimAngle,
          jump: stuck || blockedMove,
          fire: due,
          weapon: worm.actionWeapon ?? 'bazooka',
          rope: worm.rope ? true : held.rope ?? false,
          reel: worm.rope ? -1 : 0,
        };
      }
      brain.nextDecisionTick = this.tick;
    }

    // --- Decision tick -----------------------------------------------------
    brain.nextDecisionTick = this.tick + Math.max(1, Math.round(ACTION.cpuDecisionSeconds * 60));
    let target: Worm | null = null;
    let best = Infinity;
    for (const t of this.teams) {
      if (t.id === worm.teamId) continue;
      for (const w of t.worms) {
        if (!w.alive) continue;
        const d = Math.hypot(w.x - worm.x, w.y - worm.y);
        if (d < best) { best = d; target = w; }
      }
    }
    if (!target) {
      brain.targetId = null;
      return { moveDir: 0, aimAngle: worm.aimAngle, jump: false, fire: false, weapon: 'bazooka', rope: false, reel: 0 };
    }
    brain.targetId = target.id;
    const dx = target.x - worm.x;
    const dy = target.y - worm.y;
    const dist = Math.hypot(dx, dy);
    const ammo = this.actionAmmoOf(worm);
    const retreat = worm.hp < ACTION.cpuRetreatHp;

    // Weapon by range and ammo: shotgun close, bazooka mid, grenade when the
    // direct line is blocked (arc over cover).
    const los = this.terrain.lineOfSight(worm.x, worm.y - 14, target.x, target.y - 14);
    const sightForWeapon = this.canWormSee(worm, target.x, target.y - 14);
    let weapon: WeaponId = 'bazooka';
    if (dist <= ACTION.cpuShotgunRange && (ammo.shotgun ?? 0) > 0 && los && sightForWeapon) weapon = 'shotgun';
    else if (!los && sightForWeapon && (ammo.grenade ?? 0) > 0 && dist < ACTION.cpuBazookaRange) weapon = 'grenade';
    worm.actionWeapon = weapon;

    // Fireable now: a bot that can shoot must never divert to loot instead
    // (#508). This same gate schedules the reaction pulse at the end.
    const canFire = weapon === 'shotgun'
      ? los && sightForWeapon && dist <= ACTION.cpuShotgunRange * 1.4
      : sightForWeapon && dist < ACTION.cpuBazookaRange && (los || weapon === 'grenade');
    // Loot seeking: with no shot scheduled, walk to the nearest crate that
    // actually helps (secret heals, plate vests, ammo grants grenades). The
    // goal is retained and revalidated across airborne jump/rope recovery
    // so a crate past a wall keeps guiding the bot instead of being
    // forgotten the moment it leaves the ground. Sight-gated like firing:
    // a surface bot must not steer to a crate hidden in the subsoil (the
    // renderer hides it from the player the same way).
    let loot: LootItem | null = null;
    if (!canFire) {
      const maxVest = ACTION.maxVestPlates * ACTION.plateDurability;
      const beneficial = (item: LootItem): boolean => item.x >= 0 && this.canWormSee(worm, item.x, item.y) && (item.kind === 'secret' ? worm.hp < worm.maxHp
        : item.kind === 'plate' ? worm.vest < maxVest
        : item.kind === 'ammo' ? (ammo.grenade ?? 0) <= 0
        : false);
      const goal = brain.lootGoalId !== null ? this.loot.find((i) => i.id === brain.lootGoalId) : undefined;
      if (goal && beneficial(goal) && Math.hypot(goal.x - worm.x, goal.y - worm.y) <= ACTION.cpuLootSeekRange) {
        loot = goal;
      } else if (worm.onGround) {
        let lootBest = Infinity;
        for (const item of this.loot) {
          if (!beneficial(item)) continue;
          const d = Math.hypot(item.x - worm.x, item.y - worm.y);
          if (d <= ACTION.cpuLootSeekRange && d < lootBest) { lootBest = d; loot = item; }
        }
      }
      brain.lootGoalId = loot ? loot.id : null;
    } else {
      brain.lootGoalId = null;
    }

    // Movement intent: hold standoff, strafe inside it, retreat when hurt.
    const standoff = weapon === 'shotgun' ? ACTION.cpuStandoffShotgun : weapon === 'grenade' ? ACTION.cpuStandoffGrenade : ACTION.cpuStandoffBazooka;
    const toward = Math.sign(dx) as -1 | 1;
    let moveDir: -1 | 0 | 1 = 0;
    if (loot && Math.abs(loot.x - worm.x) > 1) {
      // No strafe this decision: walk the crate down. The shared blocked/
      // stuck handling below turns a wall into a jump (or rope) as usual.
      moveDir = Math.sign(loot.x - worm.x) as -1 | 1;
      brain.strafeDir = moveDir;
    } else if (retreat) {
      moveDir = (toward === 1 ? -1 : 1) as -1 | 1;
      brain.strafeDir = moveDir;
    } else if (Math.abs(dx) > standoff) {
      moveDir = toward;
      brain.strafeDir = 0;
    } else if (this.tick >= brain.strafeUntilTick) {
      brain.strafeDir = (this.rng() < 0.5 ? -1 : 1) as -1 | 1;
      brain.strafeUntilTick = this.tick + Math.round((ACTION.cpuStrafeBaseSeconds + this.rng() * ACTION.cpuStrafeSpanSeconds) * 60);
      moveDir = brain.strafeDir;
    } else {
      moveDir = brain.strafeDir;
    }
    const blocked = moveDir !== 0 && worm.onGround && this.terrain.isSolid(worm.x + moveDir * 30, worm.y - 12);

    const decisionTicks = Math.round(ACTION.cpuDecisionSeconds * 60);
    if (worm.rope) {
      if (brain.ropeAttachTick < 0) brain.ropeAttachTick = this.tick;
      // Exit rule: recovery rope must not reel forever. Release once the
      // failed-jump window expired and it can stand, on a short rope, or on timeout.
      const failedExpired = brain.failedJumpTick < 0 || this.tick - brain.failedJumpTick > decisionTicks * ACTION.cpuRopeFailedWindowDecisions;
      const timedOut = this.tick - brain.ropeAttachTick > decisionTicks * ACTION.cpuRopeTimeoutDecisions;
      if ((failedExpired && (worm.onGround || worm.rope.length < ACTION.cpuRopeShortLength)) || timedOut) {
        brain.failedJumpTick = -1;
        brain.ropeAttachTick = -1;
        return { moveDir, aimAngle: worm.aimAngle, jump: false, fire: false, weapon, rope: false, reel: 0 };
      }
      return { moveDir, aimAngle: worm.aimAngle, jump: false, fire: false, weapon, rope: true, reel: -1 };
    }
    brain.ropeAttachTick = -1;
    const recentFailedJump = brain.failedJumpTick >= 0 && this.tick - brain.failedJumpTick <= decisionTicks * ACTION.cpuRopeFailedWindowDecisions;
    if (((blocked || stuck) && !worm.onGround) || (recentFailedJump && !worm.onGround && moveDir !== 0)) {
      brain.ropeAttachTick = this.tick;
      const ropeAngle = Math.atan2(-1, moveDir === 0 ? toward : moveDir);
      return { moveDir, aimAngle: ropeAngle, jump: false, fire: false, weapon, rope: true, reel: -1 };
    }

    // Lead: predict where the target will be when the shot arrives. Airborne
    // targets carry vx; grounded targets walk with their held moveDir.
    const targetInput = this.actionInputs.get(target.id);
    const targetVx = target.onGround
      ? (targetInput?.moveDir ?? 0) * WORM.walkSpeed
      : target.vx;
    const flightTime = weapon === 'shotgun' ? dist / WEAPONS.shotgun.speedMax : dist / WEAPONS.bazooka.speedMax;
    const leadX = target.x + targetVx * flightTime;
    const direct = Math.atan2(target.y - 14 - (worm.y - 14), leadX - worm.x);
    // Jitter before the search: the bot aims imperfectly, then the shared
    // simulation picks the best nearby arc for that imperfect intent.
    const jittered = direct + (this.rng() * 2 - 1) * ACTION.cpuAimJitter;
    let aimAngle = jittered;
    if (weapon === 'bazooka' || weapon === 'grenade') {
      let aimBest = Infinity;
      for (let off = ACTION.cpuAimSearchFrom; off <= ACTION.cpuAimSearchTo; off += ACTION.cpuAimSearchStep) {
        const angle = jittered + off;
        const end = simulateShot(this.terrain, worm.x + Math.cos(angle) * 18, worm.y - 14 + Math.sin(angle) * 18, angle, 1, weapon, this.wind, weapon === 'grenade' ? WEAPONS.grenade.fuse : 1.5);
        const d = Math.hypot(end.x - leadX, end.y - (target.y - 14));
        if (d < aimBest) { aimBest = d; aimAngle = angle; }
      }
    }
    // Sight rule gates every weapon (including the arcing grenade): the bot
    // only knows targets its worm can see (spec E1). Only a fireable decision
    // schedules the reaction pulse; the cadence gate revalidates sight then.
    // canFire was computed with the weapon pick above (same sight sample).
    brain.fireAtTick = canFire
      ? this.tick + Math.round(ACTION.cpuReactionSeconds * 60)
      : Number.MAX_SAFE_INTEGER;
    if (blocked || stuck) brain.failedJumpTick = this.tick;
    return {
      moveDir,
      aimAngle,
      jump: blocked || stuck,
      fire: false,
      weapon,
      rope: false,
      reel: 0,
    };
  }

  private updateAction(dt: number): void {
    // Respawn timers run first so a worm that lands this tick acts this tick.
    this.stepRespawns(dt);
    // The controlled worm is the local player's first living worm; keep the
    // observer identity (sight/camera) on it when the previous one dies.
    const controlled = this.teams.find((t) => !t.isAi)?.worms.find((w) => w.alive);
    if (controlled && this.activeWormId !== controlled.id) {
      this.activeTeam = controlled.teamId;
      this.activeWormId = controlled.id;
    }
    for (const t of this.teams) this.hasActed.add(t.id);
    // CPU worms without externally scripted input get the minimal controller.
    for (const t of this.teams) {
      if (!t.isAi) continue;
      for (const w of t.worms) {
        if (w.alive && !this.actionExternalInputs.has(w.id)) this.actionInputs.set(w.id, this.actionCpuInput(w));
      }
    }
    // Mobs are independent NPCs here (#509): orders on their own clock, no
    // turn ownership, never a camera target.
    this.actionMobTimer -= dt;
    if (this.actionMobTimer <= 0) {
      this.actionMobTimer = MOB.orderSeconds;
      this.hostilePhase();
      if (this.phase === 'gameover') return;
    }
    for (const t of this.teams) {
      for (const worm of t.worms) {
        if (!worm.alive) continue;
        const input = this.actionInputs.get(worm.id) ?? { moveDir: 0 as const, aimAngle: null, jump: false, fire: false };
        if (input.weapon && (input.weapon === 'bazooka' || input.weapon === 'grenade' || input.weapon === 'shotgun')) {
          const ammo = this.actionAmmoOf(worm)[input.weapon] ?? 0;
          if (WEAPONS[input.weapon].ammo === null || ammo > 0) worm.actionWeapon = input.weapon;
        }
        if (input.aimAngle !== null) {
          worm.aimAngle = input.aimAngle;
          worm.facing = Math.cos(input.aimAngle) >= 0 ? 1 : -1;
        }
        if (worm.cooldowns) {
          for (const k of Object.keys(worm.cooldowns) as WeaponId[]) {
            worm.cooldowns[k] = Math.max(0, (worm.cooldowns[k] ?? 0) - dt);
          }
        }
        if (worm.litFuse != null) {
          worm.litFuse -= dt;
          if (worm.litFuse <= 0) {
            worm.litFuse = null;
            const owned = this.actionAmmoOf(worm);
            if ((owned.grenade ?? 0) > 0) owned.grenade = (owned.grenade ?? 0) - 1;
            this.explode(worm.x, worm.y - 8, 'grenade', worm.teamId);
            if (this.phase === 'gameover') return;
            if (!worm.alive) continue;
          }
        }
        const weaponId = worm.actionWeapon ?? 'bazooka';
        if (worm.litFuse != null) {
          // Release resolves regardless of the selected weapon, and the fuse
          // stays lit until the throw succeeds (e.g. after a launch).
          if (!input.fire && this.fireAction(worm, 'grenade', worm.litFuse)) worm.litFuse = null;
        } else if (weaponId === 'grenade') {
          if (input.fire && !worm.actionFireHeld && (this.actionAmmoOf(worm).grenade ?? 0) > 0) {
            worm.litFuse = WEAPONS.grenade.fuse ?? 3;
          }
        } else if (input.fire && (worm.cooldowns?.[weaponId] ?? 0) <= 0) {
          this.fireAction(worm, weaponId, null);
        }
        worm.actionFireHeld = input.fire;
        // Rope (#517): rising edge attaches once; holding keeps the swing,
        // letting go releases. Jump below releases instead of firing.
        const ropeHeld = input.rope === true;
        if (ropeHeld && !worm.actionRopeHeld && !worm.rope) {
          this.toggleRope(worm);
        } else if (!ropeHeld && worm.rope) {
          this.releaseRope(worm);
        }
        worm.actionRopeHeld = ropeHeld;
        if (input.jump && worm.rope) {
          this.releaseRope(worm);
        }
        if (input.jump && worm.onGround && !worm.rope) {
          const dir = input.moveDir !== 0 ? input.moveDir : worm.facing;
          worm.vx = dir * WORM.jumpPush;
          worm.vy = -WORM.jumpVelocity;
          worm.onGround = false;
          worm.fallDistance = 0;
          this.events.push({ type: 'jump', x: worm.x, y: worm.y, wormId: worm.id });
        }
      }
    }
    this.actionExternalInputs.clear();
    for (const t of this.teams) {
      for (const w of t.worms) {
        if ((this.phase as string) === 'gameover') break;
        this.stepWorm(w, dt);
      }
    }
    if (this.phase === 'gameover') return;
    this.stepMobs(dt);
    if ((this.phase as string) === 'gameover') return;
    this.updateLoot(dt);
    if ((this.phase as string) === 'gameover') return;
    this.stepProjectiles(dt);
    if ((this.phase as string) === 'gameover') return;
    this.checkWipeout();
    if ((this.phase as string) === 'gameover') return;
    if (this.elapsed >= ACTION.matchSeconds) {
      let winner: number | null = null;
      let bestKills = -1;
      let bestHp = -1;
      for (const t of this.teams) {
        const kills = this.kills[t.id] ?? 0;
        const hp = t.worms.reduce((sum, w) => sum + (w.alive ? w.hp : 0), 0);
        if (kills > bestKills || (kills === bestKills && hp > bestHp)) {
          bestKills = kills; bestHp = hp; winner = t.id;
        }
      }
      this.finish(winner, 'time');
    }
  }

  update(dt: number): void {
    if (this.phase === 'gameover') return;
    this.tick += 1;
    this.elapsed += dt;
    if (this.actionMode) {
      this.updateAction(dt);
      return;
    }

    if (this.charging) {
      this.power = Math.min(1, this.power + dt / CHARGE_SECONDS);
    }

    if (this.retreatActive) {
      this.retreatTimer = Math.max(0, this.retreatTimer - dt);
      if (this.retreatTimer === 0) this.moveDir = 0;
    }

    if (this.teams[this.activeTeam].isAi) this.updateAi(dt);

    for (const t of this.teams) for (const w of t.worms) this.stepWorm(w, dt);
    // A turn with no worm to act (dead or stale id) must not sit on the clock.
    if (this.phase === 'aim' && (!this.activeWorm || !this.activeWorm.alive)) this.finishTurn();
    if ((this.phase as string) !== 'gameover') this.stepMobs(dt);
    this.updateLoot(dt);

    // Only aim once the CPU stops: the animation is the tell that it is about to fire.
    if (this.aiAiming && this.aiPlan) this.steerAiAim(this.aiPlan.angle, this.aiPlan.power, dt);

    if (this.phase === 'projectile') {
      this.stepProjectiles(dt);
      // stepProjectiles can finish the match; do not overwrite gameover with settle.
      if (this.projectiles.length === 0 && this.phase === 'projectile') {
        this.phase = 'settle';
        this.settleTimer = 0.85;
      }
    } else if (this.phase === 'settle') {
      this.settleTimer -= dt;
      if (this.settleTimer <= 0 && this.retreatTimer <= 0) this.finishTurn();
    } else if (this.phase === 'aim') {
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      if (this.timeLeft <= 0) this.finishTurn();
    }
  }

  snapshot(): GameSnapshot {
    const active = this.activeWorm;
    const teams = this.teams.map((team) => {
      // Round each worm once and total the rounded values, so the team HP the
      // HUD shows always equals the sum of the worm HP it shows next to it.
      const worms = team.worms.map((w) => ({
        id: w.id,
        name: w.name,
        hp: Math.round(w.hp),
        maxHp: w.maxHp,
        alive: w.alive,
        active: w.id === this.activeWormId,
        x: w.x,
        y: w.y,
        // Omitted entirely in duel mode: undefined values break DynamoDB
        // marshalling of snapshots (infra test 143).
        ...(this.actionMode ? {
          actionWeapon: w.actionWeapon ?? 'bazooka',
          cooldown: Math.max(0, w.cooldowns?.[w.actionWeapon ?? 'bazooka'] ?? 0),
          actionAmmo: { ...this.actionAmmoOf(w) },
          lives: w.lives,
          vest: Math.round(w.vest * 10) / 10,
          cooldowns: { ...(w.cooldowns ?? {}) },
        } : {}),
      }));
      const hp = worms.reduce((sum, w, i) => sum + (team.worms[i].alive ? w.hp : 0), 0);
      return {
        id: team.id,
        name: team.name,
        accent: team.accent,
        isAi: team.isAi,
        hp,
        maxHp: team.worms.length * WORM.maxHp,
        ammo: { ...team.ammo },
        worms,
      };
    });
    return {
      phase: this.phase,
      turn: this.turn,
      timeLeft: this.actionMode ? Math.max(0, ACTION.matchSeconds - this.elapsed) : this.timeLeft,
      turnSeconds: this.actionMode ? ACTION.matchSeconds : this.config.turnSeconds,
      wind: this.wind,
      windLabel: '',
      activeTeam: this.activeTeam,
      activeWormId: this.activeWormId,
      activeWormName: active?.name ?? '',
      aimAngle: active?.aimAngle ?? 0,
      power: this.power,
      charging: this.charging,
      weapon: this.weapon,
      teams,
      kills: [...this.kills],      winnerTeam: this.winnerTeam,
      endReason: this.endReason,
      aiThinking: this.aiThinking,
      retreatLeft: this.retreatActive ? this.retreatTimer : 0,
      activeOnGround: active?.onGround ?? true,
      ropeAttached: Boolean(active?.rope),
      actionMode: this.actionMode,
      loot: this.loot.filter(l=>l.x>=0).map(l=>({x:l.x,y:l.y,kind:l.kind,armed:l.armed,fuse:l.fuse})),
      mobs: this.mobs.filter(m=>m.alive).map(m=>({x:m.x,y:m.y,hp:m.hp})),
      waterLevel: this.terrain.waterY,
      revengeByTeam: { ...this.revengeFocusByTeam },
      fuseLeft: this.projectiles.reduce<number | null>((soonest, p) => {
        if (p.fuse === null) return soonest;
        const left = Math.max(0, p.fuse - p.age);
        return soonest === null ? left : Math.min(soonest, left);
      }, null),
    };
  }

  scoreFor(teamId: number, winner: number | null = this.winnerTeam): number {
    const team = this.teams[teamId];
    const survivors = team.worms.reduce((sum, w) => sum + (w.alive ? w.hp : 0), 0);
    const bonus = winner === teamId ? 150 : 0;
    const timeBonus = winner === teamId ? Math.max(0, Math.round(420 - this.elapsed)) : 0;
    return Math.round(this.kills[teamId] * 100 + survivors + bonus + timeBonus);
  }
}
