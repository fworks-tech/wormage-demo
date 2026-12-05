import { expect, test } from 'vitest';
import { reasonCopy } from '../../src/ui/resultLines';

test('a leader kill never claims a wipeout', () => {
  expect(reasonCopy('wipeout', 'assassinate')).toBe('Enemy leader eliminated');
});

test('a lost leader names your side, not the enemy', () => {
  expect(reasonCopy('wipeout', 'assassinate', 'loss')).toBe('Your leader was eliminated');
  expect(reasonCopy('wipeout', 'assassinate', 'draw')).toBe('A leader fell');
  expect(reasonCopy('wipeout', 'assassinate', 'win')).toBe('Enemy leader eliminated');
});

test('a defeat never claims the enemy was wiped out', () => {
  expect(reasonCopy('wipeout', 'deathmatch', 'loss')).toBe('Your team was wiped out');
  expect(reasonCopy('wipeout', 'deathmatch', 'draw')).toBe('No team left standing');
  expect(reasonCopy('wipeout', 'deathmatch', 'win')).toBe('Enemy team wiped out');
});

test('every other reason reads unchanged', () => {
  expect(reasonCopy('wipeout', undefined)).toBe('Enemy team wiped out');
  expect(reasonCopy('wipeout', 'deathmatch')).toBe('Enemy team wiped out');
  expect(reasonCopy('surrender', 'assassinate')).toBe('You called the retreat');
  expect(reasonCopy('surrender', 'assassinate', 'loss')).toBe('You called the retreat');
  expect(reasonCopy('time', 'sudden-death')).toBe('Clock ran out');
});
