import type { EndReason } from '../game/types';
import type { SessionResult } from '../types';

export type ResultOutcome = 'win' | 'loss' | 'draw';

const REASON_COPY: Record<EndReason, string> = {
  wipeout: 'Enemy team wiped out',
  surrender: 'You called the retreat',
  time: 'Clock ran out',
};

/**
 * Assassinate ends the moment any leader falls, winner or not, so the copy
 * must name whose leader died. A defeat wipeout must never claim the enemy
 * was wiped out while they are standing on the field.
 */
export function reasonCopy(
  endReason: EndReason,
  mode?: SessionResult['config']['mode'],
  outcome: ResultOutcome = 'win',
): string {
  if (endReason === 'wipeout' && mode === 'assassinate') {
    if (outcome === 'loss') return 'Your leader was eliminated';
    if (outcome === 'draw') return 'A leader fell';
    return 'Enemy leader eliminated';
  }
  if (endReason === 'wipeout' && outcome === 'loss') return 'Your team was wiped out';
  if (endReason === 'wipeout' && outcome === 'draw') return 'No team left standing';
  return REASON_COPY[endReason] ?? endReason;
}
