import { useRef, useState } from 'react';
import { TEAM_PALETTE, humanCountFor, randomTeamName, teamMixLabel } from '../game/config';
import type { GameSettings } from '../game/types';
import type { Bindings } from '../state/bindings';
import { ControlsDialog } from './ControlsDialog';
import { MenuBackdrop } from './MenuBackdrop';
import { SettingsDialog } from './SettingsDialog';
import { StageSelect } from './StageSelect';
import { OnlineMatchDialog } from './OnlineMatchDialog';
import { useDialogFocus } from './useDialogFocus';

type MenuPanel = 'settings' | 'controls' | 'stages' | 'online' | null;

interface NewGameMenuProps {
  onStart: () => void;
  settings: GameSettings;
  onSaveSettings: (settings: GameSettings) => void;
  bindings: Bindings;
  onSaveBindings: (bindings: Bindings) => void;
  player: import('../state/storage').PlayerIdentity;
  onStartOnline?: (code: string, playerIndex: number) => void;
}

/** Landing dialog for /demo: the game is one click away, the project page one link away. */
export function NewGameMenu({ onStart, settings, onSaveSettings, bindings, onSaveBindings, player, onStartOnline }: NewGameMenuProps) {
  // The single-file build has no routes, so /project would leave the app.
  const hasRoutes = import.meta.env.MODE !== 'single';
  const [panel, setPanel] = useState<MenuPanel>(null);
  // The card unmounts while a panel is open; its button takes focus back afterwards.
  const lastPanel = useRef<MenuPanel>(null);
  if (panel) lastPanel.current = panel;
  const dialogRef = useDialogFocus<HTMLDivElement>(true, panel ?? 'root');

  return (
    <div className="menu-shell">
      <MenuBackdrop />
      <div
        ref={dialogRef}
        className="overlay"
        role="dialog"
        aria-modal="true"
        aria-label={panel === 'settings' ? 'Settings' : panel === 'controls' ? 'Controls' : panel === 'online' ? 'Online match' : 'New game'}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && panel) {
            event.preventDefault();
            setPanel(null);
          }
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && panel) setPanel(null);
        }}
      >
        {panel === 'settings' ? (
          <SettingsDialog settings={settings} onSave={onSaveSettings} onClose={() => setPanel(null)} />
        ) : panel === 'stages' ? (
          <StageSelect settings={settings} onSaveSettings={onSaveSettings} onStart={onStart} onClose={() => setPanel(null)} />
        ) : panel === 'controls' ? (
          <ControlsDialog bindings={bindings} onSave={onSaveBindings} onClose={() => setPanel(null)} />
        ) : panel === 'online' ? (
          <OnlineMatchDialog player={player} settings={settings} onClose={() => setPanel(null)} onStart={onStartOnline} />
        ) : (
          <div className="overlay-card">
            <p className="eyebrow">
              Turn-based artillery · {teamMixLabel(humanCountFor({ ...settings, teamCount: settings.teamCount ?? 2 }), settings.teamCount ?? 2)}
            </p>
            <h2>New game</h2>
            <p className="muted">One island. Rival teams. Plenty of ways to miss spectacularly.</p>
            <div className="option-row">
              <label htmlFor="team-count-quick">
                <span>Teams</span>
                <small>Number of factions in the match (2-4).</small>
              </label>
              <select
                id="team-count-quick"
                value={settings.teamCount ?? 2}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  const names = (settings.teamNames ?? []).slice(0, n);
                  while (names.length < n) names.push(TEAM_PALETTE[names.length]?.name ?? randomTeamName());
                  onSaveSettings({ ...settings, teamCount: n, teamNames: names });
                }}
                data-testid="select-team-count-quick"
              >
                {[2, 3, 4].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </div>
            <div className="overlay-actions">
              <button type="button" className="primary-btn" onClick={onStart} data-testid="btn-play">
                Start Game
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPanel('controls')}
                data-testid="btn-controls"
                autoFocus={lastPanel.current === 'controls'}
              >
                Controls
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPanel('settings')}
                data-testid="btn-settings"
                autoFocus={lastPanel.current === 'settings'}
              >
                Settings
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPanel('stages')}
                data-testid="btn-stages"
              >
                Stages
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setPanel('online')}
                data-testid="btn-online"
              >
                Online match
              </button>
              {hasRoutes && (
                <a className="ghost-btn" href="/project" data-testid="btn-project">
                  See Project
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
