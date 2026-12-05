import { useState } from 'react';
import { humanCountFor, teamMixLabel } from '../game/config';
import type { GameSettings } from '../game/types';
import { GameSettingsFields } from './GameSettingsFields';
import { playUiClick } from './uiSound';

interface DeathmatchDialogProps {
  settings: GameSettings;
  onSaveSettings: (settings: GameSettings) => void;
  onStart: () => void;
  onClose: () => void;
}

/** Last stop before the arena: this match's options, then fight. */
export function DeathmatchDialog({ settings, onSaveSettings, onStart, onClose }: DeathmatchDialogProps) {
  const [draft, setDraft] = useState(settings);

  return (
    <div className="overlay-card settings-dialog" data-testid="deathmatch-dialog">
      <p className="eyebrow">
        Deathmatch · {teamMixLabel(humanCountFor({ ...draft, teamCount: draft.teamCount ?? 2 }), draft.teamCount ?? 2)}
      </p>
      <h2>Deathmatch</h2>
      <p className="muted">Set up this match. Then fight.</p>
      <div className="dialog-form">
        <GameSettingsFields settings={draft} onChange={setDraft} />
      </div>
      <div className="overlay-actions">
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
        <button type="button" className="ghost-btn" data-testid="btn-close-deathmatch" onClick={() => { playUiClick(settings.sound); onClose(); }}>
          Back
        </button>
      </div>
    </div>
  );
}
