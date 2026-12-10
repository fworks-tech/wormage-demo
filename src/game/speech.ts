import { SPEECH, type WindTier } from './config';
import type { GameEvent, WeaponId } from './types';

export type SpeechKind =
  | 'turn' | 'hurt' | 'mob' | 'death' | 'victory'
  | 'hit' | 'lowhp' | 'drown' | 'selfkill' | 'mobdeath' | 'firstblood' | 'hattrick' | 'taunt' | 'gale'
  | 'friendlyfire' | 'fall' | 'falldeath' | 'mock' | 'loot' | 'revenge' | 'chat' | 'shout'
  | 'jump' | 'rope' | 'mobfear' | 'ambient' | 'strategy' | 'protect'
  | 'selfhurt' | 'witness' | 'finalblow' | 'longshot' | 'mobwitness'
  | 'suddendeath' | 'laststand' | 'matchpoint';

export interface PendingReply {
  wormId: string;
  kind: SpeechKind;
  dueAt: number;
  event: GameEvent;
  ctx: SpeechContext;
  color: string;
  anchor?: { x: number; y: number };
  /** Opening utterance that earned this reply; cancelled if it is replaced/evicted before due. */
  openingSeq?: number;
  openingWormId?: string;
  /** Optional chained follow-up leg, attached to this leg's utterance when it is built. */
  next?: {
    wormId: string;
    kind: SpeechKind;
    delay: number;
    color: string;
    anchor?: { x: number; y: number };
  };
}

export interface Utterance {
  wormId: string;
  kind: SpeechKind;
  text: string;
  x: number;
  y: number;
  color: string;
  priority: number;
  elapsed: number;
  shown: number;
  blips: number;
  /** No-repeat bookkeeping, recorded by push() only if this utterance is admitted. */
  lineSlot?: string;
  lineIndex?: number;
  /** Delayed conversation reply, scheduled by push() only if this opening line is admitted. */
  pendingReply?: PendingReply;
  /** Line-pick counter value used at build; stamped into the queue on admission. */
  hitCount?: number;
  /** Monotonic per-queue id; the bubble latches its vertical placement per utterance. */
  seq: number;
}

export interface SpeechView {
  wormId: string;
  kind: SpeechKind;
  text: string;
  shown: string;
  x: number;
  y: number;
  color: string;
  /** Utterance sequence id (see Utterance.seq). */
  seq: number;
  phase: 'enter' | 'type' | 'hold' | 'exit';
  /** 0..1 progress within enter/exit; hold bobs in the view. */
  t: number;
}

export interface SpeechContext {
  seed: number;
  turn: number;
  isHuman: boolean;
  wormTeam: number;
  winnerWormId: string | null;
  /** Credited-attacker resolution for reactions; null when no living worm of the source team exists. */
  attackerWormId?: string | null;
  attackerIsHuman?: boolean;
  /** First living teammate of the victim (other than the victim), for ally reactions. */
  allyWormId?: string | null;
  /** Resolved speaker for events that carry no wormId (mobFear). */
  speakerWormId?: string | null;
  /** True when a revenge window is active for the turn team (strategy chatter). */
  revengeActive?: boolean;
  /** Lowest-HP living ally of the event worm at/under the low-HP fraction. */
  lowAllyWormId?: string | null;
  /** Death removed the victim team's last worm. */
  finalBlow?: boolean;
  /** Drain-time distance from the credited attacker to the death point. */
  attackerDistance?: number;
  /** Turn ctx: sudden-death damage is active this turn. */
  suddenDeathActive?: boolean;
  /** Turn ctx: the turn worm is its team's last living worm. */
  lastWormStanding?: boolean;
  /** Turn ctx: exactly one enemy worm remains in the match. */
  matchPoint?: boolean;
  windTier?: WindTier;
  victimMaxHp?: number;
}

