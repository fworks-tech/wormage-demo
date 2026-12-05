import { SoundKit } from '../game/audio';

let kit: SoundKit | null = null;

/** Single page-lifetime kit: menus and match share one AudioContext. */
export function sharedSoundKit(): SoundKit {
  kit ??= new SoundKit(true);
  return kit;
}

/** Decorative menu click, outside the simulation; silent when sound is off. */
export function playUiClick(enabled: boolean): void {
  if (!enabled) return;
  try {
    sharedSoundKit().play('click');
  } catch {
    // Audio is decoration: a blocked context must never block the click.
  }
}
