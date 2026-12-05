import type { EndReason } from '../game/types';
import type { SessionResult } from '../types';

const REASON_COPY: Record<EndReason, string> = {
  wipeout: 'Enemy team wiped out',
  surrender: 'You called the retreat',
  time: 'Clock ran out',
};

/**
 * Leader kills end assassinate matches with survivors standing: say so instead
 * of claiming a wipeout. Every other reason reads unchanged.
 */
export function reasonCopy(endReason: EndReason, mode?: SessionResult['config']['mode']): string {
  if (endReason === 'wipeout' && mode === 'assassinate') return 'Enemy leader eliminated';
  return REASON_COPY[endReason] ?? endReason;
}
