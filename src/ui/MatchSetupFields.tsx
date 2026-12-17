import { CPU_PROFILES, DIFFICULTY, TEAM_PALETTE, TURN_SECONDS, humanCountFor, teamMixLabel } from '../game/config';
import type { CpuProfile, Difficulty, GameSettings, LoadoutId, MapId, ModeId, WindSetting } from '../game/types';
import { MapThumb } from './MapThumb';
import { Segmented, nextRadioValue } from './Segmented';

interface SectionProps {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
}

export const MAPS: { value: MapId; label: string }[] = [
  { value: 'island', label: 'Island' },
  { value: 'mesa', label: 'Mesa' },
  { value: 'canyon', label: 'Canyon' },
  { value: 'desert', label: 'Desert' },
  { value: 'arctic', label: 'Arctic' },
  { value: 'highlands', label: 'Highlands' },
];

export const MODES: { value: ModeId; label: string; rule: string }[] = [
  { value: 'deathmatch', label: 'Deathmatch', rule: 'Wipe out every enemy worm.' },
  {
    value: 'assassinate',
    label: 'Assassinate',
    rule: "Kill an enemy leader - the team's first worm - and the match ends at once. With 3+ teams there may be no winner.",
  },
  { value: 'sudden-death', label: 'Sudden death', rule: 'All worms take damage from round 6.' },
  { value: 'fort', label: 'Fort', rule: 'Wipe out the enemy.' },
];

function CpuFields({ settings, onChange }: SectionProps) {
  return (
    <>
      <section className="setup-section" aria-labelledby="setup-difficulty">
        <h3 id="setup-difficulty">CPU difficulty</h3>
        <Segmented<Difficulty>
          name="difficulty"
          value={settings.difficulty}
          options={(Object.keys(DIFFICULTY) as Difficulty[]).map((key) => ({
            value: key,
            label: DIFFICULTY[key].label,
            hint: DIFFICULTY[key].blurb,
          }))}
          onChange={(value) => onChange({ ...settings, difficulty: value })}
        />
        <p className="muted small">{DIFFICULTY[settings.difficulty].blurb}</p>
      </section>

      <section className="setup-section" aria-labelledby="setup-style">
        <h3 id="setup-style">CPU style</h3>
        <Segmented<CpuProfile>
          name="cpu-style"
          value={settings.cpuProfile ?? 'textbook'}
          options={(Object.keys(CPU_PROFILES) as CpuProfile[]).map((key) => ({
            value: key,
            label: CPU_PROFILES[key].label,
            hint: CPU_PROFILES[key].blurb,
          }))}
          onChange={(value) => {
            // Re-picking the shown style is not a reset; per-team overrides have their own button.
            if (value === (settings.cpuProfile ?? 'textbook')) return;
            onChange({ ...settings, cpuProfile: value, cpuProfiles: undefined });
          }}
        />
        <p className="muted small">{CPU_PROFILES[settings.cpuProfile ?? 'textbook'].blurb}</p>
      </section>
    </>
  );
}

