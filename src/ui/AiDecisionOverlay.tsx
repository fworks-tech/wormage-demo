/** Dev-only CPU decision readout. Rendered behind `?debug=1`; never part of the HUD. */
export interface AiDecision {
  kind: string;
  weapon: string;
  fireX: number;
  fireY: number;
  profile: string;
  mood: string;
}

interface LogEntry {
  category: string;
  data?: Record<string, unknown>;
}

/** Latest `ai.plan` entry, or null before the CPU's first plan. */
export function pickAiDecision(entries: ReadonlyArray<LogEntry>): AiDecision | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry || entry.category !== 'ai.plan' || !entry.data) continue;
    const { kind, weapon, fireX, fireY, profile, mood } = entry.data;
    if (typeof kind !== 'string' || typeof weapon !== 'string') continue;
    if (typeof fireX !== 'number' || typeof fireY !== 'number') continue;
    if (typeof profile !== 'string' || typeof mood !== 'string') continue;
    return { kind, weapon, fireX, fireY, profile, mood };
  }
  return null;
}

export function AiDecisionOverlay({ thinking, decision }: { thinking: boolean; decision: AiDecision | null }) {
  if (!decision && !thinking) return null;
  return (
    <div className="ai-debug-overlay" data-testid="ai-decision-overlay">
      <span className="mono">{thinking ? 'CPU thinking…' : 'CPU decided:'}</span>
      {decision && (
        <span className="mono">
          {decision.profile} {decision.kind} {decision.weapon} @({Math.round(decision.fireX)},{Math.round(decision.fireY)}) [{decision.mood}]
        </span>
      )}
    </div>
  );
}
