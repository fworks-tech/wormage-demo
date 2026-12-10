import { describe, expect, test } from 'vitest';
import { panForView } from '../../src/game/config';

describe('panForView', () => {
  test('centre of the viewport is silent centre', () => {
    expect(panForView(0, 800, 400)).toBe(0);
    expect(panForView(1000, 800, 1400)).toBe(0);
  });

  test('viewport edges are full left and right', () => {
    expect(panForView(0, 800, 0)).toBe(-1);
    expect(panForView(0, 800, 800)).toBe(1);
  });

  test('positions scale linearly and clamp outside the viewport', () => {
    expect(panForView(0, 800, 600)).toBeCloseTo(0.5);
    expect(panForView(0, 800, 200)).toBeCloseTo(-0.5);
    expect(panForView(0, 800, 5000)).toBe(1);
    expect(panForView(0, 800, -5000)).toBe(-1);
  });

  test('a zero-width viewport pans nowhere instead of dividing by zero', () => {
    expect(panForView(0, 0, 123)).toBe(0);
  });
});
