import { configKey } from './types';
import type { CpuProfile, Difficulty, GameSettings, HudDensity, LoadoutId, MapId, WeaponId, WindSetting } from './types';
import { WEAPONS as CONTENT_WEAPONS, WEAPON_ORDER as CONTENT_WEAPON_ORDER } from '../content/weapons';
import { TEAM_COLOR_TOKENS } from './palette';

export const BASE_W = 1280;
export const BASE_H = 720;
const scaleParam = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('mapSize') : null;
export const WORLD_SCALE = scaleParam === '1' ? 1 : 3;
/**
 * Vertical scale stays at 2x (#416): gameplay lives above the water line, so
 * the third row of screens was empty water. Every sea level fits with margin.
 */
export const WORLD_SCALE_Y = scaleParam === '1' ? 1 : 2;
export const WORLD_W = BASE_W * WORLD_SCALE;
export const WORLD_H = BASE_H * WORLD_SCALE_Y;
export const WATER_Y = 668;

/**
 * Sea level per map. Island keeps the classic 668 so existing seeds, fixtures
 * and replays stay stable; other maps drain deeper for more vertical play.
 * shortcut: values are judgment calls, retune after playtesting cavern maps.
 */
export const WATER_BY_MAP: Record<MapId, number> = {
  island: 668,
  mesa: 780,
  desert: 880,
  arctic: 720,
  canyon: 1150,
  highlands: 820,
};

/** Sea level for a map, defaulting to the classic island line. */
export function waterYFor(map?: MapId): number {
  // hasOwnProperty, not lookup-then-fallback: inherited keys like
  // 'constructor' resolve to functions, which ?? would let through as NaN.
  if (typeof map === 'string' && Object.prototype.hasOwnProperty.call(WATER_BY_MAP, map)) {
    return WATER_BY_MAP[map as MapId];
  }
  return WATER_BY_MAP.island;
}

/**
 * Clamp a sea level into the world so the small debug arena (?mapSize=1,
 * WORLD_H 720) keeps visible water instead of drowning the map off-screen.
 */
export function clampWaterY(level: number, worldH = WORLD_H): number {
  return Math.min(level, worldH - 48);
}

/** Minimum solid ground kept between the surface and any cavern roof, in px. */
export const CRUST_MIN = 48;

/** Seed-generated floating shelves (#502): count range and layer heights. */
export const SHELF_GEN = {
  minCount: 6,
  maxCount: 8,
  lowerY: [298, 346] as const,
  upperY: [172, 206] as const,
  minTopY: 124,
  surfaceGap: 75,
  xMargin: 180,
} as const;

/** Minimum horizontal gap between teams spawned in the caverns, in px. */
export const CAVE_TEAM_GAP = 240;

/** Minimum distance from a cavern mob to an underground worm, in px. */
export const CAVE_MOB_GAP = 200;

/**
 * Minimum free radius guaranteed inside a tunnel: the 18 px mob body plus
 * margin, which also leaves room for a projectile arc.
 */
export const CAVE_CLEARANCE = 20;

export interface CaveLayout {
  /** Distances above the sea level, carved in order. Island has no caverns. */
  levels: readonly number[];
  /** Tunnel radius range. Keep the minimum above CAVE_CLEARANCE plus overlap. */
  radius: readonly [number, number];
  /** Low-frequency vertical sway of the whole cave band, in px. */
  depthSway: number;
}

/**
 * Cavern layout per map. Arctic and mesa are one wide cavern each: their
 * shallow seas leave no room for two full-height tunnels under the crust.
 * Island keeps classic generation with no caverns.
 * shortcut: values are judgment calls, retune after playtesting cavern maps.
 */
export const CAVE_BY_MAP: Record<MapId, CaveLayout> = {
  island: { levels: [], radius: [24, 30], depthSway: 0 },
  mesa: { levels: [140], radius: [26, 34], depthSway: 20 },
  desert: { levels: [130, 235], radius: [24, 32], depthSway: 26 },
  canyon: { levels: [130, 235], radius: [24, 32], depthSway: 24 },
  arctic: { levels: [140], radius: [26, 34], depthSway: 16 },
  // Tall, steep peaks above two winding narrow levels.
  highlands: { levels: [160, 280], radius: [22, 28], depthSway: 32 },
};

