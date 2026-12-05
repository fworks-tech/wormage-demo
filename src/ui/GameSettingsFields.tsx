import { DIFFICULTY, TURN_SECONDS, TEAM_PALETTE, CPU_PROFILES, humanCountFor, randomTeamName, teamMixLabel } from '../game/config';
import { TEAM_COLOR_TOKENS } from '../game/palette';
import type { CSSProperties } from 'react';
import type { CpuProfile, Difficulty, GameSettings, LoadoutId, MapId, ModeId, WindSetting } from '../game/types';

interface GameSettingsFieldsProps {
  settings: GameSettings;
  onChange: (settings: GameSettings) => void;
}

/** Win conditions, as implemented: assassinate ends on the first worm falling. */
const MODE_BLURB: Record<ModeId, string> = {
  deathmatch: 'Wipe out every enemy worm.',
  assassinate: 'Kill an enemy leader — the first worm — to end the match at once. With 3+ teams standing, there may be no winner.',
  'sudden-death': 'Wipe out the enemy; all worms take damage from round 6.',
  fort: 'Wipe out the enemy.',
};

/** Match rules edited from the /demo Settings dialog. */
export function GameSettingsFields({ settings, onChange }: GameSettingsFieldsProps) {
  const update = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) =>
    onChange({ ...settings, [key]: value });

  return (
    <>
      <div className="option-row">
        <label htmlFor="humans">
          <span>Humans</span>
          <small>One plays vs CPU, two share one device.</small>
        </label>
        <select
          id="humans"
          value={humanCountFor({ ...settings, teamCount: settings.teamCount ?? 2 })}
          onChange={(e) => {
            const n = Number(e.target.value);
            onChange({ ...settings, humanCount: n, hotseat: n === 2 });
          }}
          data-testid="select-humans"
        >
          <option value={1}>1 (vs CPU)</option>
          <option value={2}>2 (shared device)</option>
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="team-count">
          <span>Teams</span>
          <small>Number of factions in the match (2-4).</small>
        </label>
        <select
          id="team-count"
          value={settings.teamCount ?? 2}
          onChange={(e) => {
            const n = Number(e.target.value);
            const names = (settings.teamNames ?? []).slice(0, n);
            while (names.length < n) names.push(TEAM_PALETTE[names.length]?.name ?? randomTeamName());
            onChange({ ...settings, teamCount: n, teamNames: names });
          }}
          data-testid="select-team-count"
        >
          {[2, 3, 4].map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <span className="mono" data-testid="team-mix">
          {teamMixLabel(humanCountFor({ ...settings, teamCount: settings.teamCount ?? 2 }), settings.teamCount ?? 2)}
        </span>
      </div>

      <div className="option-row">
        <label>
          <span>Team names</span>
          <small>Customise each faction. Dice rolls a random name.</small>
        </label>
        <div className="team-names" data-testid="team-names">
          {Array.from({ length: settings.teamCount ?? 2 }, (_, i) => {
            const name = (settings.teamNames ?? [])[i] ?? TEAM_PALETTE[i]?.name ?? '';
            const configured = (settings.teamColors ?? [])[i];
            const color = (TEAM_COLOR_TOKENS as readonly string[]).includes(configured)
              ? configured
              : TEAM_PALETTE[i]?.color ?? TEAM_COLOR_TOKENS[i];
            const humans = humanCountFor({ ...settings, teamCount: settings.teamCount ?? 2 });
            const profile = (settings.cpuProfiles ?? [])[i] ?? settings.cpuProfile ?? 'textbook';
            return (
              <div key={i} className="team-name-row">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    const names = [...(settings.teamNames ?? [])];
                    while (names.length <= i) names.push(TEAM_PALETTE[names.length]?.name ?? '');
                    names[i] = e.target.value;
                    update('teamNames', names);
                  }}
                  data-testid={`input-team-name-${i}`}
                />
                {i >= humans && (
                  <select
                    value={profile}
                    onChange={(e) => {
                      const profiles = [...(settings.cpuProfiles ?? [])];
                      while (profiles.length <= i) profiles.push(undefined);
                      profiles[i] = e.target.value as CpuProfile;
                      update('cpuProfiles', profiles);
                    }}
                    data-testid={`select-team-profile-${i}`}
                    aria-label={`Team ${i + 1} CPU style`}
                  >
                    {(Object.keys(CPU_PROFILES) as CpuProfile[]).map((key) => (
                      <option key={key} value={key}>{CPU_PROFILES[key].label}</option>
                    ))}
                  </select>
                )}
                <select
                  value={color}
                  onChange={(e) => {
                    const colors = [...(settings.teamColors ?? [])];
                    while (colors.length <= i) colors.push(TEAM_PALETTE[colors.length]?.color ?? TEAM_COLOR_TOKENS[colors.length]);
                    colors[i] = e.target.value;
                    update('teamColors', colors);
                  }}
                  data-testid={`select-team-color-${i}`}
                  aria-label={`Team ${i + 1} color`}
                >
                  {TEAM_COLOR_TOKENS.map((token, t) => (
                    <option key={token} value={token}>{TEAM_PALETTE[t]?.name ?? token}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    const names = [...(settings.teamNames ?? [])];
                    while (names.length <= i) names.push(TEAM_PALETTE[names.length]?.name ?? '');
                    names[i] = randomTeamName();
                    update('teamNames', names);
                  }}
                  data-testid={`btn-roll-team-name-${i}`}
                  aria-label="Roll random name"
                >
                  🎲
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="option-row">
        <label htmlFor="turn-seconds">
          <span>Turn timer</span>
          <small>Seconds per turn. Longer turns reward repositioning.</small>
        </label>
        <div className="range-field">
          <input
            id="turn-seconds"
            type="range"
            min={TURN_SECONDS.min}
            max={TURN_SECONDS.max}
            step={TURN_SECONDS.step}
            value={settings.turnSeconds}
            onChange={(e) => update('turnSeconds', Number(e.target.value))}
            data-testid="input-turn-seconds"
            style={
              {
                '--slider-fill': `${((settings.turnSeconds - TURN_SECONDS.min) / (TURN_SECONDS.max - TURN_SECONDS.min)) * 100}%`,
              } as CSSProperties
            }
          />
          <output className="mono">{settings.turnSeconds}s</output>
        </div>
      </div>

      <div className="option-row">
        <label htmlFor="wind">
          <span>Wind</span>
          <small>Gusts bend every arcing shot. Off for pure geometry.</small>
        </label>
        <select
          id="wind"
          value={settings.wind}
          onChange={(e) => update('wind', e.target.value as WindSetting)}
          data-testid="select-wind"
        >
          <option value="off">Off</option>
          <option value="light">Light</option>
          <option value="strong">Strong</option>
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="difficulty">
          <span>Enemy skill</span>
          <small>{DIFFICULTY[settings.difficulty].blurb}</small>
        </label>
        <select
          id="difficulty"
          value={settings.difficulty}
          onChange={(e) => update('difficulty', e.target.value as Difficulty)}
          data-testid="select-difficulty"
        >
          {(Object.keys(DIFFICULTY) as Difficulty[]).map((key) => (
            <option key={key} value={key}>
              {DIFFICULTY[key].label}
            </option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="cpu-profile">
          <span>CPU style</span>
          <small>{CPU_PROFILES[settings.cpuProfile ?? 'textbook'].blurb}</small>
        </label>
        <select
          id="cpu-profile"
          value={settings.cpuProfile ?? 'textbook'}
          onChange={(e) => update('cpuProfile', e.target.value as CpuProfile)}
          data-testid="select-cpu-profile"
        >
          {(Object.keys(CPU_PROFILES) as CpuProfile[]).map((key) => (
            <option key={key} value={key}>
              {CPU_PROFILES[key].label}
            </option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="map">
          <span>Map</span>
          <small>Terrain silhouette.</small>
        </label>
        <select
          id="map"
          value={settings.map ?? 'island'}
          onChange={(e) => update('map', e.target.value as MapId)}
          data-testid="select-map"
        >
          {(['island','mesa','canyon','desert','arctic'] as MapId[]).map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="mode">
          <span>Mode</span>
          <small data-testid="mode-blurb">{MODE_BLURB[settings.mode ?? 'deathmatch']}</small>
        </label>
        <select
          id="mode"
          value={settings.mode ?? 'deathmatch'}
          onChange={(e) => update('mode', e.target.value as ModeId)}
          data-testid="select-mode"
        >
          {(['deathmatch','assassinate','sudden-death','fort'] as ModeId[]).map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="loadout">
          <span>Loadout</span>
          <small>Starting ammo.</small>
        </label>
        <select
          id="loadout"
          value={settings.loadout ?? 'default'}
          onChange={(e) => update('loadout', e.target.value as LoadoutId)}
          data-testid="select-loadout"
        >
          {(['default','heavy','scout'] as LoadoutId[]).map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
      </div>

      <div className="option-row">
        <label htmlFor="sound">
          <span>Sound</span>
          <small>Synthesized effects. No audio files, no downloads.</small>
        </label>
        <label className="switch">
          <input
            id="sound"
            type="checkbox"
            checked={settings.sound}
            onChange={(e) => update('sound', e.target.checked)}
            data-testid="toggle-sound"
          />
          <span>{settings.sound ? 'On' : 'Off'}</span>
        </label>
      </div>

      <div className="option-row">
        <label htmlFor="hud-density">
          <span>HUD density</span>
          <small>Compact keeps your card, a thin enemy row and a kills badge. Applies instantly.</small>
        </label>
        <select
          id="hud-density"
          value={settings.hudDensity ?? 'compact'}
          onChange={(e) => update('hudDensity', e.target.value as GameSettings['hudDensity'])}
          data-testid="select-hud-density"
        >
          <option value="full">Full</option>
          <option value="compact">Compact</option>
          <option value="minimal">Minimal</option>
        </select>
      </div>
    </>
  );
}
