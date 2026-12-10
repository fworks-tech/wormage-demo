import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { SPEECH } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { SpeechQueue, pickLine, speechFor, type SpeechContext } from '../../src/game/speech';
import type { GameEvent, MatchConfig } from '../../src/game/types';

const ctx = (overrides: Partial<SpeechContext> = {}): SpeechContext => ({
  seed: 4242,
  turn: 1,
  isHuman: true,
  wormTeam: 0,
  winnerWormId: null,
  ...overrides,
});

const turnEvent = (wormId: string): GameEvent => ({ type: 'turn', teamId: 0, wormId });
const hurtEvent = (wormId: string, source: 'mob' | 'weapon' | 'fall' | 'sudden' = 'weapon', sourceTeam: number | null = null, hp = 80): GameEvent => ({
  type: 'hurt', x: 10, y: 20, amount: 5, wormId, source, sourceTeam, hp,
});

describe('speech lines', () => {
  test('pickLine is deterministic per key and never touches Math.random', () => {
    expect(pickLine('hurt', '4242:1:hurt:t0-w0:1')).toBe(pickLine('hurt', '4242:1:hurt:t0-w0:1'));
    expect(new Set([1, 2, 3, 4, 5].map((n) => pickLine('turn', `4242:1:turn:t0-w${n}:1`))).size).toBeGreaterThan(1);
    const source = readFileSync(new URL('../../src/game/speech.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/Math\.random|engine\.rng|this\.rng/);
  });

  test('every line respects its word limit', () => {
    const words = (line: string) => line.trim().split(/\s+/).length;
    const limits = { turn: 6, hurt: 4, mob: 4, death: 4, victory: 8, hit: 4, lowhp: 4, drown: 4, selfkill: 4, mobdeath: 4, firstblood: 4, hattrick: 4, taunt: 4, gale: 4 } as const;
    const queue = new SpeechQueue();
    const seen = new Set<string>();
    for (const [kind, limit] of Object.entries(limits)) {
      for (let i = 0; i < 50; i += 1) {
        const line = pickLine(kind as keyof typeof limits, `seed:${i}:${kind}`);
        seen.add(`${kind}:${line}`);
        expect(words(line), `${kind}: "${line}"`).toBeLessThanOrEqual(limit);
      }
    }
    // Every kind actually has lines to pick from.
    expect(seen.size).toBeGreaterThanOrEqual(Object.keys(limits).length);
    expect(queue.active).toEqual([]);
  });
});

describe('speechFor mapping', () => {
  test('turn lines only fire for human teams', () => {
    expect(speechFor(turnEvent('t0-w0'), ctx()))?.toMatchObject({ kind: 'turn', wormId: 't0-w0' });
    expect(speechFor(turnEvent('t1-w0'), ctx({ isHuman: false }))).toBeNull();
  });

  test('mob bites map to the mob kind, other damage to hurt', () => {
    expect(speechFor(hurtEvent('t0-w0', 'mob'), ctx()))?.toMatchObject({ kind: 'mob' });
    expect(speechFor(hurtEvent('t0-w0', 'weapon'), ctx()))?.toMatchObject({ kind: 'hurt' });
    expect(speechFor(hurtEvent('t0-w0', 'fall'), ctx()))?.toMatchObject({ kind: 'hurt' });
  });

  test('death has no cooldown gate and victory needs a human winner', () => {
    const death: GameEvent = { type: 'death', x: 1, y: 2, color: '--team-a', wormId: 't0-w0', sourceTeam: null, cause: 'weapon' };
    expect(speechFor(death, ctx()))?.toMatchObject({ kind: 'death' });
    const gameover = (winnerTeamId: number | null): GameEvent => ({ type: 'gameover', winnerTeamId });
    expect(speechFor(gameover(0), ctx({ winnerWormId: 't0-w0' })))?.toMatchObject({ kind: 'victory' });
    // A CPU winner never speaks, even from its own perspective.
    expect(speechFor(gameover(1), ctx({ isHuman: false, wormTeam: 1, winnerWormId: 't1-w0' }))).toBeNull();
    expect(speechFor(gameover(1), ctx({ isHuman: false, wormTeam: 0 }))).toBeNull();
    expect(speechFor(gameover(null), ctx())).toBeNull();
    expect(speechFor({ type: 'fire', x: 0, y: 0, angle: 0, weapon: 'bazooka' }, ctx())).toBeNull();
  });
});

describe('SpeechQueue rules', () => {
  test('one bubble per worm: replace on equal-or-higher priority, drop below', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    expect(queue.speak(turnEvent('t0-w0'), c, 'red')).not.toBeNull();
    const first = queue.speak(turnEvent('t0-w0'), c, 'red');
    expect(first?.kind).toBe('turn');
    queue.push(queue.speak(turnEvent('t0-w0'), c, 'red')!);
    queue.push(queue.speak(turnEvent('t0-w0'), c, 'red')!);
    expect(queue.active.filter((u) => u.wormId === 't0-w0')).toHaveLength(1);
    // Higher priority replaces the turn line.
    queue.push(queue.speak(hurtEvent('t0-w0'), c, 'red')!);
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('hurt');
    expect(first!.priority).toBe(1);
  });

  test('at most three bubbles; eviction drops the lowest priority, ties oldest', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    for (const id of ['a', 'b', 'c']) queue.push(queue.speak(turnEvent(id), c, 'red')!);
    expect(queue.active).toHaveLength(3);
    queue.push(queue.speak(turnEvent('d'), c, 'red')!);
    expect(queue.active).toHaveLength(SPEECH.maxActive);
    expect(queue.active.map((u) => u.wormId)).not.toContain('a');
    queue.push(queue.speak(hurtEvent('e'), c, 'red')!);
    expect(queue.active.map((u) => u.wormId)).toContain('e');
    expect(queue.active).toHaveLength(3);
  });

  test('eviction drops the oldest equal-priority bubble once time advances', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    for (const id of ['a', 'b', 'c']) queue.push(queue.speak(turnEvent(id), c, 'red')!);
    // Age the three residents; the newcomer arrives with elapsed = 0.
    queue.update(0.5);
    queue.push(queue.speak(turnEvent('d'), c, 'red')!);
    expect(queue.active).toHaveLength(SPEECH.maxActive);
    expect(queue.active.map((u) => u.wormId)).not.toContain('a');
    expect(queue.active.map((u) => u.wormId)).toContain('d');
  });

  test('mob chatter cools down; death does not', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    expect(queue.speak(hurtEvent('t0-w0', 'mob'), c, 'red')).not.toBeNull();
    queue.update(0.1);
    // Within the 1.2 s window a second bite stays silent.
    expect(queue.speak(hurtEvent('t0-w0', 'mob'), c, 'red')).toBeNull();
    queue.update(SPEECH.hurtCooldownSeconds);
    expect(queue.speak(hurtEvent('t0-w0', 'mob'), c, 'red')).not.toBeNull();
    const death: GameEvent = { type: 'death', x: 5, y: 6, color: '--team-a', wormId: 't0-w0', sourceTeam: null, cause: 'weapon' };
    const d = queue.speak(death, c, 'red');
    expect(d).not.toBeNull();
    // Death stays anchored where the worm fell.
    expect([d!.x, d!.y]).toEqual([5, 6]);
  });

  test('phases run enter, type, hold, exit; update(0) freezes', () => {
    const queue = new SpeechQueue();
    queue.push(queue.speak(turnEvent('t0-w0'), ctx(), 'red')!);
    const frozen = queue.snapshot()[0];
    queue.update(0);
    expect(queue.snapshot()[0]).toEqual(frozen);
    const seen = new Set(queue.snapshot().map((s) => s.phase));
    for (let i = 0; i < 200 && queue.active.length > 0; i += 1) {
      queue.update(0.05);
      queue.snapshot().forEach((s) => seen.add(s.phase));
    }
    expect(queue.active).toHaveLength(0);
    expect([...seen].sort()).toEqual(['enter', 'exit', 'hold', 'type']);
  });

  test('a blip fires every three typed chars', () => {
    const queue = new SpeechQueue();
    queue.push(queue.speak(turnEvent('t0-w0'), ctx(), 'red')!);
    const text = queue.active[0].text;
    const expected = Math.floor(Math.min(text.length, Math.floor(SPEECH.maxTypeSeconds / SPEECH.charSeconds)) / SPEECH.blipEveryChars);
    // Type the whole line straight through.
    const blips = queue.update(SPEECH.enterSeconds + text.length * SPEECH.charSeconds + 0.01);
    expect(blips).toBe(expected);
  });

  test('blips accumulate across one-char updates', () => {
    const queue = new SpeechQueue();
    queue.push(queue.speak(turnEvent('t0-w0'), ctx(), 'red')!);
    const text = queue.active[0].text;
    const expected = Math.floor(Math.min(text.length, Math.floor(SPEECH.maxTypeSeconds / SPEECH.charSeconds)) / SPEECH.blipEveryChars);
    let blips = 0;
    // Reveal one char per update: partial progress must not be discarded.
    for (let i = 0; i < text.length; i += 1) {
      blips += queue.update(SPEECH.enterSeconds / text.length + SPEECH.charSeconds);
    }
    expect(blips).toBe(expected);
  });
});