const LINES: Record<Exclude<SpeechKind, 'shout'>, string[]> = {
  turn: ['Worm away!', 'Watch this arc.', 'My turn, baby.', 'Hold my beer.'],
  hurt: ['Rude!', 'Ow.', 'My other half!', 'That stung.'],
  mob: ['Ew, zombie!', 'Get off me!', 'Back, creep!'],
  death: ['Tell my helm…', 'Goodnight, crater.', 'Worms forever…'],
  victory: ['Island secured.', 'Mic dropped.'],
  hit: ['Direct hit!', 'Boom, baby.', 'Gotcha.'],
  lowhp: ['Not dying today.', 'Patch me up, quick!'],
  drown: ['Glug.', 'Ahh, the sea!'],
  selfkill: ['Oops, my bad.', 'Own goal…'],
  mobdeath: ['Not today, zombie.', 'Brains? Back off.'],
  firstblood: ['First blood!'],
  hattrick: ['Hat-trick!', 'Three down!'],
  taunt: ['Easy.', 'Too easy.'],
  gale: ['Hold onto your helmet!', 'This wind bites!'],
  friendlyfire: ['Watch it, teammate!', 'Friendly fire?!', "Hey, that's me!"],
  fall: ['Oof, that landing.', 'Totally planned.'],
  falldeath: ['Down we go…', 'Gravity wins…'],
  mock: ['Nice aim… not.', 'Close, worm!', 'Too slow!'],
  loot: ['Ammo, nice.', 'Score!', 'Mine now.'],
  revenge: ['You hurt ours?!', 'Payback time.', 'Nobody touches them.'],
  chat: ["I've got this.", 'Thanks, buddy.'],
  jump: ['Boing!', 'Parkour!', 'Wheee!'],
  rope: ['Geronimo!', 'Swinging in!', 'Tarzan time.'],
  mobfear: ['Running scared!', 'Boo, zombie!', 'It fears us!'],
  ambient: ['Their aim stinks.', 'I call the crater.', 'Watch and learn.'],
  strategy: ['Pay them back!', 'Focus fire, now!', 'Focus their lead worm!', 'Hit them hard.'],
  protect: ['Cover me, please!', "I'm hanging on!", 'Guard the wounded!', 'Stay close, team!'],
  selfhurt: ['Nice one, me.', 'Real smooth, me.', 'Watch the step!', 'Oops, all me.'],
  witness: ['Nooo!', 'Not you!', 'Stay with us!', 'Get up!'],
  finalblow: ['Last one down.', 'Down goes their last!', 'And that is that.'],
  longshot: ['From downtown!', 'What a shot!', 'Half a map away!'],
  mobwitness: ['Ew, get off them!', 'Back off, zombie!', 'Hands off our worm!'],
  suddendeath: ['No hiding now.', 'The ground turns hostile!', 'Sudden death, folks!'],
  laststand: ['It is all me.', 'Last worm standing.', 'Alone, but angry.'],
  matchpoint: ['One left. Finish it!', 'One worm stands.', 'Their last worm!'],
};

/** Per-weapon shouts; the wormId hits counter rotates the variations on every use. */
export const SHOUT_LINES: Record<WeaponId, string[]> = {
  bazooka: ['Rocket away, incoming!', 'Heads up, duck!', 'Sending that one out!', 'Away it goes!'],
  grenade: ['Fire in the hole!', 'Grenade out, run!', 'Catch, three seconds!', 'Think fast, incoming!'],
  shotgun: ['Say hello to this!', 'Double barrel, bye!', 'Eat lead, point blank!'],
  dynamite: ['Fuse lit, run away!', 'Clear out, blast incoming!', 'Dynamite down, scatter!'],
  medkit: ['Patching myself up!', 'Good as new!', 'Medic patching up!'],
  shield: ['Shield up, stay back!', 'Armor on, good luck!', 'Not today, thanks!'],
};

