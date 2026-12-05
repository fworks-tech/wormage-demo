import { afterEach, describe, expect, test, vi } from 'vitest';
import { playUiClick } from '../../src/ui/uiSound';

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
});