/** Cavern layout for a map, defaulting to island (no caverns) for unknown themes. */
export function caveFor(map?: string): CaveLayout {
  // hasOwnProperty, not lookup-then-fallback: inherited keys resolve to functions.
  if (typeof map === 'string' && Object.prototype.hasOwnProperty.call(CAVE_BY_MAP, map)) {
    return CAVE_BY_MAP[map as MapId];
  }
  return CAVE_BY_MAP.island;
}

export const GRAVITY = 780;
export const PROJECTILE_GRAVITY = 520;
export const WIND_FACTOR = 0.9;
export const BOUNCE = { x: 0.45, y: 0.42 } as const;
export const WIND_ACCEL: Record<WindSetting, number> = {
  off: 0,
  light: 46,
  strong: 105,
};

/** Speech bubble timing, capacity and layout. Durations are seconds; the queue advances on render frames unless paused. */
export const SPEECH = {
  enterSeconds: 0.14,
  exitSeconds: 0.2,
  holdSeconds: 1.8,
  charSeconds: 0.025,
  maxTypeSeconds: 0.6,
  maxActive: 3,
  hurtCooldownSeconds: 1.2,
  lowHpFraction: 0.25,
  nearMissBandPx: 36,
  shotgunNearMissBandPx: 32,
  ambientChance: 0.35,
  jumpChance: 0.15,
  turnChatChance: 0.2,
  longRangeKillPx: 1200,
  strategyChance: 0.5,
  strategyCooldownSeconds: 20,
  chainChance: 0.5,
  blipEveryChars: 3,
  fontPx: 15,
  wrapPx: 168,
  tailPx: 10,
  paddingX: 8,
  paddingY: 6,
  offsetY: 40,
  edgeMarginPx: 8,
} as const;

/** AI movement heuristics. */
export const AI = {
  /** How long a blocked AI walk may keep jumping before it shoots from where it stands. */
  jumpWindowSeconds: 2,
  /** How long the AI may try to climb a ledge with the rope before it gives up. */
  ropeWindowSeconds: 4,
  /**
   * Per-turn budget of planner adoptions that die without firing (#451).
   * Movement resets the per-position salvage shot bound, so without this cap
   * a trapped worm cycles walk → aim → salvage → replan until the clock ends.
   */
  maxPlanAttemptsPerTurn: 3,
  /** Maximum CPU reticle rotation speed, in radians per second. */
  aimRadiansPerSecond: 8.5,
  /** Whether to veto candidate shots that would hurt allies/self beyond tolerance. */
  friendlyFireVeto: true,
  /** Veto candidate shots that deal more than this much damage to allies/self. */
  friendlyFireTolerance: 8,
  /** Extra score for landing a hit on the lowest-HP enemy (focus fire). */
  focusFireBonus: 0,
  /** Extra score for hitting an enemy that can reach our worms. */
  threatBonus: 22,
  /** Distance (px) within which an enemy counts as a threat to our worms. */
  threatRadius: 320,
  /** Flat aggression bonus while revenge is active. */
  revengeBonus: 0,
  /** Turns before revenge state clears. */
  revengeDecayTurns: 2,
  /**
   * Pickups only divert the CPU when its best attack scores below this.
   * A direct shotgun pellet deals 24, so crates never outrank a real hit.
   */
  pickupDamageThreshold: 15,
  /** Pickup bonus radius: crates further than this from a firing spot score nothing. */
  pickupRadius: 150,
  /** Crate values; secrets outrank ammo the way dynamite outranks grenades. */
  pickupAmmoValue: 4,
  pickupSecretValue: 6,
  /** Shaft-mouth value: novel ground outranks a spare grenade, not a real hit. */
  exploreMouthValue: 5,
  /** Mouth bonus radius; wider than crates since entries are worth the walk. */
  exploreRadius: 200,
  /**
   * Score discount for a firing spot that needs a rope ascent to reach.
   * Small next to weapon damage (24-78) so rope still wins when it unlocks a
   * clearly better shot; big next to the walk penalty so flat ground wins ties.
   * shortcut: flat constant, retune once rope success rate is measured.
   */
  ropeAscentCost: 6,
  /**
   * Planning cost ceiling: max projectile simulations per planAiTurn.
   * Analytic worst case today is ~5034 (17 positions x 296 sims + validation),
   * so this headroom is for future rope/pickup/explore actions, not today.
   * Guards #212: new action kinds must keep planning under this number.
   */
  planSimBudget: 12000,
} as const;