describe('speech reactions', () => {
  const resolver = () => ({ color: 'red', anchor: { x: 0, y: 0 } });
  const kindsOf = (utterances: Array<{ kind: string }>) => utterances.map((u) => u.kind);
  const deathEvent = (wormId: string, sourceTeam: number | null, cause: 'weapon' | 'mob' | 'fall' | 'drown' | 'sudden' = 'weapon'): GameEvent => ({
    type: 'death', x: 1, y: 2, color: '--team-a', wormId, sourceTeam, cause,
  });

  test('a gale turn replaces the turn line for humans only', () => {
    expect(speechFor(turnEvent('t0-w0'), ctx({ windTier: 'gale' })))?.toMatchObject({ kind: 'gale' });
    expect(speechFor(turnEvent('t0-w0'), ctx({ windTier: 'breeze' })))?.toMatchObject({ kind: 'turn' });
    expect(speechFor(turnEvent('t1-w0'), ctx({ isHuman: false, windTier: 'gale' }))).toBeNull();
  });

  test('drowning and own-explosion deaths replace the generic death line', () => {
    expect(speechFor(deathEvent('t0-w0', null, 'drown'), ctx()))?.toMatchObject({ kind: 'drown' });
    expect(speechFor(deathEvent('t0-w0', 0), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'selfkill' });
    expect(speechFor(deathEvent('t0-w0', 1), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'death' });
    expect(speechFor(deathEvent('t0-w0', 0, 'fall'), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'death' });
  });

  test('a mob death maps to the attacker worm only when a team is credited', () => {
    const mobDeath: GameEvent = { type: 'mobDeath', x: 3, y: 4, sourceTeam: 1 };
    expect(speechFor(mobDeath, ctx({ attackerWormId: 't1-w0' })))?.toMatchObject({ kind: 'mobdeath', wormId: 't1-w0' });
    expect(speechFor(mobDeath, ctx({ attackerWormId: null }))).toBeNull();
    expect(speechFor({ type: 'mobDeath', x: 3, y: 4, sourceTeam: null }, ctx({ attackerWormId: 't1-w0' }))).toBeNull();
  });

  test('enemy hurt makes a human attacker celebrate; CPU and friendly fire stay silent', () => {
    const queue = new SpeechQueue();
    const attackerCtx = ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: true });
    const utterances = queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 80), attackerCtx, resolver);
    expect(kindsOf(utterances)).toContain('hurt');
    expect(utterances.find((u) => u.kind === 'hit')?.wormId).toBe('t1-w0');
    // Pellets inside the cooldown window collapse to silence.
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 70), attackerCtx, resolver))).not.toContain('hit');
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 60), attackerCtx, resolver))).toContain('hit');

    const cpuQueue = new SpeechQueue();
    expect(kindsOf(cpuQueue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 80), ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: false }), resolver))).not.toContain('hit');
    const friendlyQueue = new SpeechQueue();
    expect(kindsOf(friendlyQueue.speakAll(hurtEvent('t0-w0', 'weapon', 0, 80), attackerCtx, resolver))).not.toContain('hit');
  });

  test('crossing the low-hp line swaps the hurt line once per worm', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, victimMaxHp: 100 });
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 30), c, resolver))).toEqual(['hurt']);
    queue.update(2);
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 20), c, resolver))).toEqual(['lowhp']);
    queue.update(2);
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 10), c, resolver))).toEqual(['hurt']);
    // A mob bite keeps the mob line even when it crosses the threshold.
    const mobQueue = new SpeechQueue();
    expect(kindsOf(mobQueue.speakAll(hurtEvent('t0-w0', 'mob', null, 10), c, resolver))).toEqual(['mob']);
  });

  test('first blood, one taunt and the hat-trick follow enemy kills in order', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: false });
    const first = queue.speakAll(deathEvent('t0-w0', 1), c, resolver);
    expect(kindsOf(first)).toContain('firstblood');
    expect(first.find((u) => u.kind === 'firstblood')?.wormId).toBe('t1-w0');
    expect(kindsOf(first)).not.toContain('taunt');

    const second = queue.speakAll(deathEvent('t0-w1', 1), c, resolver);
    expect(kindsOf(second)).toContain('taunt');
    expect(kindsOf(second)).not.toContain('firstblood');

    const third = queue.speakAll(deathEvent('t0-w2', 1), c, resolver);
    expect(kindsOf(third)).toContain('hattrick');

    const fourth = queue.speakAll(deathEvent('t0-w3', 1), c, resolver);
    expect(kindsOf(fourth)).not.toContain('taunt');
    expect(kindsOf(fourth)).not.toContain('hattrick');
    expect(kindsOf(fourth)).not.toContain('firstblood');
  });
});

