import { useState } from 'react';
import type { GameSettings } from '../game/types';
import { GeneralSettingsFields } from './GeneralSettingsFields';

interface SettingsDialogProps {
  settings: GameSettings;
  onSave: (settings: GameSettings) => void;
  onClose: () => void;
}

/** General preferences. Match rules live in the Deathmatch setup. */
export function SettingsDialog({ settings, onSave, onClose }: SettingsDialogProps) {
  const [draft, setDraft] = useState(settings);

  return (
    <div className="overlay-card settings-dialog" data-testid="settings-dialog">
      <p className="eyebrow">Options</p>
      <h2>Settings</h2>
      <p className="muted">These apply to every match.</p>

      <div className="setup-scroll">
        <GeneralSettingsFields settings={draft} onChange={setDraft} />
      </div>

      <div className="overlay-actions">
        <button
          type="button"
          className="primary-btn"
          data-testid="btn-save-settings"
          onClick={() => {
            onSave(draft);
            onClose();
          }}
        >
          Save
        </button>
        <button type="button" className="ghost-btn" data-testid="btn-close-settings" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
