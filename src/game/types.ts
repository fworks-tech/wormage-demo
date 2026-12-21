import type { TeamColorToken } from './palette';

export type WeaponId = 'bazooka' | 'grenade' | 'shotgun' | 'dynamite' | 'medkit' | 'shield';
export type MapId = 'island' | 'mesa' | 'canyon' | 'desert' | 'arctic' | 'highlands';
export type ModeId = 'deathmatch' | 'assassinate' | 'sudden-death' | 'fort';
export type LoadoutId = 'default' | 'heavy' | 'scout';
export type Difficulty = 'rookie' | 'veteran' | 'elite';
export type WindSetting = 'off' | 'light' | 'strong';
/** CPU temperament. Aim error stays on difficulty; profiles only move behavior weights. */
export type CpuProfile = 'textbook' | 'gremlin' | 'scout' | 'devil';
/** HUD density: full cards, compact player card + thin enemy row, or minimal hidden enemies. */
export type HudDensity = 'full' | 'compact' | 'minimal';
export type EndReason = 'time' | 'wipeout' | 'surrender';

/**
 * A serializable player input. AI decisions come from the engine's seeded RNG.
 * Pointer aim commits through `aimAt`/`setPower` so the log reproduces every
 * shot without local state (issue #280).
 */
export type GameAction =
  | { type: 'move'; dir: -1 | 0 | 1 }
  | { type: 'aim'; delta: number }
  | { type: 'aimAt'; angle: number }
  | { type: 'setPower'; power: number }
  | { type: 'jump'; dir?: -1 | 0 | 1 }
  | { type: 'rope' }
  | { type: 'reel'; dir: -1 | 0 | 1 }
  | { type: 'weapon'; id: WeaponId }
  | { type: 'startCharge' }
  | { type: 'releaseCharge' }
  | { type: 'fire' }
  | { type: 'endTurn' };

/** One recorded input, stamped with the tick it was applied before. */
export interface ActionLogEntry {
  tick: number;
  action: GameAction;
}

/**
 * One recorded continuous input (#511): the tick it becomes held, the worm
 * it drives, and the full held state. Logged change-only, so a replay
 * re-applies entries at their tick and the held state persists between
 * them. Internal bot inputs are never logged (the bot regenerates from the
 * seed); externally driven AI worms are logged on every call.
 */
export interface ActionInputLogEntry {
  tick: number;
  wormId: string;
  input: ActionInput;
}

export interface GameSettings {
  turnSeconds: number;
  wind: WindSetting;
  difficulty: Difficulty;
  sound: boolean;
  map?: MapId;
  mode?: ModeId;
  loadout?: LoadoutId;
  /** Real-time action mode (#492); off = turn-based duel. */
  actionMode?: boolean;
  wormsPerTeam?: number;
  hotseat?: boolean;
  /** Human-controlled teams (1-2); the rest are CPU. Defaults to 2 in hotseat, 1 otherwise. */
  humanCount?: number;
  /** CPU temperament; aim error stays on difficulty. Defaults to textbook. */
  cpuProfile?: CpuProfile;
  /** Per-team CPU temperaments; missing entries fall back to cpuProfile. Human teams ignore it. */
  cpuProfiles?: Array<CpuProfile | undefined>;
  teamCount?: number;
  teamNames?: string[];
  /** Per-team color tokens; invalid entries fall back to the palette default. */
  teamColors?: string[];
  /** HUD density; presentation-only, applies live. Defaults to minimal (#459). */
  hudDensity?: HudDensity;
}

export interface MatchConfig {
  turnSeconds: number;
  wind: WindSetting;
  difficulty: Difficulty;
  seed: number;
  wormsPerTeam: number;
  map?: MapId;
  mode?: ModeId;
  loadout?: LoadoutId;
  /** Real-time action mode (#492); off = turn-based duel. */
  actionMode?: boolean;
  hotseat?: boolean;
  /** Human-controlled teams (1-2); the rest are CPU. Defaults to 2 in hotseat, 1 otherwise. */
  humanCount?: number;
  /** CPU temperament; aim error stays on difficulty. Defaults to textbook. */
  cpuProfile?: CpuProfile;
  /** Per-team CPU temperaments; missing entries fall back to cpuProfile. Human teams ignore it. */
  cpuProfiles?: Array<CpuProfile | undefined>;
  teamCount?: number;
  teamNames?: string[];
  /** Per-team color tokens; invalid entries fall back to the palette default. */
  teamColors?: string[];
}