/** Behavior weights a CPU profile moves. Damage itself stays absolute. */
export interface CpuProfileWeights {
  threatBonus: number;
  revengeBonus: number;
  ropeAscentCost: number;
  pickupScale: number;
  exploreScale: number;
  /** Firing/retreat pose hidden from enemies (line blocked by rock). */
  coverScale: number;
  /** Pose no live mob can walk to, when mobs are near. */
  refugeScale: number;
}

export const CPU_PROFILES: Record<CpuProfile, { label: string; blurb: string; weights: CpuProfileWeights }> = {
  // shortcut: cover/refuge scales are judgment calls; retune after playtest.
  textbook: {
    label: 'Textbook',
    blurb: 'Balanced fundamentals, no grudges.',
    weights: { threatBonus: AI.threatBonus, revengeBonus: AI.revengeBonus, ropeAscentCost: AI.ropeAscentCost, pickupScale: 1, exploreScale: 1, coverScale: 8, refugeScale: 12 },
  },
  gremlin: {
    label: 'Gremlin',
    blurb: 'Hoards crates and holds grudges.',
    weights: { threatBonus: AI.threatBonus, revengeBonus: 30, ropeAscentCost: AI.ropeAscentCost, pickupScale: 2, exploreScale: 0.5, coverScale: 6, refugeScale: 10 },
  },
  scout: {
    label: 'Scout',
    blurb: 'Roams far, ropes light, fights late.',
    weights: { threatBonus: 0, revengeBonus: 0, ropeAscentCost: 2, pickupScale: 0.5, exploreScale: 2, coverScale: 10, refugeScale: 16 },
  },
  devil: {
    label: 'Devil',
    blurb: 'Aggressive, curious and rope-happy. No mercy.',
    weights: { threatBonus: 34, revengeBonus: 20, ropeAscentCost: 2, pickupScale: 1, exploreScale: 1.5, coverScale: 3, refugeScale: 5 },
  },
} as const;

/** Weights for a profile, defaulting to textbook for legacy configs. */
export function profileWeights(profile?: CpuProfile): CpuProfileWeights {
  return CPU_PROFILES[profile ?? 'textbook'].weights;
}

/** Effective temperament for a team: per-team entry, then the match default. */
export function resolveTeamProfile(
  config: { cpuProfile?: CpuProfile; cpuProfiles?: ReadonlyArray<CpuProfile | undefined> },
  teamIndex: number,
): CpuProfile {
  return config.cpuProfiles?.[teamIndex] ?? config.cpuProfile ?? 'textbook';
}

export const WORM = {
  radius: 11,
  walkSpeed: 74,
  jumpVelocity: 300,
  /** Horizontal carry of a front/back jump, in px/s. */
  jumpPush: 180,
  maxHp: 100,
  fallSafePx: 150,
  fallDamagePerPx: 0.16,
  /** Ragdoll tuning: impulse = (damage/100) * knockbackScale * impulseScale. */
  knockbackScale: 260,
  knockbackMax: 320,
  restitution: 0.35,
  wallRestitution: 0.4,
  spinScale: 6,
  landingStopSpeed: 60,
} as const;

