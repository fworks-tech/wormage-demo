import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { SPEECH } from '../../src/game/config';
import { GameEngine } from '../../src/game/engine';
import { SHOUT_LINES, SpeechQueue, pickLine, speechFor, type SpeechContext } from '../../src/game/speech';
import { bubblePlacement } from '../../src/game/speech-bubble';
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

describe('bubble placement', () => {
  const bounds = { left: 0, right: 1000, top: 0 };

  test('centres on the speaker mid-screen with the tail on the worm', () => {
    const p = bubblePlacement({ x: 500, y: 400, w: 120, h: 30, baseScale: 1, popScale: 1, bounds });
    expect(p.cx).toBe(500);
    expect(p.tailX).toBe(0);
    expect(p.below).toBe(false);
  });

  test('at the edge the body clamps inside but the tail still points at the worm', () => {
    const p = bubblePlacement({ x: 990, y: 400, w: 200, h: 30, baseScale: 1, popScale: 1, bounds });
    expect(p.cx).toBe(892);
    expect(p.tailX).toBe(90);
  });

  test('world-space clamping scales with baseScale', () => {
    const p = bubblePlacement({ x: 990, y: 400, w: 200, h: 30, baseScale: 0.5, popScale: 1, bounds });
    expect(p.cx).toBe(784);
    expect(p.tailX).toBe(90);
  });

  test('flips below near the top unless the placement is latched', () => {
    const nearTop = { x: 500, y: 60, w: 120, h: 30, baseScale: 1, popScale: 1, bounds: { left: 0, right: 1000, top: 50 } };
    expect(bubblePlacement(nearTop).below).toBe(true);
    expect(bubblePlacement(nearTop).by).toBe(72);
    const latched = bubblePlacement({ ...nearTop, latchedBelow: false });
    expect(latched.below).toBe(false);
  });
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
    const limits = { turn: 6, hurt: 4, mob: 4, death: 4, victory: 8, hit: 4, lowhp: 4, drown: 4, selfkill: 4, mobdeath: 4, firstblood: 4, hattrick: 4, taunt: 4, gale: 4, friendlyfire: 4, fall: 4, falldeath: 4, mock: 4, loot: 4, revenge: 4, chat: 4, jump: 4, rope: 4, mobfear: 4, ambient: 4, strategy: 4, protect: 4, selfhurt: 4, witness: 4, finalblow: 4, longshot: 4, mobwitness: 4, suddendeath: 4, laststand: 4, matchpoint: 4 } as const;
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
  test('turn lines fire for every team, human or CPU', () => {
    expect(speechFor(turnEvent('t0-w0'), ctx()))?.toMatchObject({ kind: 'turn', wormId: 't0-w0' });
    expect(speechFor(turnEvent('t1-w0'), ctx({ isHuman: false, wormTeam: 1 })))?.toMatchObject({ kind: 'turn', wormId: 't1-w0' });
  });

  test('mob bites map to the mob kind, other damage to hurt', () => {
    expect(speechFor(hurtEvent('t0-w0', 'mob'), ctx()))?.toMatchObject({ kind: 'mob' });
    expect(speechFor(hurtEvent('t0-w0', 'weapon'), ctx()))?.toMatchObject({ kind: 'hurt' });
    expect(speechFor(hurtEvent('t0-w0', 'fall'), ctx()))?.toMatchObject({ kind: 'fall' });
  });

  test('death has no cooldown gate and victory needs the winning team worm', () => {
    const death: GameEvent = { type: 'death', x: 1, y: 2, color: '--team-a', wormId: 't0-w0', sourceTeam: null, cause: 'weapon' };
    expect(speechFor(death, ctx()))?.toMatchObject({ kind: 'death' });
    const gameover = (winnerTeamId: number | null): GameEvent => ({ type: 'gameover', winnerTeamId });
    expect(speechFor(gameover(0), ctx({ winnerWormId: 't0-w0' })))?.toMatchObject({ kind: 'victory' });
    // Parity: a CPU winner speaks too, from its own team's context.
    expect(speechFor(gameover(1), ctx({ isHuman: false, wormTeam: 1, winnerWormId: 't1-w0' })))?.toMatchObject({ kind: 'victory', wormId: 't1-w0' });
    expect(speechFor(gameover(1), ctx({ isHuman: false, wormTeam: 0 }))).toBeNull();
    expect(speechFor(gameover(null), ctx())).toBeNull();
    // No living winner worm resolved: silent instead of a bubble anchored at (0,0).
    expect(speechFor(gameover(0), ctx({ winnerWormId: null }))).toBeNull();
    expect(speechFor({ type: 'fire', x: 0, y: 0, angle: 0, weapon: 'bazooka', teamId: 0, wormId: 't0-w0' }, ctx())).toMatchObject({ kind: 'shout', wormId: 't0-w0' });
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
    const first = queue.speak(hurtEvent('t0-w0', 'mob'), c, 'red')!;
    queue.push(first);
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

  test('a gale turn replaces the turn line for every team', () => {
    expect(speechFor(turnEvent('t0-w0'), ctx({ windTier: 'gale' })))?.toMatchObject({ kind: 'gale' });
    expect(speechFor(turnEvent('t0-w0'), ctx({ windTier: 'breeze' })))?.toMatchObject({ kind: 'turn' });
    expect(speechFor(turnEvent('t1-w0'), ctx({ isHuman: false, wormTeam: 1, windTier: 'gale' })))?.toMatchObject({ kind: 'gale', wormId: 't1-w0' });
  });

  test('drowning and own-explosion deaths replace the generic death line', () => {
    expect(speechFor(deathEvent('t0-w0', null, 'drown'), ctx()))?.toMatchObject({ kind: 'drown' });
    expect(speechFor(deathEvent('t0-w0', 0), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'selfkill' });
    expect(speechFor(deathEvent('t0-w0', 1), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'death' });
    expect(speechFor(deathEvent('t0-w0', 0, 'fall'), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'falldeath' });
  });

  test('own-team weapon hurt is friendly fire; falls and near misses have their own lines', () => {
    expect(speechFor(hurtEvent('t0-w0', 'weapon', 0), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'friendlyfire' });
    expect(speechFor(hurtEvent('t0-w0', 'weapon', 1), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'hurt' });
    expect(speechFor(hurtEvent('t0-w0', 'fall', 0), ctx({ wormTeam: 0 })))?.toMatchObject({ kind: 'fall' });
    const nearMiss: GameEvent = { type: 'nearMiss', x: 1, y: 2, wormId: 't0-w0', sourceTeam: 1, distance: 80 };
    expect(speechFor(nearMiss, ctx()))?.toMatchObject({ kind: 'mock', wormId: 't0-w0' });
    const loot: GameEvent = { type: 'loot', x: 1, y: 2, wormId: 't0-w1' };
    expect(speechFor(loot, ctx()))?.toMatchObject({ kind: 'loot', wormId: 't0-w1' });
  });

  test('mockery obeys the per-worm cooldown', () => {
    const queue = new SpeechQueue();
    const nearMiss: GameEvent = { type: 'nearMiss', x: 1, y: 2, wormId: 't0-w0', sourceTeam: 1, distance: 80 };
    const first = queue.speakAll(nearMiss, ctx(), resolver);
    expect(kindsOf(first)).toEqual(['mock']);
    for (const u of first) queue.push(u);
    expect(queue.speakAll(nearMiss, ctx(), resolver)).toEqual([]);
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    expect(kindsOf(queue.speakAll(nearMiss, ctx(), resolver))).toEqual(['mock']);
  });

  test('every weapon shout has at least three variations within four words', () => {
    const words = (line: string) => line.trim().split(/\s+/).length;
    for (const [weapon, lines] of Object.entries(SHOUT_LINES)) {
      expect(lines.length, weapon).toBeGreaterThanOrEqual(3);
      for (const line of lines) expect(words(line), `${weapon}: "${line}"`).toBeLessThanOrEqual(4);
      expect(pickLine('shout', `seed:${weapon}`, weapon as never)).toBe(pickLine('shout', `seed:${weapon}`, weapon as never));
    }
    expect(SHOUT_LINES.grenade).toContain('Fire in the hole!');
  });

  test('the same worm never repeats a line twice in a row', () => {
    const queue = new SpeechQueue();
    const texts: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      const utterance = queue.speak(turnEvent('t0-w0'), ctx({ turn: i + 1 }), 'red')!;
      queue.push(utterance);
      texts.push(utterance.text);
    }
    for (let i = 1; i < texts.length; i += 1) expect(texts[i]).not.toBe(texts[i - 1]);
    expect(new Set(texts).size).toBeGreaterThan(1);
  });

  test('a line rejected behind a higher-priority bubble does not consume the no-repeat history', () => {
    const queue = new SpeechQueue();
    const c = ctx({ seed: 1, turn: 1 });
    const ropeEvent: GameEvent = { type: 'rope', x: 0, y: 0, wormId: 't0-w0' };
    queue.push(queue.speak(turnEvent('t0-w0'), c, 'red')!);
    const firstRope = queue.speak(ropeEvent, c, 'red')!;
    queue.push(firstRope);
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('rope');
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    const fire: GameEvent = { type: 'fire', x: 0, y: 0, angle: 0, weapon: 'shotgun', teamId: 0, wormId: 't0-w0' };
    queue.push(queue.speak(fire, c, 'red')!);
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    queue.push(queue.speak(ropeEvent, c, 'red')!);
    // Still behind the shout (priority 2 over rope 1): nothing was admitted.
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('shout');
    queue.update(3);
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    const nextRope = queue.speak(ropeEvent, c, 'red')!;
    expect(nextRope.text).not.toBe(firstRope.text);
  });

  test('a weapon shout replaces the turn bubble; CPU shooters shout too', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    queue.push(queue.speak(turnEvent('t0-w0'), c, 'red')!);
    const fire: GameEvent = { type: 'fire', x: 0, y: 0, angle: 0, weapon: 'grenade', teamId: 0, wormId: 't0-w0' };
    const utterances = queue.speakAll(fire, c, resolver);
    expect(kindsOf(utterances)).toEqual(['shout']);
    queue.push(utterances[0]);
    expect(queue.active.filter((u) => u.wormId === 't0-w0')).toHaveLength(1);
    expect(queue.active[0].kind).toBe('shout');

    const cpuQueue = new SpeechQueue();
    const cpuCtx = ctx({ wormTeam: 1, isHuman: false });
    expect(cpuQueue.speakAll({ ...fire, teamId: 1, wormId: 't1-w0' }, cpuCtx, resolver).some((u) => u.kind === 'shout')).toBe(true);
  });

  test('own-team hurt splits self-mockery from friendly fire by the resolved attacker', () => {
    expect(speechFor(hurtEvent('t0-w0', 'weapon', 0), ctx({ wormTeam: 0, attackerWormId: 't0-w0' })))?.toMatchObject({ kind: 'selfhurt', wormId: 't0-w0' });
    expect(speechFor(hurtEvent('t0-w0', 'weapon', 0), ctx({ wormTeam: 0, attackerWormId: 't0-w1' })))?.toMatchObject({ kind: 'friendlyfire' });
    expect(speechFor(hurtEvent('t0-w0', 'weapon', 1), ctx({ wormTeam: 0, attackerWormId: 't1-w0' })))?.toMatchObject({ kind: 'hurt' });
  });

  test('a living ally witnesses a death', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, allyWormId: 't0-w1' });
    const utterances = queue.speakAll(deathEvent('t0-w0', null, 'fall'), c, resolver);
    expect(utterances.find((u) => u.kind === 'witness')?.wormId).toBe('t0-w1');
    expect(utterances.some((u) => u.kind === 'falldeath')).toBe(true);
    const alone = new SpeechQueue();
    expect(alone.speakAll(deathEvent('t0-w0', null, 'fall'), ctx({ wormTeam: 0, allyWormId: null }), resolver).some((u) => u.kind === 'witness')).toBe(false);
  });

  test('final blow and long-range kills take the taunt slot in order', () => {
    const queue = new SpeechQueue();
    const atkCtx = (extra: Partial<SpeechContext>) => ctx({ wormTeam: 0, attackerWormId: 't1-w0', ...extra });
    // First kill of the match still announces first blood.
    expect(kindsOf(queue.speakAll(deathEvent('t0-w0', 1), atkCtx({}), resolver))).toContain('firstblood');
    // Second kill from far away: longshot instead of the once-per-match taunt.
    expect(kindsOf(queue.speakAll(deathEvent('t0-w1', 1), atkCtx({ attackerDistance: 1500 }), resolver))).toContain('longshot');
    // Final blow beats longshot and taunt (fresh queue: a third kill would be hat-trick).
    const finQueue = new SpeechQueue();
    finQueue.speakAll(deathEvent('t0-w0', 1), atkCtx({}), resolver);
    const fin = finQueue.speakAll(deathEvent('t0-w2', 1), atkCtx({ finalBlow: true, attackerDistance: 1500 }), resolver);
    expect(kindsOf(fin)).toContain('finalblow');
    expect(kindsOf(fin)).not.toContain('taunt');
    // A plain short kill falls back to the taunt.
    const queue2 = new SpeechQueue();
    queue2.speakAll(deathEvent('t0-w0', 1), atkCtx({}), resolver);
    expect(kindsOf(queue2.speakAll(deathEvent('t0-w1', 1), atkCtx({ attackerDistance: 100 }), resolver))).toContain('taunt');
  });

  test('a mob bite can draw ally mobwitness barking', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, allyWormId: 't0-w1' });
    let found = false;
    for (let i = 0; i < 40 && !found; i += 1) {
      found = queue.speakAll(hurtEvent('t0-w0', 'mob', null, 90), c, resolver).some((u) => u.kind === 'mobwitness' && u.wormId === 't0-w1');
      queue.update(2);
    }
    expect(found).toBe(true);
    const weaponQueue = new SpeechQueue();
    expect(weaponQueue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 90), c, resolver).some((u) => u.kind === 'mobwitness')).toBe(false);
  });

  test('sudden-death, last-stand and match-point turns each fire once', () => {
    const queue = new SpeechQueue();
    const turn = (wormId: string, extra: Partial<SpeechContext> = {}) =>
      queue.speakAll({ type: 'turn', teamId: 0, wormId }, ctx({ wormTeam: 0, ...extra }), resolver);
    const pushAll = (us: ReturnType<SpeechQueue['speakAll']>) => { for (const u of us) queue.push(u); };

    // Sudden death replaces the turn line once; gale keeps precedence and does not consume it.
    const galeTurn = turn('t0-w0', { suddenDeathActive: true, windTier: 'gale' });
    expect(kindsOf(galeTurn)).toEqual(['gale']);
    pushAll(galeTurn);
    const sudden = turn('t0-w0', { suddenDeathActive: true });
    expect(kindsOf(sudden)).toEqual(['suddendeath']);
    pushAll(sudden);
    expect(kindsOf(turn('t0-w0', { suddenDeathActive: true }))).toEqual(['turn']);

    // Last worm standing replaces the turn line once per worm.
    const last = turn('t0-w0', { lastWormStanding: true });
    expect(kindsOf(last)).toEqual(['laststand']);
    pushAll(last);
    expect(kindsOf(turn('t0-w0', { lastWormStanding: true }))).toEqual(['turn']);
    expect(kindsOf(turn('t0-w1', { lastWormStanding: true }))).toEqual(['laststand']);

    // Match point with an ally: the ally calls it, once ever.
    const mpAlly = turn('t0-w0', { matchPoint: true, allyWormId: 't0-w1' });
    expect(mpAlly.find((u) => u.kind === 'matchpoint')?.wormId).toBe('t0-w1');
    pushAll(mpAlly);
    expect(turn('t0-w0', { matchPoint: true, allyWormId: 't0-w1' }).some((u) => u.kind === 'matchpoint')).toBe(false);

    // Match point without an ally: the turn worm itself replaces its turn line.
    const solo = new SpeechQueue();
    const soloTurn = solo.speakAll({ type: 'turn', teamId: 0, wormId: 't0-w0' }, ctx({ wormTeam: 0, matchPoint: true, allyWormId: null }), resolver);
    expect(kindsOf(soloTurn)).toEqual(['matchpoint']);
  });

  test('a low-hp crossing inside the hurt cooldown still speaks', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, victimMaxHp: 100 });
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 36), c, resolver))).toEqual(['hurt']);
    // Second pellet moments later crosses the line while the cooldown is hot.
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 12), c, resolver))).toEqual(['lowhp']);
  });

  test('first blood is match-wide, not per team', () => {
    const queue = new SpeechQueue();
    const team1Kills = ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: true });
    expect(kindsOf(queue.speakAll(deathEvent('t0-w0', 1), team1Kills, resolver))).toContain('firstblood');
    const team0Kills = ctx({ wormTeam: 1, attackerWormId: 't0-w1', attackerIsHuman: true });
    expect(kindsOf(queue.speakAll(deathEvent('t1-w0', 0), team0Kills, resolver))).not.toContain('firstblood');
  });

  test('a victim who dies before the reply is due never answers', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let revenge = false;
    for (let i = 0; i < 40 && !revenge; i += 1) {
      revenge = queue.speakAll(hurtEvent('t1-w0', 'weapon', 0, 90), c, resolver).some((u) => u.kind === 'revenge');
      if (!revenge) queue.update(2);
    }
    expect(revenge).toBe(true);
    queue.speakAll(deathEvent('t1-w0', 0), c, resolver);
    queue.update(5);
    expect(queue.active.some((u) => u.kind === 'chat')).toBe(false);
  });

  test('jump, rope and mob-fear map to their stamped or resolved speakers', () => {
    expect(speechFor({ type: 'jump', x: 1, y: 2, wormId: 't0-w0' }, ctx()))?.toMatchObject({ kind: 'jump', wormId: 't0-w0' });
    expect(speechFor({ type: 'rope', x: 1, y: 2, wormId: 't0-w1' }, ctx()))?.toMatchObject({ kind: 'rope', wormId: 't0-w1' });
    const mobFear: GameEvent = { type: 'mobFear', x: 3, y: 4, alertTeam: 1 };
    expect(speechFor(mobFear, ctx({ speakerWormId: 't1-w2' })))?.toMatchObject({ kind: 'mobfear', wormId: 't1-w2' });
    expect(speechFor(mobFear, ctx({ speakerWormId: null }))).toBeNull();
  });

  test('jump lines are hash-gated but eventually fire', () => {
    const queue = new SpeechQueue();
    let found = false;
    for (let i = 0; i < 60 && !found; i += 1) {
      found = queue.speakAll({ type: 'jump', x: 1, y: 2, wormId: `t0-w${i}` }, ctx(), resolver).some((u) => u.kind === 'jump');
    }
    expect(found).toBe(true);
  });

  test('a push-rejected rope burns no cooldown', () => {
    const queue = new SpeechQueue();
    const c = ctx({ seed: 1, turn: 1 });
    const fire: GameEvent = { type: 'fire', x: 0, y: 0, angle: 0, weapon: 'shotgun', teamId: 0, wormId: 't0-w0' };
    queue.push(queue.speak(fire, c, 'red')!);
    const ropeEvent: GameEvent = { type: 'rope', x: 0, y: 0, wormId: 't0-w0' };
    queue.push(queue.speak(ropeEvent, c, 'red')!);
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('shout');
    // Immediately after: the rejected rope stamped nothing, so the hurt line builds.
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 80), c, resolver))).toContain('hurt');
  });

  test('a jump line does not stamp the shared cooldown', () => {
    const queue = new SpeechQueue();
    let jumpWorm: string | null = null;
    for (let i = 0; i < 60 && !jumpWorm; i += 1) {
      const wormId = `t0-w${i}`;
      const utterances = queue.speakAll({ type: 'jump', x: 0, y: 0, wormId }, ctx(), resolver);
      if (utterances.some((u) => u.kind === 'jump')) {
        jumpWorm = wormId;
        for (const u of utterances) queue.push(u);
      }
    }
    expect(jumpWorm).not.toBeNull();
    expect(kindsOf(queue.speakAll(hurtEvent(jumpWorm!, 'weapon', null, 80), ctx(), resolver))).toContain('hurt');
  });

  test('a hit does not replace a still-typing shout, but does after typing', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, attackerWormId: 't0-w0', attackerIsHuman: true });
    const fire: GameEvent = { type: 'fire', x: 0, y: 0, angle: 0, weapon: 'grenade', teamId: 0, wormId: 't0-w0' };
    queue.push(queue.speak(fire, c, 'red')!);
    for (const u of queue.speakAll(hurtEvent('t1-w0', 'weapon', 0, 80), c, resolver)) queue.push(u);
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('shout');
    queue.update(2);
    for (const u of queue.speakAll(hurtEvent('t1-w0', 'weapon', 0, 70), c, resolver)) queue.push(u);
    expect(queue.active.find((u) => u.wormId === 't0-w0')?.kind).toBe('hit');
  });

  test('eviction never immediately evicts the just-pushed utterance', () => {
    const queue = new SpeechQueue();
    const c = ctx();
    for (const id of ['a', 'b', 'c']) queue.push(queue.speak(hurtEvent(id), c, 'red')!);
    queue.push(queue.speak(turnEvent('d'), c, 'red')!);
    expect(queue.active.map((u) => u.wormId)).toContain('d');
    expect(queue.active.map((u) => u.wormId)).not.toContain('a');
    expect(queue.active).toHaveLength(3);
  });

  test('replacing an opening line cancels its scheduled reply', () => {
    const queue = new SpeechQueue();
    const cpuCtx = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let gossip = false;
    for (let i = 0; i < 40 && !gossip; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, cpuCtx, resolver);
      gossip = utterances.some((u) => u.kind === 'ambient');
      for (const u of utterances) queue.push(u);
    }
    expect(gossip).toBe(true);
    // The ally is bitten before the reply is due: mob (prio 2) replaces ambient (1).
    for (const u of queue.speakAll(hurtEvent('t1-w1', 'mob', null, 90), cpuCtx, resolver)) queue.push(u);
    expect(queue.active.find((u) => u.wormId === 't1-w1')?.kind).toBe('mob');
    queue.update(3);
    expect(queue.active.some((u) => u.kind === 'chat')).toBe(false);
  });

  test('a revenge window opens a strategy thread the turn worm answers', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1', revengeActive: true });
    let strategy = false;
    for (let i = 0; i < 40 && !strategy; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, c, resolver);
      strategy = utterances.some((u) => u.kind === 'strategy' && u.wormId === 't1-w1');
      for (const u of utterances) queue.push(u);
      if (!strategy) queue.update(SPEECH.strategyCooldownSeconds + 1);
    }
    expect(strategy).toBe(true);
    // Cooldown: an immediate repeat turn cannot open another strategy thread.
    const repeat = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, c, resolver);
    expect(repeat.some((u) => u.kind === 'strategy')).toBe(false);
    let answered = false;
    for (let i = 0; i < 24 && !answered; i += 1) {
      queue.update(0.25);
      answered = queue.active.some((u) => u.kind === 'chat' && u.wormId === 't1-w0');
    }
    expect(answered).toBe(true);
  });

  test('no strategy thread without an active revenge window', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1', revengeActive: false });
    for (let i = 0; i < 10; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, c, resolver);
      expect(utterances.some((u) => u.kind === 'strategy')).toBe(false);
      queue.update(SPEECH.strategyCooldownSeconds + 1);
    }
  });

  test('a wounded ally asks for cover at turn start', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1', lowAllyWormId: 't1-w2' });
    let protect = false;
    for (let i = 0; i < 40 && !protect; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, c, resolver);
      protect = utterances.some((u) => u.kind === 'protect' && u.wormId === 't1-w2');
      for (const u of utterances) queue.push(u);
      if (!protect) queue.update(SPEECH.strategyCooldownSeconds + 1);
    }
    expect(protect).toBe(true);
  });

  test('some strategy threads chain back to the opener (A to B to A)', () => {
    let chained = false;
    for (let seed = 1; seed <= 80 && !chained; seed += 1) {
      const queue = new SpeechQueue();
      const c = ctx({ seed, wormTeam: 1, isHuman: false, allyWormId: 't1-w1', revengeActive: true });
      let opened = false;
      for (let i = 0; i < 40 && !opened; i += 1) {
        const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, c, resolver);
        opened = utterances.some((u) => u.kind === 'strategy');
        for (const u of utterances) queue.push(u);
        if (!opened) queue.update(SPEECH.strategyCooldownSeconds + 1);
      }
      if (!opened) continue;
      let seenChat = false;
      for (let i = 0; i < 48; i += 1) {
        queue.update(0.25);
        if (queue.active.some((u) => u.kind === 'chat' && u.wormId === 't1-w0')) seenChat = true;
        if (seenChat && queue.active.some((u) => u.kind === 'strategy' && u.wormId === 't1-w1')) {
          chained = true;
          break;
        }
      }
    }
    expect(chained).toBe(true);
  });

  test('a thread whose opener dies is cancelled', () => {
    const queue = new SpeechQueue();
    const cpuCtx = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let gossip = false;
    for (let i = 0; i < 40 && !gossip; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, cpuCtx, resolver);
      gossip = utterances.some((u) => u.kind === 'ambient');
      for (const u of utterances) queue.push(u);
    }
    expect(gossip).toBe(true);
    queue.speakAll(deathEvent('t1-w1', 0), cpuCtx, resolver);
    queue.update(3);
    expect(queue.active.some((u) => u.kind === 'chat')).toBe(false);
  });

  test('a rejected ambient opening schedules no orphan reply', () => {
    const queue = new SpeechQueue();
    const cpuCtx = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    // The ally was just bitten: a priority-2 mob bubble is up.
    for (const u of queue.speakAll(hurtEvent('t1-w1', 'mob', null, 90), cpuCtx, resolver)) queue.push(u);
    expect(queue.active.find((u) => u.wormId === 't1-w1')?.kind).toBe('mob');
    let gossip = false;
    for (let i = 0; i < 40 && !gossip; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, cpuCtx, resolver);
      gossip = utterances.some((u) => u.kind === 'ambient');
      for (const u of utterances) queue.push(u);
    }
    expect(gossip).toBe(true);
    // Rejected behind the mob bubble: the ally still shows mob, not ambient.
    expect(queue.active.find((u) => u.wormId === 't1-w1')?.kind).toBe('mob');
    let answered = false;
    for (let i = 0; i < 24 && !answered; i += 1) {
      queue.update(0.25);
      answered = queue.active.some((u) => u.kind === 'chat' && u.wormId === 't1-w0');
    }
    expect(answered).toBe(false);
  });

  test('allied worms gossip at turn start and the turn worm answers', () => {
    const queue = new SpeechQueue();
    const cpuCtx = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let gossip = false;
    for (let i = 0; i < 40 && !gossip; i += 1) {
      const utterances = queue.speakAll({ type: 'turn', teamId: 1, wormId: 't1-w0' }, cpuCtx, resolver);
      gossip = utterances.some((u) => u.kind === 'ambient' && u.wormId === 't1-w1');
      for (const u of utterances) queue.push(u);
    }
    expect(gossip).toBe(true);
    let answered = false;
    for (let i = 0; i < 24 && !answered; i += 1) {
      queue.update(0.25);
      answered = queue.active.some((u) => u.kind === 'chat' && u.wormId === 't1-w0');
    }
    expect(answered).toBe(true);

    const humanQueue = new SpeechQueue();
    let humanGossip = false;
    for (let i = 0; i < 40 && !humanGossip; i += 1) {
      humanGossip = humanQueue.speakAll(turnEvent('t0-w0'), ctx({ wormTeam: 0, isHuman: true, allyWormId: 't0-w1' }), resolver).some((u) => u.kind === 'ambient');
    }
    expect(humanGossip).toBe(true);
  });

  test('an ally may vow revenge and the victim answers later', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let revenge = false;
    for (let i = 0; i < 40 && !revenge; i += 1) {
      const utterances = queue.speakAll(hurtEvent('t1-w0', 'weapon', 0, 90), c, resolver);
      revenge = utterances.some((u) => u.kind === 'revenge' && u.wormId === 't1-w1');
      for (const u of utterances) queue.push(u);
      queue.update(2);
    }
    expect(revenge).toBe(true);
    let answered = false;
    for (let i = 0; i < 24 && !answered; i += 1) {
      queue.update(0.25);
      answered = queue.active.some((u) => u.kind === 'chat' && u.wormId === 't1-w0');
    }
    expect(answered).toBe(true);

    const humanQueue = new SpeechQueue();
    const humanCtx = ctx({ wormTeam: 0, isHuman: true, allyWormId: 't0-w1' });
    let humanRevenge = false;
    for (let i = 0; i < 40 && !humanRevenge; i += 1) {
      humanRevenge = humanQueue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 90), humanCtx, resolver).some((u) => u.kind === 'revenge');
      humanQueue.update(2);
    }
    expect(humanRevenge).toBe(true);
  });

  test('clearing the queue drops a scheduled reply', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 1, isHuman: false, allyWormId: 't1-w1' });
    let revenge = false;
    for (let i = 0; i < 40 && !revenge; i += 1) {
      const utterances = queue.speakAll(hurtEvent('t1-w0', 'weapon', 0, 90), c, resolver);
      revenge = utterances.some((u) => u.kind === 'revenge');
      for (const u of utterances) queue.push(u);
      if (!revenge) queue.update(2);
    }
    expect(revenge).toBe(true);
    queue.clear();
    queue.update(5);
    expect(queue.active.some((u) => u.kind === 'chat')).toBe(false);
  });

  test('loot lines are hash-gated but eventually fire', () => {
    const queue = new SpeechQueue();
    let found = false;
    for (let i = 0; i < 60 && !found; i += 1) {
      const loot: GameEvent = { type: 'loot', x: 1, y: 2, wormId: `t0-w${i}` };
      found = queue.speakAll(loot, ctx(), resolver).some((u) => u.kind === 'loot');
    }
    expect(found).toBe(true);
  });

  test('a mob death maps to the attacker worm only when a team is credited', () => {
    const mobDeath: GameEvent = { type: 'mobDeath', x: 3, y: 4, sourceTeam: 1 };
    expect(speechFor(mobDeath, ctx({ attackerWormId: 't1-w0' })))?.toMatchObject({ kind: 'mobdeath', wormId: 't1-w0' });
    expect(speechFor(mobDeath, ctx({ attackerWormId: null }))).toBeNull();
    expect(speechFor({ type: 'mobDeath', x: 3, y: 4, sourceTeam: null }, ctx({ attackerWormId: 't1-w0' }))).toBeNull();
  });

  test('enemy hurt makes the attacker celebrate; friendly fire stays silent', () => {
    const queue = new SpeechQueue();
    const attackerCtx = ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: true });
    const utterances = queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 80), attackerCtx, resolver);
    expect(kindsOf(utterances)).toContain('hurt');
    expect(utterances.find((u) => u.kind === 'hit')?.wormId).toBe('t1-w0');
    for (const u of utterances) queue.push(u);
    // Pellets inside the cooldown window collapse to silence.
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 70), attackerCtx, resolver))).not.toContain('hit');
    queue.update(SPEECH.hurtCooldownSeconds + 0.1);
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 60), attackerCtx, resolver))).toContain('hit');

    const cpuQueue = new SpeechQueue();
    expect(kindsOf(cpuQueue.speakAll(hurtEvent('t0-w0', 'weapon', 1, 80), ctx({ wormTeam: 0, attackerWormId: 't1-w0', attackerIsHuman: false }), resolver))).toContain('hit');
    const friendlyQueue = new SpeechQueue();
    expect(kindsOf(friendlyQueue.speakAll(hurtEvent('t0-w0', 'weapon', 0, 80), attackerCtx, resolver))).not.toContain('hit');
  });

  test('crossing the low-hp line swaps the hurt line once per worm', () => {
    const queue = new SpeechQueue();
    const c = ctx({ wormTeam: 0, victimMaxHp: 100 });
    const pushAll = (us: ReturnType<SpeechQueue['speakAll']>) => { for (const u of us) queue.push(u); };
    const first = queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 30), c, resolver);
    expect(kindsOf(first)).toEqual(['hurt']);
    pushAll(first);
    queue.update(2);
    const crossing = queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 20), c, resolver);
    expect(kindsOf(crossing)).toEqual(['lowhp']);
    pushAll(crossing);
    queue.update(2);
    expect(kindsOf(queue.speakAll(hurtEvent('t0-w0', 'weapon', null, 10), c, resolver))).toEqual(['hurt']);
    // Any hurt source crossing the line swaps to lowhp, mob bites included.
    const mobQueue = new SpeechQueue();
    expect(kindsOf(mobQueue.speakAll(hurtEvent('t0-w0', 'mob', null, 10), c, resolver))).toEqual(['lowhp']);
    const fallQueue = new SpeechQueue();
    expect(kindsOf(fallQueue.speakAll(hurtEvent('t0-w0', 'fall', null, 10), c, resolver))).toEqual(['lowhp']);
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
      id: 99, x: anchor.x + 400, y: anchor.y, vy: 0, vx: 0, onGround: true, fallDistance: 0, launched: false, rotation: 0, spin: 0, jumpAttempts: 0, hp: 10, maxHp: 60, damage: 5, speed: 160,
      radius: 18, alive: true, moveDir: 0, moveLeft: 0, moveSpent: 0, threat: 0, alertX: 0, alertTeam: null, alertAge: 0, fear: 0,
    });
    (engine as unknown as { blast: (x: number, y: number, d: number, r: number, t: number, s: number | null, e: 'explosion') => void })
      .blast(anchor.x + 400, anchor.y, 999, 60, 10, 0, 'explosion');
    expect(engine.events.find((e) => e.type === 'mobDeath')).toMatchObject({ sourceTeam: 0 });
  });

  test('a blast that stops just short of an enemy emits nearMiss for the nearest worm', () => {
    const engine = new GameEngine(config());
    const target = engine.teams[1].worms[0];
    const blastX = target.x;
    target.x += 82;
    (engine as unknown as { blast: (x: number, y: number, d: number, r: number, t: number, s: number | null, e: 'explosion') => void })
      .blast(blastX, target.y - 13, 30, 60, 40, 0, 'explosion');
    expect(engine.events.find((e) => e.type === 'nearMiss')).toMatchObject({ wormId: target.id, sourceTeam: 0 });
    expect(engine.events.some((e) => e.type === 'hurt' && e.wormId === target.id)).toBe(false);
  });

  test('picking up loot emits a loot event naming the worm', () => {
    const engine = new GameEngine(config());
    const picker = engine.teams[0].worms[0];
    engine.loot.push({ id: 77, x: picker.x, y: picker.y, vx: 0, vy: 0, kind: 'ammo', armed: false, fuse: 0, ammoGrant: 1 });
    (engine as unknown as { updateLoot: (dt: number) => void }).updateLoot(1 / 60);
    expect(engine.events.find((e) => e.type === 'loot')).toMatchObject({ wormId: picker.id });
  });

  test('a shotgun pellet that passes close emits nearMiss; a direct hit does not', () => {
    const setup = (offset: number) => {
      const engine = new GameEngine(config({ wormsPerTeam: 1, wind: 'off' }));
      engine.mobs.splice(0);
      const shooter = engine.teams[0].worms[0];
      const target = engine.teams[1].worms[0];
      const ground = engine.terrain.groundY(1500, 0, 2000) ?? 500;
      shooter.x = 1500;
      shooter.y = ground - 10;
      shooter.vx = 0;
      shooter.vy = 0;
      shooter.onGround = true;
      shooter.aimAngle = -0.1;
      target.x = 1560;
      target.y = shooter.y + offset;
      target.vx = 0;
      target.vy = 0;
      engine.activeTeam = 0;
      engine.activeWormId = shooter.id;
      engine.selectWeapon('shotgun');
      engine.fire();
      for (let i = 0; i < 40; i += 1) engine.update(1 / 60);
      return { engine, target };
    };
    const near = setup(-35);
    expect(near.engine.events.find((e) => e.type === 'nearMiss')).toMatchObject({ wormId: near.target.id, sourceTeam: 0 });
    expect(near.engine.events.some((e) => e.type === 'hurt' && e.wormId === near.target.id)).toBe(false);
    const direct = setup(-7);
    expect(direct.engine.events.some((e) => e.type === 'hurt' && e.wormId === direct.target.id)).toBe(true);
    expect(direct.engine.events.some((e) => e.type === 'nearMiss')).toBe(false);
  });

  test('fire events are stamped with the shooter, even when the weapon ends the turn', () => {
    const engine = new GameEngine(config());
    const shooter = engine.activeWormId;
    engine.fire();
    expect(engine.events.find((e) => e.type === 'fire')).toMatchObject({ wormId: shooter, teamId: 0, weapon: 'bazooka' });

    const medic = new GameEngine(config());
    const healer = medic.activeWormId;
    medic.selectWeapon('medkit');
    medic.fire();
    const utilityFire = medic.events.find((e) => e.type === 'fire');
    expect(utilityFire).toMatchObject({ wormId: healer, teamId: 0, weapon: 'medkit' });
    // finishTurn already advanced: only the stamped wormId names the healer.
    expect(medic.activeWormId).not.toBe(healer);
  });

  test('jump events carry the jumping worm', () => {
    const engine = new GameEngine(config());
    const jumper = engine.activeWormId;
    engine.jump(0);
    expect(engine.events.find((e) => e.type === 'jump')).toMatchObject({ wormId: jumper });
  });

  test('a mob starting to flee emits mobFear once, not on every flee order', () => {
    const engine = new GameEngine(config());
    const anchor = engine.teams[0].worms[0];
    const mob = {
      id: 55, x: anchor.x + 200, y: anchor.y, vy: 0, vx: 0, onGround: true, fallDistance: 0, launched: false, rotation: 0, spin: 0, jumpAttempts: 0, hp: 10, maxHp: 60, damage: 5, speed: 160,
      radius: 18, alive: true, moveDir: 0 as -1 | 0 | 1, moveLeft: 0, moveSpent: 0, threat: 1, alertX: anchor.x, alertTeam: 0, alertAge: 0, fear: 0,
    };
    engine.mobs.push(mob);
    const flee = (engine as unknown as { fleeIfScared: (m: typeof mob) => boolean }).fleeIfScared;
    expect(flee.call(engine, mob)).toBe(true);
    expect(flee.call(engine, mob)).toBe(true);
    const events = engine.events.filter((e) => e.type === 'mobFear');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ alertTeam: 0 });
  });

  test('an attack order interrupting a flee clears the flag so the next flee emits again', () => {
    const engine = new GameEngine(config());
    const anchor = engine.teams[0].worms[0];
    const mob = {
      id: 56, x: anchor.x + 30, y: anchor.y, vy: 0, vx: 0, onGround: true, fallDistance: 0, launched: false, rotation: 0, spin: 0, jumpAttempts: 0, hp: 10, maxHp: 60, damage: 5, speed: 160,
      radius: 18, alive: true, moveDir: 0 as -1 | 0 | 1, moveLeft: 0, moveSpent: 0, threat: 1, alertX: anchor.x, alertTeam: 0, alertAge: 0, fear: 0, fleeing: false,
    };
    engine.mobs.push(mob);
    const flee = (engine as unknown as { fleeIfScared: (m: typeof mob) => boolean }).fleeIfScared;
    const order = (engine as unknown as { orderMob: (m: typeof mob, t: unknown) => void }).orderMob;
    expect(flee.call(engine, mob)).toBe(true);
    expect(mob.fleeing).toBe(true);
    // Threat decayed below the flee threshold; the next order is a bite.
    order.call(engine, mob, { w: anchor, d: 20, visible: true, canAttack: true });
    expect(mob.moveLeft).toBe(0);
    expect(mob.fleeing).toBe(false);
    expect(flee.call(engine, mob)).toBe(true);
    expect(engine.events.filter((e) => e.type === 'mobFear')).toHaveLength(2);
  });
});
