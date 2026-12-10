import { HUD_DENSITIES } from '../game/config';
import type { GameSettings, HudDensity } from '../game/types';
import { Segmented } from './Segmented';

interface GeneralSettingsFieldsProps {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
}

/** App-wide preferences. Nothing here changes the rules of a match. */
export function GeneralSettingsFields({ settings, onChange }: GeneralSettingsFieldsProps) {
  const update = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) =>
    onChange({ ...settings, [key]: value });

  return (
    <div
      className="general-settings"
      onKeyDown={(event) => {
        // The H shortcut edits this draft; GameView leaves it alone while a
        // panel is open, so H never saves behind the dialog's back.
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key.toLowerCase() !== 'h' || event.repeat) return;
        event.preventDefault();
        const current = settings.hudDensity ?? 'minimal';
        update('hudDensity', HUD_DENSITIES[(HUD_DENSITIES.indexOf(current) + 1) % HUD_DENSITIES.length]);
      }}
    >
      <section className="setup-section" aria-labelledby="gen-audio">
        <h3 id="gen-audio">Sound</h3>
        <p className="muted small">Synthesized effects. No audio files are downloaded.</p>
        <Segmented<'on' | 'off'>
          name="sound"
          value={settings.sound ? 'on' : 'off'}
          options={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          onChange={(v) => update('sound', v === 'on')}
        />
      </section>

      <section className="setup-section" aria-labelledby="gen-hud">
        <h3 id="gen-hud">HUD density</h3>
        <p className="muted small">Applies immediately, including during a match. Press H to cycle it.</p>
        <Segmented<HudDensity>
          name="hud-density"
          value={settings.hudDensity ?? 'minimal'}
          options={[
            { value: 'full', label: 'Full' },
            { value: 'compact', label: 'Compact', hint: 'Your card, a thin enemy row and a kills badge.' },
            { value: 'minimal', label: 'Minimal', hint: 'A thin bar for your team and a kills badge. Enemies on tap.' },
          ]}
          onChange={(v) => update('hudDensity', v)}
        />
      </section>
    </div>
  );
}
