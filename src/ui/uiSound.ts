import { SoundKit } from '../game/audio';

let kit: SoundKit | null = null;

/** Decorative menu click, outside the simulation; silent when sound is off. */
export function playUiClick(enabled: boolean): void {
  if (!enabled) return;
  try {
    kit ??= new SoundKit(true);
    kit.play('click');
  } catch {
    // Audio is decoration: a blocked context must never block the click.
  }
}
