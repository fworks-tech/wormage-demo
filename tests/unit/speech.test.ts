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
const hurtEvent = (wormId: string, source: 'mob' | 'weapon' | 'fall' = 'weapon'): GameEvent => ({
  type: 'hurt', x: 10, y: 20, amount: 5, wormId, source,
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
    const limits = { turn: 6, hurt: 4, mob: 4, death: 4, victory: 8 } as const;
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
    expect(seen.size).toBeGreaterThanOrEqual(5);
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
    const death: GameEvent = { type: 'death', x: 1, y: 2, color: '--team-a', wormId: 't0-w0' };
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
    const death: GameEvent = { type: 'death', x: 5, y: 6, color: '--team-a', wormId: 't0-w0' };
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
    // Drown a worm: the death event must name it.
    const victim = engine.teams[0].worms[0];
    victim.y = engine.terrain.waterY + 10;
    engine.update(1 / 60);
    const death = engine.events.find((e) => e.type === 'death');
    expect(death).toMatchObject({ wormId: victim.id });
    // Blast damage: hurt names the worm with the weapon source.
    const engine2 = new GameEngine(config());
    const target = engine2.teams[1].worms[0];
    (engine2 as unknown as { blast: (x: number, y: number, d: number, r: number, t: number, s: number | null, e: 'explosion') => void })
      .blast(target.x, target.y - 13, 30, 60, 40, 0, 'explosion');
    const hurt = engine2.events.find((e) => e.type === 'hurt');
    expect(hurt).toMatchObject({ wormId: target.id, source: 'weapon' });
  });
});
