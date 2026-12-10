import { CPU_PROFILES, DIFFICULTY, TEAM_PALETTE, TURN_SECONDS, humanCountFor, teamMixLabel } from '../game/config';
import type { CpuProfile, Difficulty, GameSettings, LoadoutId, MapId, ModeId, WindSetting } from '../game/types';
import { MapThumb } from './MapThumb';
import { Segmented } from './Segmented';

interface MatchSetupFieldsProps {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
}

const MAPS: { value: MapId; label: string }[] = [
  { value: 'island', label: 'Island' },
  { value: 'mesa', label: 'Mesa' },
  { value: 'canyon', label: 'Canyon' },
  { value: 'desert', label: 'Desert' },
  { value: 'arctic', label: 'Arctic' },
];

const MODES: { value: ModeId; label: string; rule: string }[] = [
  { value: 'deathmatch', label: 'Deathmatch', rule: 'Wipe out every enemy worm.' },
  {
    value: 'assassinate',
    label: 'Assassinate',
    rule: 'The first worm to fall ends the match. With 3+ teams there may be no winner.',
  },
  { value: 'sudden-death', label: 'Sudden death', rule: 'All worms take damage from round 6.' },
  { value: 'fort', label: 'Fort', rule: 'Wipe out the enemy.' },
];

export function MatchSetupFields({ settings, onChange }: MatchSetupFieldsProps) {
  const update = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) =>
    onChange({ ...settings, [key]: value });

  const teamCount = settings.teamCount ?? 2;
  const humans = humanCountFor({ ...settings, teamCount });
  const mode = MODES.find((m) => m.value === (settings.mode ?? 'deathmatch')) ?? MODES[0];

  return (
    <div className="match-setup">
      {/* Primary choices: always visible */}
      <section className="setup-section" aria-labelledby="setup-opponent">
        <h3 id="setup-opponent">Opponent</h3>
        <Segmented
          name="humans"
          value={humans}
          options={[
            { value: 1, label: 'vs CPU', hint: 'You play against the computer.' },
            { value: 2, label: 'Shared device', hint: 'Two players take turns on this device.' },
          ]}
          onChange={(n) => onChange({ ...settings, humanCount: n, hotseat: n === 2 })}
        />
        <p className="muted small">{teamMixLabel(humans, teamCount)}</p>
      </section>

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
          onChange={(v) => update('difficulty', v)}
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
          onChange={(v) => update('cpuProfile', v)}
        />
        <p className="muted small">{CPU_PROFILES[settings.cpuProfile ?? 'textbook'].blurb}</p>
      </section>

      <section className="setup-section" aria-labelledby="setup-map">
        <h3 id="setup-map">Map</h3>
        <div className="map-grid" role="radiogroup" aria-label="map">
          {MAPS.map((map) => {
            const selected = (settings.map ?? 'island') === map.value;
            return (
              <button
                key={map.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`map-card${selected ? ' map-card-on' : ''}`}
                onClick={() => update('map', map.value)}
                data-testid={`seg-map-${map.value}`}
              >
                <MapThumb map={map.value} />
                <span>{map.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="setup-section" aria-labelledby="setup-mode">
        <h3 id="setup-mode">Mode</h3>
        <Segmented<ModeId>
          name="mode"
          value={mode.value}
          options={MODES.map((m) => ({ value: m.value, label: m.label, hint: m.rule }))}
          onChange={(v) => update('mode', v)}
        />
        <p className="muted small" data-testid="mode-rule">{mode.rule}</p>
      </section>

      {/* Advanced: collapsed by default */}
      <details className="setup-advanced">
        <summary>Advanced options</summary>

        <section className="setup-section">
          <h3>Teams</h3>
          <Segmented
            name="team-count"
            value={teamCount}
            options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))}
            onChange={(n) => {
              const names = (settings.teamNames ?? []).slice(0, n);
              onChange({ ...settings, teamCount: n, teamNames: names });
            }}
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
              onChange={(e) => update('turnSeconds', Number(e.target.value))}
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
            onChange={(v) => update('wind', v)}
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
            onChange={(v) => update('loadout', v)}
          />
        </section>

        <section className="setup-section">
          <h3>Team names</h3>
          <p className="muted small">Leave blank to use the default names.</p>
          <div className="team-names">
            {Array.from({ length: teamCount }, (_, i) => (
              <input
                key={i}
                type="text"
                maxLength={24}
                placeholder={TEAM_PALETTE[i]?.name ?? `Team ${i + 1}`}
                value={(settings.teamNames ?? [])[i] ?? ''}
                aria-label={`Team ${i + 1} name`}
                data-testid={`input-team-name-${i}`}
                onChange={(e) => {
                  const names = [...(settings.teamNames ?? [])];
                  while (names.length <= i) names.push('');
                  names[i] = e.target.value;
                  update('teamNames', names);
                }}
              />
            ))}
          </div>
        </section>
      </details>
    </div>
  );
}