/** Stable identifier for a ruleset. Used to compare like-for-like on the board. */
export function configKey(config: Pick<MatchConfig, 'turnSeconds' | 'wind' | 'difficulty' | 'map' | 'mode' | 'loadout' | 'actionMode'>): string {
  // Action matches never share board identity with the duel; the suffix is
  // appended only when true so existing duel keys stay byte-identical.
  return `${config.turnSeconds}s-${config.wind}-${config.difficulty}-${config.map ?? 'island'}-${config.mode ?? 'deathmatch'}-${config.loadout ?? 'default'}${config.actionMode ? '-action' : ''}`;
}

export interface WeaponDef {
  id: WeaponId;
  /** `drop` weapons are placed at the worm's feet and have no aim reticle. */
  kind: 'projectile' | 'drop' | 'hitscan' | 'utility';
  name: string;
  ammo: number | null;
  damage: number;
  radius: number;
  terrainRadius: number;
  speedMin: number;
  speedMax: number;
  gravityScale: number;
  windScale: number;
  fuse: number | null;
  bounces: boolean;
  life: number | null;
  color: number;
  blurb: string;
  heal?: number;
  shield?: number;
  /** Action-mode refire delay in seconds (#509); turn mode ignores it. */
  cooldown?: number;
}

/** A hanging rope. `angle` is measured from straight down; the pivot is the chest. */
export interface RopeState {
  anchorX: number;
  anchorY: number;
  length: number;
  angle: number;
  angularVelocity: number;
}

export interface Worm {
  id: string;
  name: string;
  teamId: number;
  x: number;
  y: number;
  vy: number;
  /** Horizontal flight velocity; walking uses `moveDir` instead. */
  vx: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  facing: 1 | -1;
  aimAngle: number;
  onGround: boolean;
  fallDistance: number;
  rope: RopeState | null;
  /** True while the worm is flying from an impulse (explosion/mine/shotgun). */
  launched: boolean;
  /** Visual rotation in radians (ragdoll spin). */
  rotation: number;
  /** Angular velocity in rad/s. */
  spin: number;
  /** Action mode (#509): selected weapon, per-weapon cooldowns left (s). */
  actionWeapon?: WeaponId;
  cooldowns?: Partial<Record<WeaponId, number>>;
  /** Action mode (#516 review): this worm's finite ammo; duel mode uses the team pool. */
  actionAmmo?: Partial<Record<WeaponId, number>>;
  /** Lit grenade fuse held in hand (s left); null when not cooking. */
  litFuse?: number | null;
  actionFireHeld?: boolean;
  /** Rope key held last action tick, for rising-edge attach (#517). */
  actionRopeHeld?: boolean;
  /** Action lives left, counting the current life (#512); duel worms carry one. */
  lives: number;
  /** Seconds until a scheduled parachute respawn; null when none is pending. */
  respawnLeft: number | null;
  /** True while descending by parachute after a respawn. */
  parachuting: boolean;
  /** Vest durability left (action only); each plate adds ACTION.plateDurability. */
  vest: number;
}

/** Per-tick input for one worm in action mode (#509); sampled every fixed step. */
export interface ActionInput {
  moveDir: -1 | 0 | 1;
  aimAngle: number | null;
  jump: boolean;
  fire: boolean;
  weapon?: WeaponId;
  /** Rope held (#517): engine toggles attach on the rising edge, release when held low. */
  rope?: boolean;
  /** Reel while roped (#517): -1 in, 1 out, 0 keep. */
  reel?: -1 | 0 | 1;
}

export interface Team {
  id: number;
  name: string;
  color: TeamColorToken;
  accent: string;
  isAi: boolean;
  worms: Worm[];
  ammo: Record<WeaponId, number>;
}

export interface Projectile {
  id: number;
  weapon: WeaponId;
  teamId: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  fuse: number | null;
  trailTimer: number;
  /** Firing worm; launch immunity excludes the shooter, not the active worm (#516 review). */
  shooterId?: string;
  /** Shotgun only: closest enemy approach this pellet has made (near-miss mockery). */
  nearWormId?: string | null;
  nearDistance?: number;
}