const PRIORITY: Record<SpeechKind, number> = {
  victory: 4, death: 3, drown: 3, selfkill: 3, firstblood: 3, hattrick: 3, falldeath: 3,
  mob: 2, hurt: 2, hit: 2, lowhp: 2, mobdeath: 2, taunt: 2, friendlyfire: 2, fall: 2, shout: 2, mobfear: 2,
  selfhurt: 2, witness: 2, finalblow: 2, longshot: 2,
  turn: 1, gale: 1, mock: 1, loot: 1, revenge: 1, chat: 1, jump: 1, rope: 1, ambient: 1, strategy: 1, protect: 1,
  mobwitness: 1, suddendeath: 1, laststand: 1, matchpoint: 1,
};

/** Kinds gated by the shared per-worm damage cooldown (checked at build). */
const COOLDOWN_CHECK_KINDS: ReadonlySet<SpeechKind> = new Set([
  'hurt', 'mob', 'hit', 'lowhp', 'friendlyfire', 'fall', 'mock', 'loot', 'revenge', 'jump', 'rope', 'mobfear',
  'selfhurt', 'witness', 'mobwitness',
]);

/** Kinds that stamp the shared cooldown on admission; movement/ambient kinds never do. */
const COOLDOWN_STAMP_KINDS: ReadonlySet<SpeechKind> = new Set([
  'hurt', 'mob', 'hit', 'lowhp', 'friendlyfire', 'fall', 'mock', 'selfhurt', 'witness',
]);

/** FNV-1a over the pick key; deterministic with no RNG dependency. */
function pickIndex(key: string, count: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return Math.abs(hash) % count;
}

export function pickLine(kind: SpeechKind, key: string, weapon?: WeaponId): string {
  const lines = kind === 'shout' ? SHOUT_LINES[weapon ?? 'bazooka'] : LINES[kind];
  return lines[pickIndex(key, lines.length)];
}

/** Pure event→(kind, worm) mapping; cooldowns and line picks live in the queue. */
export function speechFor(
  event: GameEvent,
  ctx: SpeechContext,
): { kind: SpeechKind; wormId: string } | null {
  switch (event.type) {
    case 'turn':
      return { kind: ctx.windTier === 'gale' ? 'gale' : 'turn', wormId: event.wormId };
    case 'hurt': {
      if (event.source === 'mob') return { kind: 'mob', wormId: event.wormId };
      if (event.source === 'fall') return { kind: 'fall', wormId: event.wormId };
      const friendly = event.source === 'weapon' && event.sourceTeam !== null && event.sourceTeam === ctx.wormTeam;
      // The worm hit itself (own blast/mine): it mocks itself, not a teammate.
      if (friendly && ctx.attackerWormId === event.wormId) return { kind: 'selfhurt', wormId: event.wormId };
      return { kind: friendly ? 'friendlyfire' : 'hurt', wormId: event.wormId };
    }
    case 'death': {
      // The victim's last words name the cause; a credited own-team kill is self-inflicted.
      if (event.cause === 'drown') return { kind: 'drown', wormId: event.wormId };
      if (event.cause === 'fall') return { kind: 'falldeath', wormId: event.wormId };
      const selfInflicted = event.cause === 'weapon' && event.sourceTeam !== null && event.sourceTeam === ctx.wormTeam;
      return { kind: selfInflicted ? 'selfkill' : 'death', wormId: event.wormId };
    }
    case 'nearMiss':
      return { kind: 'mock', wormId: event.wormId };
    case 'loot':
      return { kind: 'loot', wormId: event.wormId };
    case 'fire':
      return { kind: 'shout', wormId: event.wormId };
    case 'jump':
      return { kind: 'jump', wormId: event.wormId };
    case 'rope':
      return { kind: 'rope', wormId: event.wormId };
    case 'mobFear':
      return ctx.speakerWormId ? { kind: 'mobfear', wormId: ctx.speakerWormId } : null;
    case 'mobDeath':
      return event.sourceTeam !== null && ctx.attackerWormId ? { kind: 'mobdeath', wormId: ctx.attackerWormId } : null;
    case 'gameover':
      if (event.winnerTeamId === null || event.winnerTeamId !== ctx.wormTeam || !ctx.winnerWormId) return null;
      return { kind: 'victory', wormId: ctx.winnerWormId };
    default:
      return null;
  }
}