/** Real-time action mode tuning (#509, spec docs/specs/action-mode.md). */
export const ACTION = {
  /** Match length before the timer decides by kills, then HP. */
  matchSeconds: 300,
  /** Camera bias toward the aim cursor, as a fraction of worm->cursor. */
  cameraBias: 0.12,
  /** Max camera bias offset in px. */
  cameraBiasMaxPx: 180,
  /** Lives per worm in action mode: initial life + one respawn (#512). */
  lives: 2,
  /** Seconds between a death with a life left and the parachute drop. */
  respawnDelay: 2.5,
  /** Descent speed cap while parachuting, in px/s. */
  parachuteSpeed: 140,
  /** Drop altitude above the surface ground at the spawn x, in px. */
  parachuteAltitude: 260,
  /** Ballistic vest plates a worm can carry at most (#512). */
  maxVestPlates: 3,
  /** Durability granted by one plate pickup. */
  plateDurability: 50,
  /** Fraction of incoming damage absorbed by the vest before hp. */
  vestAbsorbFraction: 0.5,
  /** Continuous bot brain cadence (#508): seconds between full decisions. */
  cpuDecisionSeconds: 0.45,
  /** Seconds a bot waits after reaching its decision before firing. */
  cpuReactionSeconds: 0.25,
  /** Fixed aim jitter (rad) for the single action bot; difficulty is ignored. */
  cpuAimJitter: 0.035,
  /** Preferred standoff per weapon (px): inside shotgun range prefer pellets. */
  cpuShotgunRange: 170,
  cpuBazookaRange: 550,
  /** Bot standoff distance per weapon (px): hold this far from the target. */
  cpuStandoffShotgun: 150,
  cpuStandoffGrenade: 320,
  cpuStandoffBazooka: 320,
  /** Bot strafe pick: duration base plus a random span, in seconds. */
  cpuStrafeBaseSeconds: 0.7,
  cpuStrafeSpanSeconds: 0.8,
  /** Bot rope recovery: release on a rope shorter than this (px). */
  cpuRopeShortLength: 48,
  /** Bot rope recovery windows, in decision-tick multiples. */
  cpuRopeFailedWindowDecisions: 2,
  cpuRopeTimeoutDecisions: 4,
  /** Bot aim search offsets (rad): from/to bounds inclusive-ish, step. */
  cpuAimSearchFrom: -0.3,
  cpuAimSearchTo: 0.301,
  cpuAimSearchStep: 0.025,
  /** Seconds before a failed respawn spot search retries. */
  respawnRetrySeconds: 0.1,
  /** Below this hp the bot retreats from its target. */
  cpuRetreatHp: 35,
  /** Max distance (px) the bot walks to a beneficial loot crate when it cannot fire. */
  cpuLootSeekRange: 600,
  /** How long (s) the bot may fail to move before it jumps/ropes out. */
  cpuStuckSeconds: 1.2,
} as const;

/** Hostile mob rules. Falling uses the shared GRAVITY constant. */
export const MOB = {
  radius: 18,
  speed: 120,
  /** Mob jump launch speed; trench junctions sit ~60px, past the worm apex (#480). */
  jumpVelocity: 360,
  /** Minimum horizontal speed of a scripted mob jump (#480 review). */
  jumpCarryMin: 120,
  maxHp: 60,
  damage: 5,
  attackRange: 60,
  /** Movement budget issued by each hostile phase, in seconds at MOB.speed. */
  orderSeconds: 2,
  /** Collision is substepped so a fast fall cannot tunnel through thin terrain. */
  collisionStep: 4,
  groundProbe: 6,
  groundTolerance: 1,
  supportRange: 80,
  landingRange: 18,
  /** Max upward snap when a scripted jump seats on its landing floor (#487). */
  seatSnapMax: 80,
  maxGroundStep: 40,
  /** Jumps at a too-tall step before giving up until the next order (#477). */
  jumpAttemptsPerOrder: 2,
  /** Radius in which a mob notices worms, shots and blasts. */
  senseRange: 420,
  /** Alarm cap and the fraction lost per second with nothing new. */
  maxThreat: 1,
  threatDecay: 0.08,
  /** Alarm at point blank, before the distance falloff inside senseRange. */
  proximityThreat: 0.6,
  shotNoiseThreat: 0.4,
  blastNoiseThreat: 0.6,
  /** A mob that takes damage remembers the source at full alarm. */
  retaliateThreat: 1,
  /** Seconds after which the mob forgets where the alarm came from. */
  alertMemory: 8,
  /** HP fraction where fear starts; it reaches 1 at 0 HP. */
  fearHp: 0.5,
  /** `threat * (0.5 + fear)` at or above this makes a mob flee. */
  fleeThreshold: 0.55,
} as const;

export const SHOTGUN = { spread: 0.08 } as const;

/** Peak height of a jump, derived so planning and physics cannot drift. */
export const JUMP_REACH = (WORM.jumpVelocity * WORM.jumpVelocity) / (2 * GRAVITY);

/**
 * Highest face a mob jump can mount (#480), used as the planning allowance
 * for graph edges and jump triggers: the mob jump apex plus a radius*0.6
 * margin. Ordinary airborne collision probes at radius*0.35 below the
 * center (engine.ts), while scripted jumps ignore side samples and seat
 * via the ground-landing check — the margin is planning headroom over the
 * bare apex, not a sampled clearance.
 */
export const MOB_JUMP_REACH = (MOB.jumpVelocity * MOB.jumpVelocity) / (2 * GRAVITY) + MOB.radius * 0.6;

/** Loot physics: items fall, settle on terrain and get thrown by blasts. */
export const LOOT = {
  /** Half-height used to rest the item on the ground. */
  radius: 5,
  gravity: 720,
  restitution: 0.3,
  /** Speed above which a landing bounces instead of stopping. */
  bounceSpeed: 90,
  /** Ground friction per step while resting. */
  friction: 0.7,
  /** Push at the centre of a blast, scaled down with distance. */
  blastSpeed: 260,
} as const;

