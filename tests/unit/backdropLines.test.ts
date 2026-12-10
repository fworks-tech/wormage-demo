import { expect, test } from 'vitest';
import type { MapId } from '../../src/game/types';
import { BACKDROP_LINES } from '../../src/ui/backdropLines';

const MAPS: MapId[] = ['island', 'mesa', 'canyon', 'desert', 'arctic', 'highlands'];

// The New Game subtitle narrates whichever biome the menu backdrop is
// showing (#457), so every backdrop theme needs a line and the island
// keeps the pre-existing copy verbatim.
test('every map has a backdrop subtitle line and island keeps its exact copy', () => {
  expect(Object.keys(BACKDROP_LINES).sort()).toEqual([...MAPS].sort());
  expect(BACKDROP_LINES.island).toBe('One island. Rival teams. Plenty of ways to miss spectacularly.');
  const lines = MAPS.map((map) => BACKDROP_LINES[map]);
  for (const line of lines) {
    expect(line.endsWith('Plenty of ways to miss spectacularly.')).toBe(true);
  }
  expect(new Set(lines).size).toBe(lines.length);
});