export type Phase = 'aim' | 'projectile' | 'settle' | 'gameover';

export type GameEvent =
  | { type: 'fire'; x: number; y: number; angle: number; weapon: WeaponId; teamId: number; wormId: string }
  | { type: 'explosion'; x: number; y: number; radius: number }
  | { type: 'mineExplosion'; x: number; y: number; radius: number }
  | { type: 'hurt'; x: number; y: number; amount: number; wormId: string; source: 'mob' | 'weapon' | 'fall' | 'sudden'; sourceTeam: number | null; hp: number }
  | { type: 'death'; x: number; y: number; color: TeamColorToken; wormId: string; sourceTeam: number | null; cause: 'weapon' | 'mob' | 'fall' | 'drown' | 'sudden' }
  | { type: 'mobDeath'; x: number; y: number; sourceTeam: number | null }
  | { type: 'nearMiss'; x: number; y: number; wormId: string; sourceTeam: number; distance: number }
  | { type: 'loot'; x: number; y: number; wormId: string }
  | { type: 'splash'; x: number; y: number }
  | { type: 'bounce'; x: number; y: number }
  | { type: 'jump'; x: number; y: number; wormId: string }
  | { type: 'rope'; x: number; y: number; wormId: string }
  | { type: 'mobFear'; x: number; y: number; alertTeam: number }
  | { type: 'turn'; teamId: number; wormId: string }
  | { type: 'gameover'; winnerTeamId: number | null }
  | { type: 'shotgun'; x: number; y: number; angle: number }
  | { type: 'impact'; x: number; y: number };

export interface WormSnapshot {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  alive: boolean;
  active: boolean;
  x: number;
  y: number;
  /** Action mode: selected weapon and its cooldown left (s). */
  actionWeapon?: WeaponId;
  cooldown?: number;
  /** Action mode: this worm's finite ammo. */
  actionAmmo?: Partial<Record<WeaponId, number>>;
  /** Action mode: lives left, counting the current life (#512). */
  lives?: number;
  /** Action mode: vest durability left (#512). */
  vest?: number;
  /** Action mode: per-weapon cooldowns left (s) for the HUD bars (#510). */
  cooldowns?: Partial<Record<WeaponId, number>>;
}

export interface TeamSnapshot {
  id: number;
  name: string;
  accent: string;
  isAi: boolean;
  hp: number;
  maxHp: number;
  worms: WormSnapshot[];
  ammo: Record<WeaponId, number>;
}

export type DebugLogLevel = 'info' | 'warn' | 'error';

export interface DebugLogEntry {
  seq: number;
  sessionId: string;
  matchId: string;
  t: number;
  tick: number;
  turn: number;
  actorType: 'cpu' | 'mob' | 'system';
  actorId?: string;
  category: string;
  level: DebugLogLevel;
  message: string;
  data?: Record<string, unknown>;
}

export interface GameSnapshot {
  phase: Phase;
  turn: number;
  timeLeft: number;
  turnSeconds: number;
  wind: number;
  windLabel: string;
  activeTeam: number;
  activeWormId: string | null;
  activeWormName: string;
  aimAngle: number;
  power: number;
  charging: boolean;
  weapon: WeaponId;
  teams: TeamSnapshot[];
  /** Worm kills per team; mob kills never count. Source: engine.kills. */
  kills: number[];  winnerTeam: number | null;
  /** Why the match ended; null while it is still running. */
  endReason: EndReason | null;
  aiThinking: boolean;
  /** Seconds left in the post-fire movement window. */
  retreatLeft: number;
  /** Whether the active worm is standing on terrain (jumping is only legal from the ground). */
  activeOnGround: boolean;
  /** Whether the active worm is hanging from a rope. */
  ropeAttached: boolean;
  /** Shortest lit fuse among projectiles in flight, or null. */
  fuseLeft: number | null;
  loot: { x: number; y: number; kind: 'ammo' | 'mine' | 'secret' | 'plate'; armed: boolean; fuse: number }[];
  mobs: { x: number; y: number; hp: number }[];
  /** Water level used for drowning checks. */
  waterLevel: number;
  /** True when this match runs the real-time action mode (#509). */
  actionMode: boolean;
  /** Active revenge focus per team, when any. */
  revengeByTeam: Record<number, { x: number; y: number } | null>;
}