/** Anchored rope. `angle` is measured from straight down; `range` is also the max length. */
export const ROPE = {
  range: 220,
  minLength: 24,
  reelSpeed: 130,
  /** Angular acceleration from holding left/right, in rad/s². */
  swingAccel: 3.5,
  /** Per-step damping, so a swing eventually settles. */
  damping: 0.999,
  maxAngularSpeed: 4,
} as const;

export const AIM = {
  min: -3.04,
  max: -0.1,
  rate: 1.35,
  radius: 130,
} as const;

/** Active-worm sight: the subsoil stays shadow from outside; inside it, 360° through air, blocked by rock, capped at range. */
export const SIGHT = {
  range: 900,
} as const;

/** Simulation step. Gameplay math advances only in these steps (ADR 0005). */
export const FIXED_DT = 1 / 60;

export const CHARGE_SECONDS = 1.1;

/** Movement window after firing, before the turn passes. */
export const RETREAT_SECONDS = 3;

/** Free-flight span the dotted aim preview samples for weapons with no fuse or life. */
export const PREVIEW_SECONDS = 3;

export const WEAPONS = CONTENT_WEAPONS;
export const WEAPON_ORDER = CONTENT_WEAPON_ORDER as WeaponId[];

export const TEAM_PALETTE = [
  { name: 'Ironclad', color: TEAM_COLOR_TOKENS[0] },
  { name: 'Rustbelt', color: TEAM_COLOR_TOKENS[1] },
  { name: 'Verdant', color: TEAM_COLOR_TOKENS[2] },
  { name: 'Amber', color: TEAM_COLOR_TOKENS[3] },
] as const;

/** Pool used by the dice generator for random default team names. */
export const TEAM_NAME_POOL = [
  'Ironclad', 'Rustbelt', 'Verdant', 'Amber', 'Cinder', 'Frost', 'Vanguard', 'Nomad',
  'Ashen', 'Gilded', 'Storm', 'Hollow', 'Ember', 'Tundra', 'Cobalt', 'Sable',
] as const;

export function randomTeamName(rng: () => number = Math.random): string {
  const idx = Math.min(TEAM_NAME_POOL.length - 1, Math.floor(rng() * TEAM_NAME_POOL.length));
  return TEAM_NAME_POOL[idx];
}


export const DIFFICULTY: Record<
  Difficulty,
  { label: string; angleError: number; powerError: number; blurb: string }
> = {
  rookie: { label: 'Rookie', angleError: 0.075, powerError: 0.09, blurb: 'Loose aim, forgiving.' },
  veteran: { label: 'Veteran', angleError: 0.035, powerError: 0.045, blurb: 'Reads the wind.' },
  elite: { label: 'Elite', angleError: 0.012, powerError: 0.015, blurb: 'Almost no mercy.' },
};

export const TURN_SECONDS = { min: 20, max: 90, step: 5 } as const;

export const DEFAULT_SETTINGS: GameSettings = {
  turnSeconds: 45,
  wind: 'light',
  difficulty: 'veteran',
  sound: true,
  map: 'island',
  mode: 'deathmatch',
  loadout: 'default',
  actionMode: false,
  wormsPerTeam: 3,
  hotseat: false,
};

export const HUD_DENSITIES: readonly HudDensity[] = ['full', 'compact', 'minimal'];

