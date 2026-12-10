import { useRef, useState } from 'react';
import { humanCountFor, teamMixLabel } from '../game/config';
import type { GameSettings, MapId } from '../game/types';
import type { Bindings } from '../state/bindings';
import { BACKDROP_LINES } from './backdropLines';
import { ControlsDialog } from './ControlsDialog';
import { DeathmatchDialog } from './DeathmatchDialog';
import { MenuBackdrop } from './MenuBackdrop';
import { SettingsDialog } from './SettingsDialog';
import { StageSelect } from './StageSelect';
import { OnlineMatchDialog } from './OnlineMatchDialog';
import { useDialogFocus } from './useDialogFocus';
import { playUiClick } from './uiSound';

type MenuPanel = 'settings' | 'controls' | 'stages' | 'online' | 'deathmatch' | null;

const PANEL_LABELS: Record<Exclude<MenuPanel, null>, string> = {
  settings: 'Options',
  controls: 'Controls',
  stages: 'New game',
  online: 'Online match',
  deathmatch: 'Deathmatch setup',
};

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
  // The subtitle narrates the biome behind the card (#457); the backdrop
  // effect reports each new scene, island until the first report lands.
  const [backdropMap, setBackdropMap] = useState<MapId>('island');

  return (
    <div className="menu-shell">
      <MenuBackdrop onThemeChange={setBackdropMap} />
      <div
        ref={dialogRef}
        className="overlay"
        role="dialog"
        aria-modal="true"
        aria-label={panel ? PANEL_LABELS[panel] : 'New game'}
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
        ) : panel === 'deathmatch' ? (
          <DeathmatchDialog
            settings={settings}
            onSaveSettings={onSaveSettings}
            onStart={onStart}
            onClose={() => setPanel(null)}
          />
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
            <p className="muted">{BACKDROP_LINES[backdropMap]}</p>
            <div className="overlay-actions">
              <button type="button" className="primary-btn" onClick={() => { playUiClick(settings.sound); setPanel('deathmatch'); }} data-testid="btn-play">
                Deathmatch
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => { playUiClick(settings.sound); setPanel('controls'); }}
                data-testid="btn-controls"
                autoFocus={lastPanel.current === 'controls'}
              >
                Controls
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => { playUiClick(settings.sound); setPanel('settings'); }}
                data-testid="btn-settings"
                autoFocus={lastPanel.current === 'settings'}
              >
                Options
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => { playUiClick(settings.sound); setPanel('stages'); }}
                data-testid="btn-stages"
              >
                Stages
              </button>
              <button
                type="button"
                className="ghost-btn"
                onClick={() => { playUiClick(settings.sound); setPanel('online'); }}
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
