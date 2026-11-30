import { expect, test } from 'vitest';
import { WEAPON_ORDER } from '../../src/content/weapons';
import { ART } from '../../src/ui/WeaponIcon';

// Every shortcut-bar slot (issue #349) must resolve to icon art, never null.
test('every inventory item and the rope have shortcut-bar icon art', () => {
  expect(Object.keys(ART).sort()).toEqual([...WEAPON_ORDER, 'rope'].sort());
  for (const art of Object.values(ART)) {
    expect(art).not.toBeNull();
    expect(art).not.toBeUndefined();
  }
});