export function sanitizeSettings(input: Partial<GameSettings> | null | undefined): GameSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  const turns = Number(merged.turnSeconds);
  return {
    turnSeconds: Number.isFinite(turns)
      ? Math.min(TURN_SECONDS.max, Math.max(TURN_SECONDS.min, Math.round(turns / TURN_SECONDS.step) * TURN_SECONDS.step))
      : DEFAULT_SETTINGS.turnSeconds,
    wind: merged.wind === 'off' || merged.wind === 'light' || merged.wind === 'strong' ? merged.wind : 'light',
    difficulty:
      merged.difficulty === 'rookie' || merged.difficulty === 'veteran' || merged.difficulty === 'elite'
        ? merged.difficulty
        : 'veteran',
    sound: Boolean(merged.sound),
    map: (['island','mesa','canyon','desert','arctic','highlands'] as const).includes(merged.map as any) ? merged.map : 'island',
    mode: (['deathmatch','assassinate','sudden-death','fort'] as const).includes(merged.mode as any) ? merged.mode : 'deathmatch',
    loadout: (['default','heavy','scout'] as const).includes(merged.loadout as any) ? merged.loadout : 'default',
    actionMode: merged.actionMode === true,
    wormsPerTeam: typeof merged.wormsPerTeam === 'number' ? Math.min(8, Math.max(1, Math.round(merged.wormsPerTeam))) : 3,
    // Keep the two human-count flags aligned: humanCount wins when present so a
    // stale hotseat value cannot put a 2-human match on the solo submit path.
    hotseat:
      typeof merged.humanCount === 'number'
        ? Math.min(2, Math.max(1, Math.round(merged.humanCount))) === 2
        : Boolean(merged.hotseat),
    teamCount:
      typeof merged.teamCount === 'number'
        ? Math.min(4, Math.max(2, Math.round(merged.teamCount)))
        : 2,
    humanCount:
      typeof merged.humanCount === 'number'
        ? Math.min(2, Math.max(1, Math.round(merged.humanCount)))
        : merged.hotseat ? 2 : 1,
    cpuProfile:
      merged.cpuProfile === 'textbook' || merged.cpuProfile === 'gremlin' || merged.cpuProfile === 'scout' || merged.cpuProfile === 'devil'
        ? merged.cpuProfile
        : 'textbook',
    cpuProfiles: Array.isArray(merged.cpuProfiles)
      ? merged.cpuProfiles.slice(0, 4).map((c) => (c === 'textbook' || c === 'gremlin' || c === 'scout' || c === 'devil' ? c : undefined))
      : undefined,
    teamNames: Array.isArray(merged.teamNames)
      ? merged.teamNames
          .slice(0, 4)
          .map((n) => (typeof n === 'string' && n.trim() ? n.trim() : ''))
      : undefined,
    teamColors: Array.isArray(merged.teamColors)
      ? merged.teamColors.slice(0, 4).map((c) => ((TEAM_COLOR_TOKENS as readonly string[]).includes(c) ? c : ''))
      : undefined,
    hudDensity: HUD_DENSITIES.includes(merged.hudDensity as HudDensity) ? merged.hudDensity : 'minimal',
  };
}

export function worldClamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Screen scale of the arena: one fit rule shared by the match renderer and the menu backdrop. */
export function arenaScale(width: number, height: number): number {
  return Math.max(0.25, Math.min(1, Math.min(width / BASE_W, height / BASE_H)));
}

/** Human-controlled teams, clamped to the match size. Legacy configs without humanCount keep their old mapping. */
export function humanCountFor(config: { humanCount?: number; hotseat?: boolean; teamCount?: number }): number {
  const fallback = config.hotseat ? 2 : 1;
  const wanted = typeof config.humanCount === 'number' ? Math.round(config.humanCount) : fallback;
  return Math.min(config.teamCount ?? 2, Math.max(1, Math.min(2, wanted)));
}

/** "1 human + 3 CPU" mix line for the menu. */
export function teamMixLabel(humans: number, teamCount: number): string {
  const cpus = Math.max(0, teamCount - humans);
  const h = `${humans} human${humans === 1 ? '' : 's'}`;
  return cpus === 0 ? h : `${h} + ${cpus} CPU${cpus === 1 ? '' : 's'}`;
}

export type WindTier = 'calm' | 'breeze' | 'gust' | 'gale';

/** Visual and spoken wind strength; the gauge and label read from the same tiers. */
export function windTier(wind: number): WindTier {
  const speed = Math.abs(wind);
  if (speed < 6) return 'calm';
  if (speed < 35) return 'breeze';
  if (speed < 75) return 'gust';
  return 'gale';
}

export function windLabel(wind: number): string {
  const tier = windTier(wind);
  return tier === 'calm' ? tier : `${tier} ${wind > 0 ? '→' : '←'}`;
}

/** Human-readable ruleset label, mirrored in the menu and the archive tables. */
export function configLabel(settings: Pick<GameSettings, 'turnSeconds' | 'wind' | 'difficulty'>): string {
  return `${settings.turnSeconds}s · ${settings.wind} wind · ${DIFFICULTY[settings.difficulty].label}`;
}

export function configKeyFrom(settings: Pick<GameSettings, 'turnSeconds' | 'wind' | 'difficulty' | 'map' | 'mode' | 'loadout' | 'actionMode'>): string {
  return configKey(settings);
}
