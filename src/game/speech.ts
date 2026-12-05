import { SPEECH } from './config';
import type { GameEvent } from './types';

export type SpeechKind = 'turn' | 'hurt' | 'mob' | 'death' | 'victory';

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
}

export interface SpeechView {
  wormId: string;
  kind: SpeechKind;
  text: string;
  shown: string;
  x: number;
  y: number;
  color: string;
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
}

const LINES: Record<SpeechKind, string[]> = {
  turn: ['Worm away!', 'Watch this arc.', 'My turn, baby.', 'Hold my beer.'],
  hurt: ['Rude!', 'Ow.', 'My other half!', 'That stung.'],
  mob: ['Ew, zombie!', 'Get off me!', 'Back, creep!'],
  death: ['Tell my helm…', 'Goodnight, crater.', 'Worms forever…'],
  victory: ['Island secured.', 'Mic dropped.'],
};

const PRIORITY: Record<SpeechKind, number> = { victory: 4, death: 3, mob: 2, hurt: 2, turn: 1 };

/** FNV-1a over the pick key; deterministic with no RNG dependency. */
function pickIndex(key: string, count: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return Math.abs(hash) % count;
}

export function pickLine(kind: SpeechKind, key: string): string {
  const lines = LINES[kind];
  return lines[pickIndex(key, lines.length)];
}

/** Pure event→(kind, worm) mapping; cooldowns and line picks live in the queue. */
export function speechFor(
  event: GameEvent,
  ctx: SpeechContext,
): { kind: SpeechKind; wormId: string } | null {
  switch (event.type) {
    case 'turn':
      return ctx.isHuman ? { kind: 'turn', wormId: event.wormId } : null;
    case 'hurt':
      return { kind: event.source === 'mob' ? 'mob' : 'hurt', wormId: event.wormId };
    case 'death':
      return { kind: 'death', wormId: event.wormId };
    case 'gameover':
      if (event.winnerTeamId === null || event.winnerTeamId !== ctx.wormTeam || !ctx.isHuman) return null;
      return { kind: 'victory', wormId: ctx.winnerWormId ?? 'winner' };
    default:
      return null;
  }
}

export class SpeechQueue {
  private readonly items: Utterance[] = [];
  private readonly hits = new Map<string, number>();
  private readonly hurtCooldown = new Map<string, number>();
  private clock = 0;

  get active(): readonly Utterance[] {
    return this.items;
  }

  push(u: Utterance): void {
    const existing = this.items.findIndex((item) => item.wormId === u.wormId);
    if (existing >= 0) {
      if (u.priority < this.items[existing].priority) return;
      this.items.splice(existing, 1);
    }
    this.items.push(u);
    while (this.items.length > SPEECH.maxActive) {
      let victim = 0;
      for (let i = 1; i < this.items.length; i += 1) {
        const a = this.items[i];
        const b = this.items[victim];
        if (a.priority < b.priority || (a.priority === b.priority && a.elapsed > b.elapsed)) victim = i;
      }
      this.items.splice(victim, 1);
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
    return blips;
  }

  clear(): void {
    this.items.length = 0;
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
        phase,
        t: Math.min(1, Math.max(0, t)),
      };
    });
  }

  /** Map an engine event to an utterance, or null when silent. Caller supplies anchor color. */
  speak(
    event: GameEvent,
    ctx: SpeechContext,
    color: string,
    anchor?: { x: number; y: number },
  ): Utterance | null {
    const mapped = speechFor(event, ctx);
    if (!mapped) return null;
    // Rapid hurt chatter collapses to one bubble per cooldown window.
    if (mapped.kind === 'hurt' || mapped.kind === 'mob') {
      const last = this.hurtCooldown.get(mapped.wormId) ?? -Infinity;
      if (this.clock - last < SPEECH.hurtCooldownSeconds) return null;
      this.hurtCooldown.set(mapped.wormId, this.clock);
    }
    const hits = (this.hits.get(mapped.wormId) ?? 0) + 1;
    this.hits.set(mapped.wormId, hits);
    const key = `${ctx.seed}:${ctx.turn}:${mapped.kind}:${mapped.wormId}:${hits}`;
    const text = pickLine(mapped.kind, key);
    const pos =
      anchor ??
      (event.type === 'hurt' || event.type === 'death' ? { x: event.x, y: event.y } : { x: 0, y: 0 });
    const u: Utterance = {
      wormId: mapped.wormId,
      kind: mapped.kind,
      text,
      x: pos.x,
      y: pos.y,
      color,
      priority: PRIORITY[mapped.kind],
      elapsed: 0,
      shown: 0,
      blips: 0,
    };
    // Death stays anchored where the worm fell; the renderer re-anchors the living each frame.
    if (event.type === 'death') {
      u.x = event.x;
      u.y = event.y;
    }
    return u;
  }
}