describe('engine speech events', () => {
  const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
    turnSeconds: 30,
    wind: 'light',
    difficulty: 'veteran',
    seed: 4242,
    wormsPerTeam: 3,
    ...overrides,
  });

  test('turn, hurt and death events carry wormId and source', () => {
    const engine = new GameEngine(config());
    const turn = engine.events.find((e) => e.type === 'turn');
    expect(turn).toMatchObject({ type: 'turn', wormId: engine.activeWormId });
    // Drown a worm: the death event must name it and its cause.
    const victim = engine.teams[0].worms[0];
    victim.y = engine.terrain.waterY + 10;
    engine.update(1 / 60);
    const death = engine.events.find((e) => e.type === 'death');
    expect(death).toMatchObject({ wormId: victim.id, sourceTeam: null, cause: 'drown' });
    // Blast damage: hurt names the worm, the weapon source, the firing team and remaining hp.
    const engine2 = new GameEngine(config());
    const target = engine2.teams[1].worms[0];
    (engine2 as unknown as { blast: (x: number, y: number, d: number, r: number, t: number, s: number | null, e: 'explosion') => void })
      .blast(target.x, target.y - 13, 30, 60, 40, 0, 'explosion');
    const hurt = engine2.events.find((e) => e.type === 'hurt');
    expect(hurt).toMatchObject({ wormId: target.id, source: 'weapon', sourceTeam: 0 });
    expect((hurt as { hp?: number }).hp).toBeLessThan(target.maxHp);
  });

  test('a fatal fall death carries the fall cause and no credited team', () => {
    const engine = new GameEngine(config());
    const victim = engine.teams[0].worms[0];
    victim.hp = 1;
    victim.fallDistance = 1000;
    (engine as unknown as { applyFallDamage: (w: typeof victim) => void }).applyFallDamage(victim);
    expect(engine.events.find((e) => e.type === 'death')).toMatchObject({ wormId: victim.id, sourceTeam: null, cause: 'fall' });
  });

  test('sudden-death ticks emit hurt for survivors and a sudden-cause death on a kill', () => {
    const engine = new GameEngine(config({ mode: 'sudden-death' }));
    const victim = engine.teams[0].worms[0];
    victim.hp = 3;
    (engine as unknown as { turn: number }).turn = 6;
    (engine as unknown as { finishTurn: () => void }).finishTurn();
    expect(engine.events).toContainEqual(expect.objectContaining({ type: 'hurt', wormId: victim.id, source: 'sudden', sourceTeam: null }));
    expect(engine.events.find((e) => e.type === 'death')).toMatchObject({ wormId: victim.id, sourceTeam: null, cause: 'sudden' });
  });

  test('a blast mob kill emits mobDeath credited to the firing team', () => {
    const engine = new GameEngine(config());
    const anchor = engine.teams[0].worms[0];
    engine.mobs.push({
      id: 99, x: anchor.x + 400, y: anchor.y, vy: 0, hp: 10, maxHp: 60, damage: 5, speed: 160,
      radius: 18, alive: true, moveDir: 0, moveLeft: 0, threat: 0, alertX: 0, alertTeam: null, alertAge: 0, fear: 0,
    });
    (engine as unknown as { blast: (x: number, y: number, d: number, r: number, t: number, s: number | null, e: 'explosion') => void })
      .blast(anchor.x + 400, anchor.y, 999, 60, 10, 0, 'explosion');
    expect(engine.events.find((e) => e.type === 'mobDeath')).toMatchObject({ sourceTeam: 0 });
  });
});