export class SpeechQueue {
  private readonly items: Utterance[] = [];
  private readonly hits = new Map<string, number>();
  private readonly hurtCooldown = new Map<string, number>();
  private readonly lastHp = new Map<string, number>();
  private readonly killCounts = new Map<number, number>();
  private readonly lowHpSpoken = new Set<string>();
  private readonly ambientSeen = new Map<string, number>();
  private readonly strategyAt = new Map<number, number>();
  private readonly lastLine = new Map<string, number>();
  private readonly pendingReplies: PendingReply[] = [];
  private taunted = false;
  private firstKillDone = false;
  private suddenSpoken = false;
  private matchPointSpoken = false;
  private readonly lastStandSpoken = new Set<string>();
  private nextSeq = 0;
  private clock = 0;

  get active(): readonly Utterance[] {
    return this.items;
  }

  push(u: Utterance): void {
    const existingIndex = this.items.findIndex((item) => item.wormId === u.wormId);
    if (existingIndex >= 0) {
      const current = this.items[existingIndex];
      if (u.priority < current.priority) return;
      // A hit celebration must not cut off the shooter's still-typing weapon shout.
      if (current.kind === 'shout' && u.kind === 'hit' && !this.typingDone(current)) return;
      this.items.splice(existingIndex, 1);
      this.cancelPendingsForOpening(current.seq);
    }
    this.items.push(u);
    while (this.items.length > SPEECH.maxActive) {
      let victim = -1;
      for (let i = 0; i < this.items.length; i += 1) {
        if (this.items[i] === u) continue;
        if (victim < 0) {
          victim = i;
          continue;
        }
        const a = this.items[i];
        const b = this.items[victim];
        if (a.priority < b.priority || (a.priority === b.priority && a.elapsed > b.elapsed)) victim = i;
      }
      if (victim < 0) break;
      const [evicted] = this.items.splice(victim, 1);
      this.cancelPendingsForOpening(evicted.seq);
    }
    if (!this.items.includes(u)) return;
    // Admission side effects: history, counters, cooldown stamps and reply
    // scheduling count displayed lines only, never rejected ones.
    if (u.lineSlot !== undefined && u.lineIndex !== undefined) {
      this.lastLine.set(u.lineSlot, u.lineIndex);
    }
    if (u.hitCount !== undefined) this.hits.set(u.wormId, u.hitCount);
    if (COOLDOWN_STAMP_KINDS.has(u.kind)) this.hurtCooldown.set(u.wormId, this.clock);
    if (u.kind === 'lowhp') this.lowHpSpoken.add(u.wormId);
    if (u.kind === 'suddendeath') this.suddenSpoken = true;
    if (u.kind === 'laststand') this.lastStandSpoken.add(u.wormId);
    if (u.kind === 'matchpoint') this.matchPointSpoken = true;
    if (u.pendingReply && this.pendingReplies.length < 2) {
      u.pendingReply.openingSeq = u.seq;
      u.pendingReply.openingWormId = u.wormId;
      this.pendingReplies.push(u.pendingReply);
    }
  }

  private typingDone(u: Utterance): boolean {
    const typeSeconds = Math.min(SPEECH.maxTypeSeconds, u.text.length * SPEECH.charSeconds);
    return u.elapsed >= SPEECH.enterSeconds + typeSeconds;
  }

  private cancelPendingsForOpening(seq: number): void {
    for (let i = this.pendingReplies.length - 1; i >= 0; i -= 1) {
      if (this.pendingReplies[i].openingSeq === seq) this.pendingReplies.splice(i, 1);
    }
  }

