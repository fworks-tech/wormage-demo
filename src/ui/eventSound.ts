import { WEAPONS } from '../game/config';
import type { SfxName } from '../game/audio';
import type { GameEvent } from '../game/types';

export interface EventSound {
  sampleId: string;
  synthName: SfxName;
  /** World X for panning; absent on events that carry no position. */
  x?: number;
}

/**
 * Maps a simulation event to the sample/synth pair that voices it.
 * Null means no sound cue: drop weapons are placed at the worm's feet
 * (no launch sound, as before samples existed).
 */
export function soundForEvent(event: GameEvent): EventSound | null {
  switch (event.type) {
    case 'fire':
      return WEAPONS[event.weapon].kind === 'drop'
        ? null
        : { sampleId: `fire.${event.weapon}`, synthName: 'fire', x: event.x };
    case 'explosion':
      // 48 is the bazooka radius: bazooka/grenade/dynamite read big, shotgun pellets small.
      return { sampleId: event.radius >= 48 ? 'explosion.big' : 'explosion.small', synthName: 'boom', x: event.x };
    case 'mineExplosion':
      return { sampleId: 'mine.blast', synthName: 'mine', x: event.x };
    case 'hurt':
      return event.source === 'mob'
        ? { sampleId: 'mob.bite', synthName: 'bite', x: event.x }
        : { sampleId: 'worm.hurt', synthName: 'hurt', x: event.x };
    case 'death':
      return { sampleId: 'worm.death', synthName: 'death', x: event.x };
    case 'splash':
      return { sampleId: 'water.splash', synthName: 'splash', x: event.x };
    case 'bounce':
      return { sampleId: 'impact.bounce', synthName: 'bounce', x: event.x };
    case 'jump':
      return { sampleId: 'worm.jump', synthName: 'jump', x: event.x };
    case 'turn':
      return { sampleId: 'ui.turn', synthName: 'turn' };
    case 'gameover':
      return event.winnerTeamId === 0
        ? { sampleId: 'ui.victory', synthName: 'victory' }
        : { sampleId: 'worm.death', synthName: 'death' };
    default:
      return null;
  }
}
