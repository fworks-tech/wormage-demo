import { describe, expect, test } from 'vitest';
import { soundForEvent } from '../../src/ui/eventSound';
import type { GameEvent } from '../../src/game/types';

describe('soundForEvent', () => {
  test('projectile weapons map to their fire sample, drops stay silent', () => {
    const fire = (weapon: 'bazooka' | 'grenade' | 'shotgun'): Extract<GameEvent, { type: 'fire' }> => ({
      type: 'fire', x: 100, y: 50, angle: 0.5, weapon, teamId: 0, wormId: 'w1',
    });
    expect(soundForEvent(fire('bazooka'))).toEqual({ sampleId: 'fire.bazooka', synthName: 'fire', x: 100 });
    expect(soundForEvent(fire('grenade'))).toEqual({ sampleId: 'fire.grenade', synthName: 'fire', x: 100 });
    expect(soundForEvent(fire('shotgun'))).toEqual({ sampleId: 'fire.shotgun', synthName: 'fire', x: 100 });
    // Placed at the worm's feet: no launch sound, as before samples existed.
    expect(soundForEvent({ ...fire('bazooka'), weapon: 'dynamite' })).toBeNull();
  });

  test('utility weapons fall back to the fire synth (no sample id exists)', () => {
    const event: GameEvent = { type: 'fire', x: 10, y: 20, angle: 0, weapon: 'medkit', teamId: 0, wormId: 'w1' };
    expect(soundForEvent(event)).toEqual({ sampleId: 'fire.medkit', synthName: 'fire', x: 10 });
  });

  test('explosions split big and small at the bazooka radius', () => {
    const explosion = (radius: number): GameEvent => ({ type: 'explosion', x: 200, y: 60, radius });
    expect(soundForEvent(explosion(78))?.sampleId).toBe('explosion.big');
    expect(soundForEvent(explosion(48))?.sampleId).toBe('explosion.big');
    expect(soundForEvent(explosion(47))?.sampleId).toBe('explosion.small');
    expect(soundForEvent(explosion(12))?.sampleId).toBe('explosion.small');
    expect(soundForEvent(explosion(48))).toEqual({ sampleId: 'explosion.big', synthName: 'boom', x: 200 });
  });

  test('mines keep their own sound, distinct from explosions', () => {
    expect(soundForEvent({ type: 'mineExplosion', x: 300, y: 70, radius: 40 })).toEqual({
      sampleId: 'mine.blast', synthName: 'mine', x: 300,
    });
  });

  test('hurt splits mob bites from worm damage', () => {
    const hurt = (source: 'mob' | 'weapon'): GameEvent => ({
      type: 'hurt', x: 150, y: 80, amount: 20, wormId: 'w2', source, sourceTeam: null, hp: 60,
    });
    expect(soundForEvent(hurt('mob'))).toEqual({ sampleId: 'mob.bite', synthName: 'bite', x: 150 });
    expect(soundForEvent(hurt('weapon'))).toEqual({ sampleId: 'worm.hurt', synthName: 'hurt', x: 150 });
  });

  test('death, splash, bounce and jump map to their worm/environment samples', () => {
    expect(soundForEvent({ type: 'death', x: 1, y: 2, color: '--team-a', wormId: 'w1', sourceTeam: 0, cause: 'weapon' }))
      .toEqual({ sampleId: 'worm.death', synthName: 'death', x: 1 });
    expect(soundForEvent({ type: 'splash', x: 3, y: 4 })).toEqual({ sampleId: 'water.splash', synthName: 'splash', x: 3 });
    expect(soundForEvent({ type: 'bounce', x: 5, y: 6 })).toEqual({ sampleId: 'impact.bounce', synthName: 'bounce', x: 5 });
    expect(soundForEvent({ type: 'jump', x: 7, y: 8, wormId: 'w1' })).toEqual({ sampleId: 'worm.jump', synthName: 'jump', x: 7 });
  });

  test('turn and gameover have no world position to pan', () => {
    expect(soundForEvent({ type: 'turn', teamId: 1, wormId: 'w2' })).toEqual({ sampleId: 'ui.turn', synthName: 'turn' });
    expect(soundForEvent({ type: 'gameover', winnerTeamId: 0 })).toEqual({ sampleId: 'ui.victory', synthName: 'victory' });
    expect(soundForEvent({ type: 'gameover', winnerTeamId: 1 })).toEqual({ sampleId: 'worm.death', synthName: 'death' });
    expect(soundForEvent({ type: 'gameover', winnerTeamId: null })).toEqual({ sampleId: 'worm.death', synthName: 'death' });
  });

  test('events without a sound cue stay silent', () => {
    expect(soundForEvent({ type: 'loot', x: 1, y: 2, wormId: 'w1' })).toBeNull();
    expect(soundForEvent({ type: 'rope', x: 1, y: 2, wormId: 'w1' })).toBeNull();
    expect(soundForEvent({ type: 'shotgun', x: 1, y: 2, angle: 0 })).toBeNull();
    expect(soundForEvent({ type: 'impact', x: 1, y: 2 })).toBeNull();
  });
});