  /** Advance timers; returns blip cues (chars typed since last update). Emits cooldown-aware. */
  update(dt: number): number {
    if (dt === 0) return 0;
    this.clock += dt;
    let blips = 0;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const u = this.items[i];
      u.elapsed += dt;
      const typeSeconds = Math.min(SPEECH.maxTypeSeconds, u.text.length * SPEECH.charSeconds);
      const total = SPEECH.enterSeconds + typeSeconds + SPEECH.holdSeconds + SPEECH.exitSeconds;
      const target = Math.min(u.text.length, Math.floor(Math.max(0, u.elapsed - SPEECH.enterSeconds) / SPEECH.charSeconds));
      // Blip every N newly typed chars, counting across updates.
      const due = Math.floor(target / SPEECH.blipEveryChars) - u.blips;
      if (due > 0) {
        u.blips += due;
        blips += due;
      }
      u.shown = Math.max(u.shown, Math.min(target, u.text.length));
      if (u.elapsed >= total) this.items.splice(i, 1);
    }
    // Due conversation replies land after expiries; update(0) froze the clock above.
    for (let i = this.pendingReplies.length - 1; i >= 0; i -= 1) {
      const pending = this.pendingReplies[i];
      if (pending.dueAt > this.clock) continue;
      this.pendingReplies.splice(i, 1);
      const u = this.buildUtterance(pending.event, pending.ctx, pending.kind, pending.wormId, pending.color, pending.anchor);
      if (u) {
        if (pending.next) {
          u.pendingReply = {
            wormId: pending.next.wormId,
            kind: pending.next.kind,
            dueAt: this.clock + pending.next.delay,
            event: pending.event,
            ctx: pending.ctx,
            color: pending.next.color,
            anchor: pending.next.anchor,
          };
        }
        this.push(u);
      }
    }
    return blips;
  }

  clear(): void {
    this.items.length = 0;
    this.pendingReplies.length = 0;
  }

  snapshot(): SpeechView[] {
    return this.items.map((u) => {
      const typeSeconds = Math.min(SPEECH.maxTypeSeconds, u.text.length * SPEECH.charSeconds);
      const phase: SpeechView['phase'] =
        u.elapsed < SPEECH.enterSeconds
          ? 'enter'
          : u.elapsed < SPEECH.enterSeconds + typeSeconds
            ? 'type'
            : u.elapsed < SPEECH.enterSeconds + typeSeconds + SPEECH.holdSeconds
              ? 'hold'
              : 'exit';
      const t =
        phase === 'enter'
          ? u.elapsed / SPEECH.enterSeconds
          : phase === 'exit'
            ? 1 - (u.elapsed - SPEECH.enterSeconds - typeSeconds - SPEECH.holdSeconds) / SPEECH.exitSeconds
            : 1;
      return {
        wormId: u.wormId,
        kind: u.kind,
        text: u.text,
        shown: u.text.slice(0, Math.max(1, u.shown)),
        x: u.x,
        y: u.y,
        color: u.color,
        seq: u.seq,
        phase,
        t: Math.min(1, Math.max(0, t)),
      };
    });
  }

  /** Deterministic ambient gate: hash of seed + per-trigger opportunity counter, never RNG. */
  private ambientGate(trigger: string, seed: number, chance: number = SPEECH.ambientChance): boolean {
    const seen = (this.ambientSeen.get(trigger) ?? 0) + 1;
    this.ambientSeen.set(trigger, seen);
    return pickIndex(`${seed}:ambient:${trigger}:${seen}`, 100) < chance * 100;
  }

  /** Per-team strategy chatter: hash gate plus a queue-clock cooldown between threads. */
  private strategyReady(team: number, trigger: string, seed: number): boolean {
    if (this.clock - (this.strategyAt.get(team) ?? -Infinity) < SPEECH.strategyCooldownSeconds) return false;
    if (!this.ambientGate(trigger, seed, SPEECH.strategyChance)) return false;
    this.strategyAt.set(team, this.clock);
    return true;
  }

  /** Primary victim/speaker mapping plus attacker reactions; the queue owns per-match counters. */
  private mappingsFor(
    event: GameEvent,
    ctx: SpeechContext,
    reactions: boolean,
  ): Array<{ kind: SpeechKind; wormId: string }> {
    const mappings: Array<{ kind: SpeechKind; wormId: string }> = [];
    const primary = speechFor(event, ctx);
    if (primary) mappings.push(primary);

    // Turn-line variants by match state, each firing once (sudden/matchpoint)
    // or once per worm (laststand); stamped on admission in push().
    if (reactions && event.type === 'turn' && primary?.kind === 'turn') {
      if (ctx.suddenDeathActive && !this.suddenSpoken) {
        mappings[0] = { kind: 'suddendeath', wormId: event.wormId };
      } else if (ctx.lastWormStanding && !this.lastStandSpoken.has(event.wormId)) {
        mappings[0] = { kind: 'laststand', wormId: event.wormId };
      } else if (ctx.matchPoint && !ctx.allyWormId && !this.matchPointSpoken) {
        mappings[0] = { kind: 'matchpoint', wormId: event.wormId };
      }
    }

    if (event.type === 'hurt') {
      const maxHp = ctx.victimMaxHp ?? 100;
      const threshold = maxHp * SPEECH.lowHpFraction;
      const previous = this.lastHp.get(event.wormId) ?? maxHp;
      this.lastHp.set(event.wormId, event.hp);
      const crossed = event.hp > 0 && event.hp <= threshold && previous > threshold;
      // Any hurt source crossing the line swaps to lowhp (mob bites and falls included).
      if (crossed && primary && !this.lowHpSpoken.has(event.wormId)) {
        mappings[0] = { kind: 'lowhp', wormId: event.wormId };
      }
      if (
        reactions && event.sourceTeam !== null && event.sourceTeam !== ctx.wormTeam
        && ctx.attackerWormId
      ) {
        mappings.push({ kind: 'hit', wormId: ctx.attackerWormId });
      }
      // An ally may vow revenge for the victim; the victim answers in chat (scheduled in speakAll).
      if (
        reactions && event.sourceTeam !== null && event.sourceTeam !== ctx.wormTeam
        && ctx.allyWormId && this.ambientGate('revenge', ctx.seed)
      ) {
        mappings.push({ kind: 'revenge', wormId: ctx.allyWormId });
      }
      // A mob bit our worm: a nearby ally may bark at the zombie.
      if (reactions && event.source === 'mob' && ctx.allyWormId && this.ambientGate('mobwitness', ctx.seed)) {
        mappings.push({ kind: 'mobwitness', wormId: ctx.allyWormId });
      }
    }

    // Loot chatter is occasional by design; the gate counts every pickup opportunity.
    if (reactions && event.type === 'loot' && !this.ambientGate('loot', ctx.seed)) {
      return [];
    }
    // Jumping is constant chatter material; only some hops earn a line.
    if (reactions && event.type === 'jump' && !this.ambientGate('jump', ctx.seed, SPEECH.jumpChance)) {
      return [];
    }
    // Allied worms gossip at turn start; the turn worm may answer (see speakAll).
    // Match point (one enemy left match-wide) takes the ally slot first, once ever.
    if (reactions && event.type === 'turn' && ctx.matchPoint && ctx.allyWormId && !this.matchPointSpoken) {
      mappings.push({ kind: 'matchpoint', wormId: ctx.allyWormId });
    } else if (
      reactions && event.type === 'turn' && ctx.allyWormId
      && this.ambientGate('turnchat', ctx.seed, SPEECH.turnChatChance)
    ) {
      mappings.push({ kind: 'ambient', wormId: ctx.allyWormId });
    }
    // Strategy threads at turn start: a revenge window proposes payback, a
    // wounded ally asks for cover. One conversation opener per turn event.
    if (reactions && event.type === 'turn' && !mappings.some((m) => m.kind === 'ambient' || m.kind === 'matchpoint')) {
      if (ctx.allyWormId && ctx.revengeActive && this.strategyReady(ctx.wormTeam, 'strategy', ctx.seed)) {
        mappings.push({ kind: 'strategy', wormId: ctx.allyWormId });
      } else if (ctx.lowAllyWormId && this.strategyReady(ctx.wormTeam, 'protect', ctx.seed)) {
        mappings.push({ kind: 'protect', wormId: ctx.lowAllyWormId });
      }
    }

    if (reactions && event.type === 'death' && event.cause === 'weapon' && event.sourceTeam !== null && event.sourceTeam !== ctx.wormTeam) {
      const kills = (this.killCounts.get(event.sourceTeam) ?? 0) + 1;
      this.killCounts.set(event.sourceTeam, kills);
      if (ctx.attackerWormId) {
        let milestone = false;
        if (kills === 1 && !this.firstKillDone) { mappings.push({ kind: 'firstblood', wormId: ctx.attackerWormId }); this.firstKillDone = true; milestone = true; }
        else if (kills === 3) { mappings.push({ kind: 'hattrick', wormId: ctx.attackerWormId }); milestone = true; }
        else if (ctx.finalBlow) { mappings.push({ kind: 'finalblow', wormId: ctx.attackerWormId }); milestone = true; }
        else if (ctx.attackerDistance !== undefined && ctx.attackerDistance >= SPEECH.longRangeKillPx) {
          mappings.push({ kind: 'longshot', wormId: ctx.attackerWormId });
          milestone = true;
        }
        if (!milestone && !this.taunted) {
          mappings.push({ kind: 'taunt', wormId: ctx.attackerWormId });
          this.taunted = true;
        }
      }
    }
    // A living ally witnesses the death (victim keeps its own death line).
    if (reactions && event.type === 'death' && ctx.allyWormId && ctx.allyWormId !== event.wormId) {
      mappings.push({ kind: 'witness', wormId: ctx.allyWormId });
    }
    return mappings;
  }

  private buildUtterance(
    event: GameEvent,
    ctx: SpeechContext,
    kind: SpeechKind,
    wormId: string,
    color: string,
    anchor?: { x: number; y: number },
  ): Utterance | null {
    // Rapid damage chatter collapses to one bubble per cooldown window.
    // The stamp itself is written by push() on admission (see COOLDOWN_STAMP_KINDS).
    if (COOLDOWN_CHECK_KINDS.has(kind)) {
      const last = this.hurtCooldown.get(wormId) ?? -Infinity;
      // The low-HP crossing is once per worm: losing it to the cooldown loses it forever.
      if (kind !== 'lowhp' && this.clock - last < SPEECH.hurtCooldownSeconds) return null;
    }
    // Peek only: the counter is stamped by push() if this utterance is admitted,
    // so a rejected line picks the same index again next time.
    const hits = (this.hits.get(wormId) ?? 0) + 1;
    const weapon = event.type === 'fire' ? event.weapon : undefined;
    const key = `${ctx.seed}:${ctx.turn}:${kind}:${weapon ?? ''}:${wormId}:${hits}`;
    const lines = kind === 'shout' ? SHOUT_LINES[weapon ?? 'bazooka'] : LINES[kind];
    let index = pickIndex(key, lines.length);
    // No immediate repeats for the same worm: nudge a collision forward one slot.
    // Recorded by push() on admission, not here: a rejected line must not count.
    let lineSlot: string | undefined;
    let lineIndex: number | undefined;
    if (lines.length > 1) {
      lineSlot = `${wormId}:${kind}:${weapon ?? ''}`;
      if (this.lastLine.get(lineSlot) === index) index = (index + 1) % lines.length;
      lineIndex = index;
    }
    const text = lines[index];
    const pos =
      anchor ??
      (event.type === 'hurt' || event.type === 'death' ? { x: event.x, y: event.y } : { x: 0, y: 0 });
    const u: Utterance = {
      wormId,
      kind,
      text,
      x: pos.x,
      y: pos.y,
      color,
      priority: PRIORITY[kind],
      elapsed: 0,
      shown: 0,
      blips: 0,
      lineSlot,
      lineIndex,
      hitCount: hits,
      seq: (this.nextSeq += 1),
    };
    // Death stays anchored where the worm fell; the renderer re-anchors the living each frame.
    if (event.type === 'death' && wormId === event.wormId) {
      u.x = event.x;
      u.y = event.y;
    }
    return u;
  }

  /** Map an engine event to its primary utterance, or null when silent. Caller supplies anchor color. */
  speak(
    event: GameEvent,
    ctx: SpeechContext,
    color: string,
    anchor?: { x: number; y: number },
  ): Utterance | null {
    const [mapping] = this.mappingsFor(event, ctx, false);
    return mapping ? this.buildUtterance(event, ctx, mapping.kind, mapping.wormId, color, anchor) : null;
  }

  /** All utterances for an event: the primary line plus attacker reactions. */
  speakAll(
    event: GameEvent,
    ctx: SpeechContext,
    resolve: (wormId: string, kind: SpeechKind) => { color: string; anchor?: { x: number; y: number } },
  ): Utterance[] {
    // A worm that dies stops owing anyone a delayed reply, and threads it
    // opened (or would continue) die with it.
    if (event.type === 'death') {
      for (let i = this.pendingReplies.length - 1; i >= 0; i -= 1) {
        const pending = this.pendingReplies[i];
        if (pending.wormId === event.wormId || pending.openingWormId === event.wormId || pending.next?.wormId === event.wormId) {
          this.pendingReplies.splice(i, 1);
        }
      }
    }
    const utterances: Utterance[] = [];
    for (const mapping of this.mappingsFor(event, ctx, true)) {
      const { color, anchor } = resolve(mapping.wormId, mapping.kind);
      const u = this.buildUtterance(event, ctx, mapping.kind, mapping.wormId, color, anchor);
      if (u) utterances.push(u);
    }
    // A spoken revenge vow (or ambient turn gossip) earns a delayed reply from
    // the event's worm: the victim for hurt, the turn worm for turn chat.
    // Attached to the opening utterance; push() schedules it only if admitted,
    // so a rejected opening never produces an orphan reply.
    const trigger = utterances.find(
      (u) => u.kind === 'revenge' || u.kind === 'ambient' || u.kind === 'strategy' || u.kind === 'protect',
    );
    if (trigger && (event.type === 'hurt' || event.type === 'turn')) {
      const { color, anchor } = resolve(event.wormId, 'chat');
      const counterName = trigger.kind === 'revenge' ? 'revenge' : trigger.kind === 'ambient' ? 'turnchat' : trigger.kind;
      const counter = this.ambientSeen.get(counterName) ?? 0;
      const delay = 1.4 + pickIndex(`${ctx.seed}:chat:${trigger.kind}:${event.wormId}:${counter}`, 120) / 100;
      const pending: PendingReply = {
        wormId: event.wormId, kind: 'chat', dueAt: this.clock + delay, event, ctx: { ...ctx }, color, anchor,
      };
      // Occasionally the opener gets the last word (A→B→A chain).
      if (this.ambientGate('chain', ctx.seed, SPEECH.chainChance)) {
        const nextKind: SpeechKind = trigger.kind === 'strategy' ? 'strategy' : 'chat';
        const nextResolved = resolve(trigger.wormId, nextKind);
        pending.next = {
          wormId: trigger.wormId,
          kind: nextKind,
          delay: 1.2 + pickIndex(`${ctx.seed}:chain:${trigger.kind}:${trigger.wormId}:${counter}`, 120) / 100,
          color: nextResolved.color,
          anchor: nextResolved.anchor,
        };
      }
      trigger.pendingReply = pending;
    }
    return utterances;
  }
}
