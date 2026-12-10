import { useState } from 'react';
import type { GameSettings } from '../game/types';
import { MatchSetupFields, MAPS, MODES } from './MatchSetupFields';
import { playUiClick } from './uiSound';

interface DeathmatchDialogProps {
  settings: GameSettings;
  onSaveSettings: (settings: GameSettings) => void;
  onStart: () => void;
  onClose: () => void;
}

/** Rules for this match. Saved automatically, so the next match starts from the same choices. */
export function DeathmatchDialog({ settings, onSaveSettings, onStart, onClose }: DeathmatchDialogProps) {
  const [draft, setDraft] = useState(settings);
  // Live summary of the draft being edited (#468): mode and map change as
  // the player picks them; the roster already appears under Opponent below.
  const modeLabel = MODES.find((m) => m.value === (draft.mode ?? 'deathmatch'))?.label ?? 'Deathmatch';
  const mapLabel = MAPS.find((m) => m.value === (draft.map ?? 'island'))?.label ?? 'Island';

  return (
    <div className="overlay-card deathmatch-dialog" data-testid="deathmatch-dialog">
      <p className="eyebrow">
        {modeLabel} · {mapLabel}
      </p>
      <h2>Set up your match</h2>

      <div className="setup-scroll">
        <MatchSetupFields settings={draft} onChange={setDraft} />
      </div>

      <div className="overlay-actions sticky-actions">
        <button
          type="button"
          className="primary-btn"
          data-testid="btn-start-match"
          onClick={() => {
            playUiClick(draft.sound);
            onSaveSettings(draft);
            onStart();
          }}
        >
          Start match
        </button>
        <button
          type="button"
          className="ghost-btn"
          data-testid="btn-close-deathmatch"
          onClick={() => {
            playUiClick(settings.sound);
            onClose();
          }}
        >
          Back
        </button>
      </div>
    </div>
  );
}
