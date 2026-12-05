import { expect, test } from 'vitest';
import { reasonCopy } from '../../src/ui/resultLines';

test('a leader kill never claims a wipeout', () => {
  expect(reasonCopy('wipeout', 'assassinate')).toBe('Enemy leader eliminated');
});

test('every other reason reads unchanged', () => {
  expect(reasonCopy('wipeout', 'deathmatch')).toBe('Enemy team wiped out');
  expect(reasonCopy('wipeout', undefined)).toBe('Enemy team wiped out');
  expect(reasonCopy('surrender', 'assassinate')).toBe('You called the retreat');
  expect(reasonCopy('time', 'sudden-death')).toBe('Clock ran out');
});
