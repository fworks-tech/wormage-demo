import { afterEach, describe, expect, test, vi } from 'vitest';
import { playUiClick, sharedSoundKit } from '../../src/ui/uiSound';

describe('playUiClick', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('a throwing AudioContext never blocks the click', () => {
    vi.stubGlobal('window', {
      AudioContext: class {
        constructor() {
          throw new Error('NotSupportedError');
        }
      },
    });
    expect(() => playUiClick(true)).not.toThrow();
  });

  test('a muted player never touches audio', () => {
    expect(() => playUiClick(false)).not.toThrow();
  });

  test('setEnabled survives a throwing AudioContext', () => {
    vi.stubGlobal('window', {
      AudioContext: class {
        constructor() {
          throw new Error('NotSupportedError');
        }
      },
    });
    expect(() => sharedSoundKit().setEnabled(true)).not.toThrow();
  });

  test('a click with sound on re-enables a muted kit', () => {
    const MutedCtor = class {
      resume(): Promise<void> {
        return Promise.resolve();
      }

      get state(): string {
        return 'running';
      }

      get currentTime(): number {
        return 0;
      }

      createGain(): unknown {
        return null;
      }

      get destination(): unknown {
        return null;
      }
    };
    vi.stubGlobal('window', { AudioContext: MutedCtor });
    const kit = sharedSoundKit();
    kit.setEnabled(false);
    playUiClick(true);
    expect(kit.enabled).toBe(true);
    kit.setEnabled(false);
  });
});
