import { afterEach, describe, expect, test, vi } from 'vitest';
import { SoundKit } from '../../src/game/audio';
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

describe('SoundKit.suspend', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('a running context is frozen without throwing', () => {
    let suspended = 0;
    vi.stubGlobal('window', {
      AudioContext: class {
        state = 'running';

        suspend(): Promise<void> {
          suspended += 1;
          return Promise.resolve();
        }

        resume(): Promise<void> {
          return Promise.resolve();
        }
      },
    });
    const kit = new SoundKit(true);
    kit.setEnabled(true);
    expect(() => kit.suspend()).not.toThrow();
    expect(suspended).toBe(1);
  });

  test('no context means nothing to freeze', () => {
    vi.stubGlobal('window', {
      AudioContext: class {
        constructor() {
          throw new Error('NotSupportedError');
        }
      },
    });
    expect(() => new SoundKit(true).suspend()).not.toThrow();
  });

  test('scheduled sources stop before the context freezes', () => {
    // Full event sequence: a suspend-first regression would read
    // ['suspend', 'stop:src', 'stop:osc'] and fail the order check below.
    const events: string[] = [];
    const chain = { connect: () => chain };
    const param = () => ({ setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {}, value: 0 });
    vi.stubGlobal('window', {
      AudioContext: class {
        state = 'running';
        sampleRate = 44100;
        currentTime = 0;
        destination = {};
        createGain(): unknown {
          return { gain: param(), connect: () => {} };
        }
        createOscillator(): unknown {
          return {
            type: '',
            frequency: param(),
            connect: () => chain,
            start: () => {},
            stop: (...args: unknown[]) => { if (args.length === 0) events.push('stop:osc'); },
            disconnect: () => {},
            onended: null,
          };
        }
        createBufferSource(): unknown {
          return {
            buffer: null,
            connect: () => chain,
            start: () => {},
            stop: (...args: unknown[]) => { if (args.length === 0) events.push('stop:src'); },
            disconnect: () => {},
            onended: null,
          };
        }
        createBiquadFilter(): unknown {
          return { type: '', frequency: param(), connect: () => chain };
        }
        createBuffer(): unknown {
          return { getChannelData: () => new Float32Array(10) };
        }
        suspend(): Promise<void> {
          events.push('suspend');
          return Promise.resolve();
        }
        resume(): Promise<void> {
          return Promise.resolve();
        }
      },
    });
    const kit = new SoundKit(true);
    kit.play('boom');
    expect(events).toHaveLength(0);
    expect(() => kit.suspend()).not.toThrow();
    // boom schedules one buffer source then one oscillator; both stop before the freeze.
    expect(events).toEqual(['stop:src', 'stop:osc', 'suspend']);
  });
});