function MapPicker({ map, onPick }: { map: MapId; onPick: (map: MapId) => void }) {
  const values = MAPS.map((entry) => entry.value);
  return (
    <section className="setup-section setup-span" aria-labelledby="setup-map">
      <h3 id="setup-map">Map</h3>
      <div
        className="map-grid"
        role="radiogroup"
        aria-label="map"
        onKeyDown={(event) => {
          const next = nextRadioValue(event, values, map);
          if (next === null) return;
          onPick(next);
          (event.currentTarget.children[values.indexOf(next)] as HTMLElement | undefined)?.focus();
        }}
      >
        {MAPS.map((entry) => {
          const isSelected = map === entry.value;
          return (
            <button
              key={entry.value}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              className={`map-card${isSelected ? ' map-card-on' : ''}`}
              onClick={() => onPick(entry.value)}
              data-testid={`seg-map-${entry.value}`}
            >
              <MapThumb map={entry.value} />
              <span>{entry.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function TeamRows({ settings, onChange, effectiveAction }: SectionProps & { effectiveAction: boolean }) {
  const teamCount = settings.teamCount ?? 2;
  const humans = humanCountFor({ ...settings, teamCount });
  const globalProfile = settings.cpuProfile ?? 'textbook';
  const overrides = settings.cpuProfiles ?? [];

  return (
    <div className="team-names">
      {Array.from({ length: teamCount }, (_, i) => {
        // The engine applies per-team styles ahead of the match default; a
        // retained override stays visible so the shown style is the one that plays.
        const override = i >= humans ? overrides[i] : undefined;
        return (
          <div key={i} className="team-name-row">
            <input
              type="text"
              maxLength={24}
              placeholder={TEAM_PALETTE[i]?.name ?? `Team ${i + 1}`}
              value={(settings.teamNames ?? [])[i] ?? ''}
              aria-label={`Team ${i + 1} name`}
              data-testid={`input-team-name-${i}`}
              onChange={(event) => {
                const next = [...(settings.teamNames ?? [])];
                while (next.length <= i) next.push('');
                next[i] = event.target.value;
                onChange({ ...settings, teamNames: next });
              }}
            />
            {!effectiveAction && override && (
              <button
                type="button"
                className="ghost-btn"
                title={`Team ${i + 1} runs ${CPU_PROFILES[override].label} instead of ${CPU_PROFILES[globalProfile].label}`}
                onClick={() => {
                  const next = [...overrides];
                  next[i] = undefined;
                  onChange({ ...settings, cpuProfiles: next });
                }}
                data-testid={`btn-reset-team-profile-${i}`}
              >
                {CPU_PROFILES[override].label} · reset
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function MatchAdvancedFields({ settings, onChange, effectiveAction }: SectionProps & { effectiveAction: boolean }) {
  const teamCount = settings.teamCount ?? 2;
  return (
    <details className="setup-advanced">
      <summary>Advanced options</summary>

      <section className="setup-section">
        <h3>Teams</h3>
        <Segmented
          name="team-count"
          value={teamCount}
          options={[2, 3, 4].map((count) => ({ value: count, label: String(count) }))}
          onChange={(count) => onChange({ ...settings, teamCount: count, teamNames: (settings.teamNames ?? []).slice(0, count) })}
        />
      </section>

      <section className="setup-section">
        <h3>Turn timer</h3>
        <div className="range-field">
          <input
            type="range"
            min={TURN_SECONDS.min}
            max={TURN_SECONDS.max}
            step={TURN_SECONDS.step}
            value={settings.turnSeconds}
            onChange={(event) => onChange({ ...settings, turnSeconds: Number(event.target.value) })}
            data-testid="input-turn-seconds"
            aria-label="Turn timer in seconds"
          />
          <output className="mono">{settings.turnSeconds}s</output>
        </div>
      </section>

      <section className="setup-section">
        <h3>Wind</h3>
        <Segmented<WindSetting>
          name="wind"
          value={settings.wind}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'light', label: 'Light' },
            { value: 'strong', label: 'Strong' },
          ]}
          onChange={(value) => onChange({ ...settings, wind: value })}
        />
      </section>

      <section className="setup-section">
        <h3>Starting loadout</h3>
        <Segmented<LoadoutId>
          name="loadout"
          value={settings.loadout ?? 'default'}
          options={[
            { value: 'default', label: 'Default' },
            { value: 'heavy', label: 'Heavy' },
            { value: 'scout', label: 'Scout' },
          ]}
          onChange={(value) => onChange({ ...settings, loadout: value })}
        />
      </section>

      <section className="setup-section">
        <h3>Team names</h3>
        <p className="muted small">Leave blank to use the default names.</p>
        <TeamRows settings={settings} onChange={onChange} effectiveAction={effectiveAction} />
      </section>
    </details>
  );
}

export function MatchSetupFields({ settings, onChange }: SectionProps) {
  const teamCount = settings.teamCount ?? 2;
  const humans = humanCountFor({ ...settings, teamCount });
  const mode = MODES.find((entry) => entry.value === (settings.mode ?? 'deathmatch')) ?? MODES[0];
  // Action is desktop-first (#510): hide the entry on coarse pointers instead
  // of shipping half-broken touch controls for the mode.
  const coarsePointer =
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const actionAvailable = !coarsePointer;
  // The match only actually runs Action when available (GameView forces Duel
  // on coarse pointers); gate profile/opponent controls on that, not the
  // stored flag, so saved profiles stay visible/editable on touch devices.
  const effectiveAction = settings.actionMode === true && actionAvailable;

  return (
    <div className="match-setup">
      {/* Primary choices: always visible */}
      <section className="setup-section" aria-labelledby="setup-opponent">
        <h3 id="setup-opponent">Opponent</h3>
        {effectiveAction ? (
          <p className="muted small" data-testid="action-opponent-note">
            Action is single-player vs CPU opponents.
          </p>
        ) : (
          <>
            <Segmented
              name="humans"
              value={humans}
              options={[
                { value: 1, label: 'vs CPU', hint: 'You play against the computer.' },
                { value: 2, label: 'Shared device', hint: 'Two players take turns on this device.' },
              ]}
              onChange={(count) => onChange({ ...settings, humanCount: count, hotseat: count === 2 })}
            />
            <p className="muted small">{teamMixLabel(humans, teamCount)}</p>
          </>
        )}
      </section>

      {/* In action mode the opponent is always the CPU and
          the player controls one worm: hide difficulty/profiles and lock the
          opponent picker to vs CPU (#510). */}
      {!effectiveAction && humans < teamCount && <CpuFields settings={settings} onChange={onChange} />}
      {effectiveAction && (
        <section className="setup-section" aria-labelledby="setup-cpu-style">
          <h3 id="setup-cpu-style">CPU</h3>
          <p className="muted small" data-testid="action-cpu-note">
            Real-time CPU opponents, no difficulty setting. You control a single worm.
          </p>
        </section>
      )}

      {(actionAvailable || settings.actionMode) && (
        <section className="setup-section" aria-labelledby="setup-style-game">
          <h3 id="setup-style-game">Game style</h3>
          <Segmented<'duel' | 'action'>
            name="game-style"
            value={effectiveAction ? 'action' : 'duel'}
            options={[
              { value: 'duel', label: 'Duel', hint: 'Turn-based artillery duel.' },
              ...(actionAvailable ? [{ value: 'action', label: 'Action', hint: 'Real-time action: one worm vs CPU opponents.' } as const] : []),
            ]}
            onChange={(value) => onChange(value === 'action' ? { ...settings, actionMode: true, hotseat: false, humanCount: 1 } : { ...settings, actionMode: false })}
          />
          <p className="muted small" data-testid="game-style-note">
            {effectiveAction ? 'Action selected — real-time play, one worm against CPU opponents.' : 'Turn-based duel.'}
          </p>
        </section>
      )}

      <section className="setup-section" aria-labelledby="setup-mode">
        <h3 id="setup-mode">Mode</h3>
        <Segmented<ModeId>
          name="mode"
          value={mode.value}
          options={MODES.map((entry) => ({ value: entry.value, label: entry.label, hint: entry.rule }))}
          onChange={(value) => onChange({ ...settings, mode: value })}
        />
        <p className="muted small" data-testid="mode-rule">{mode.rule}</p>
      </section>

      <MapPicker map={settings.map ?? 'island'} onPick={(map) => onChange({ ...settings, map })} />

      <MatchAdvancedFields settings={settings} onChange={onChange} effectiveAction={effectiveAction} />
    </div>
  );
}
