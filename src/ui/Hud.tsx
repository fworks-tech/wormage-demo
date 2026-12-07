import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { RETREAT_SECONDS, WEAPONS, WEAPON_ORDER, windLabel, windTier } from '../game/config';
import type { GameSnapshot, HudDensity, WeaponId } from '../game/types';
import { readCssColor } from '../game/canvasPalette';
import { GAMEPLAY_COLOR_TOKENS } from '../game/palette';
import { aliveCounts, killCount, otherHudTeams, pickHudTeams, teamDisplayLabel, teamHpPercent } from './hudTeams';
import { WeaponIcon } from './WeaponIcon';

interface HudProps {
  snapshot: GameSnapshot;
  paused: boolean;
  /** Presentation-only density; the HUD stays a pure function of snapshot + density. */
  density: HudDensity;
  onMove: (dir: -1 | 0 | 1) => void;
  onAim: (dir: -1 | 1) => void;
  onAimStop: () => void;
  onJump: () => void;
  onRope: () => void;
  onReel: (dir: -1 | 0 | 1) => void;
  onChargeStart: () => void;
  onChargeEnd: () => void;
  onChargeCancel: () => void;
  onSelectWeapon: (weapon: WeaponId) => void;
  onEndTurn: () => void;
  onPause: () => void;
}

function useHoldRepeat(callback: () => void, active: boolean) {
  const saved = useRef(callback);
  saved.current = callback;
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => saved.current(), 90);
    return () => window.clearInterval(id);
  }, [active]);
}

export function Hud({
  snapshot,
  paused,
  density,
  onMove,
  onAim,
  onAimStop,
  onJump,
  onRope,
  onReel,
  onChargeStart,
  onChargeEnd,
  onChargeCancel,
  onSelectWeapon,
  onEndTurn,
  onPause,
}: HudProps) {
  const holdAimUp = useRef(false);
  const holdAimDown = useRef(false);
  const firePointer = useRef<number | null>(null);
  const [showMinimap, setShowMinimap] = useState(false);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);

  const activeTeamSnap = snapshot.teams[snapshot.activeTeam];
  const activeIsHuman = !activeTeamSnap?.isAi;
  const playerTurn = activeIsHuman && snapshot.phase === 'aim' && !paused;
  const canSteer = activeIsHuman && !paused && (snapshot.phase === 'aim' || snapshot.retreatLeft > 0);
  const ropeAttached = snapshot.ropeAttached;
  const canAim = playerTurn && !ropeAttached;
  const canReel = canSteer && ropeAttached;
  const canJump =
    activeIsHuman && snapshot.phase !== 'gameover' && !paused && (snapshot.activeOnGround || ropeAttached);
  const canRope = canSteer;
  // Show the active human's ammo on their turn (hotseat); otherwise the player's team.
  // The right panel opposes the displayed team, never the active team (#344).
  const { myTeam, enemy } = pickHudTeams(snapshot);
  const others = otherHudTeams(snapshot, myTeam?.id, enemy?.id);
  const kills = killCount(snapshot, myTeam?.id);
  const alive = aliveCounts(snapshot, myTeam?.id);
  // Tap-to-peek shows the full enemy cards until the turn passes, then collapses.
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    setPeek(false);
  }, [snapshot.turn, snapshot.activeTeam]);
  const [pulseKey, setPulseKey] = useState(0);
  const [killMsg, setKillMsg] = useState('');
  const prevKills = useRef<Record<number, number>>({});
  const killsKey = (snapshot.kills ?? []).join(',');
  useEffect(() => {
    const teamId = myTeam?.id;
    if (teamId === undefined) return;
    const all = snapshot.kills ?? [];
    let displayedIncreased = false;
    let anyIncrease = false;
    for (let i = 0; i < all.length; i++) {
      const now = all[i] ?? 0;
      const prev = prevKills.current[i] ?? now;
      if (now > prev) {
        anyIncrease = true;
        if (i === teamId) displayedIncreased = true;
      }
    }
    // Advance baselines after comparison so same-snapshot turn changes don't hide kills.
    for (let i = 0; i < all.length; i++) prevKills.current[i] = all[i] ?? 0;
    if (anyIncrease) {
      setPulseKey((k) => k + 1);
      const msg = displayedIncreased
        ? `Kill confirmed. ${kills} ${kills === 1 ? 'kill' : 'kills'}.`
        : 'Kill confirmed.';
      setKillMsg('');
      const id = window.setTimeout(() => setKillMsg(msg), 0);
      return () => window.clearTimeout(id);
    }
  }, [killsKey, kills, myTeam?.id]);
  const showFullEnemies = density === 'full' || peek;
  const teamLabel = (t: typeof myTeam) => teamDisplayLabel(snapshot.teams, t);
  const teamPct = (t: typeof myTeam) => teamHpPercent(t);
  const weapon = WEAPONS[snapshot.weapon];
  const ammo = myTeam?.ammo[snapshot.weapon] ?? 0;
  const timeRatio = snapshot.timeLeft / Math.max(1, snapshot.turnSeconds);
  const activeWorm = snapshot.teams[snapshot.activeTeam]?.worms.find((w) => w.active);
  const fuseLeft = snapshot.fuseLeft === null ? null : Math.max(0, snapshot.fuseLeft);
  const inFlight = snapshot.phase !== 'aim';
  const wind = windTier(snapshot.wind);
  const countdown = inFlight
    ? fuseLeft !== null
      ? fuseLeft.toFixed(1)
      : String(Math.ceil(snapshot.retreatLeft))
    : String(Math.ceil(snapshot.timeLeft));
  const countdownRatio = inFlight
    ? fuseLeft !== null
      ? Math.min(1, fuseLeft / (weapon.fuse ?? RETREAT_SECONDS))
      : Math.min(1, snapshot.retreatLeft / RETREAT_SECONDS)
    : timeRatio;
  const phaseLabel = inFlight ? (fuseLeft !== null ? 'Fuse' : 'Retreat') : activeWorm?.name ?? '';

  useHoldRepeat(() => onAim(1), canAim && holdAimUp.current);
  useHoldRepeat(() => onAim(-1), canAim && holdAimDown.current);

  // A pad held across a pause or turn handoff must not restart on the next aim phase.
  useEffect(() => {
    if (!canAim) {
      holdAimUp.current = false;
      holdAimDown.current = false;
    }
  }, [canAim]);

  const disarm = () => {
    onMove(0);
    onAimStop();
    onReel(0);
  };

  useEffect(() => {
    if (!showMinimap) return;
    const c = minimapRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.width, h = c.height;
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle = readCssColor('--void-2');
    ctx.fillRect(0,0,w,h);
    const sx = w / 3840, sy = h / 2160;
    for (const t of snapshot.teams) for (const worm of t.worms) {
      if (!worm.alive) continue;
      ctx.fillStyle = readCssColor(t.accent);
      ctx.fillRect(worm.x*sx-2, worm.y*sy-2, 4, 4);
    }
    for (const l of snapshot.loot) {
      ctx.fillStyle = readCssColor(l.kind === 'mine' ? GAMEPLAY_COLOR_TOKENS.danger : GAMEPLAY_COLOR_TOKENS.impact);
      ctx.fillRect(l.x*sx-1.5, l.y*sy-1.5, 3, 3);
    }
    for (const m of snapshot.mobs) {
      ctx.fillStyle = readCssColor(GAMEPLAY_COLOR_TOKENS.mob);
      ctx.fillRect(m.x*sx-2.5, m.y*sy-2.5, 5, 5);
    }
  }, [snapshot, showMinimap]);

  return (
    <div className="hud">
      <div className="hud-top">
        <div
          className="team-panel"
          data-testid="team-panel-0"
          style={{ '--team-accent': myTeam?.accent } as CSSProperties}
        >
          <div className="team-head">
            <span className="team-name">{teamLabel(myTeam)}</span>
            <span className="team-hp" data-testid="team-0-hp">
              {teamPct(myTeam)}
            </span>
          </div>
          <div className="team-bar">
            <div
              className="team-bar-fill"
              style={{ width: `${Math.min(100, ((myTeam?.hp ?? 0) / (myTeam?.maxHp || 1)) * 100)}%` }}
            />
          </div>
          <div className="worm-pips">
            {myTeam?.worms.map((w) => (
              <span
                key={w.id}
                className={`pip ${w.alive ? '' : 'pip-dead'} ${w.active ? 'pip-active' : ''}`}
                title={`${w.name}: ${w.hp} HP`}
              >
                {w.alive ? w.name.slice(0, 1) : '×'}
              </span>
            ))}
          </div>
        </div>

        <div className="turn-block">
          <div className={`timer ${countdownRatio < 0.25 ? 'timer-low' : ''}`} data-testid="hud-timer">
            {countdown}
          </div>
          <div className="turn-meta">
            <span>Turn {snapshot.turn}</span>
            <span className="turn-worm">{phaseLabel}</span>
          </div>
          <div className="timer-bar">
            <div
              className="timer-fill"
              data-testid="hud-timer-fill"
              style={{ width: `${Math.max(0, countdownRatio) * 100}%` }}
            />
          </div>
          <div
            className={`wind-gauge wind-${wind}${snapshot.wind < 0 ? ' wind-left' : ''}`}
            data-testid="hud-wind"
            role="img"
            aria-label={`Wind: ${windLabel(snapshot.wind)}`}
            title={`Wind: ${windLabel(snapshot.wind)}`}
          >
            <svg className="wind-art" viewBox="0 0 88 25" aria-hidden="true" focusable="false">
              {wind !== 'calm' && (
                <path className="wind-ribbon wind-ribbon-back" d="M7 8 C20 3 27 13 39 8 S59 4 66 8" />
              )}
              <path className="wind-ribbon wind-ribbon-main" d="M4 15 C18 10 25 20 38 15 S58 11 69 15" />
              {(wind === 'gust' || wind === 'gale') && (
                <path className="wind-ribbon wind-ribbon-low" d="M10 21 C22 17 29 24 40 21 S56 18 63 21" />
              )}
              <path className="wind-arrow" d="M65 10 L76 15 L65 20 L68 15 Z" />
              <circle className="wind-spark" cx="14" cy="15" r="1.3" />
            </svg>
          </div>
        </div>

        {showFullEnemies ? (
          <div className="enemy-block">
            <div
              className="team-panel team-panel-enemy"
              data-testid="team-panel-1"
              style={{ '--team-accent': enemy?.accent } as CSSProperties}
            >
              <div className="team-head">
                <span className="team-name">{teamLabel(enemy)}</span>
                <span className="team-hp" data-testid="team-1-hp">
                  {teamPct(enemy)}
                </span>
              </div>
              <div className="team-bar">
                <div
                  className="team-bar-fill"
                  style={{ width: `${Math.min(100, ((enemy?.hp ?? 0) / (enemy?.maxHp || 1)) * 100)}%` }}
                />
              </div>
              <div className="worm-pips">
                {enemy?.worms.map((w) => (
                  <span
                    key={w.id}
                    className={`pip ${w.alive ? '' : 'pip-dead'} ${w.active ? 'pip-active' : ''}`}
                    title={`${w.name}: ${w.hp} HP`}
                  >
                    {w.alive ? w.name.slice(0, 1) : '×'}
                  </span>
                ))}
              </div>
            </div>
            <button className="ghost-btn pause-btn" type="button" onClick={onPause} data-testid="btn-pause">
              Pause
            </button>
          </div>
        ) : (
          <div className="enemy-block">
            <button
              className="status-badge"
              type="button"
              data-testid="hud-status-badge"
              onClick={() => setPeek((v) => !v)}
              aria-label={`Enemy details. ${kills} kills, ${alive.mine} of ${alive.total} worms alive. Activate to ${
                peek ? 'collapse' : 'expand'
              }.`}
            >
              <span key={pulseKey} className="badge-kills" data-testid="hud-kills">
                Kills {kills}
              </span>
              <span className="badge-alive" data-testid="hud-alive">
                Alive {alive.mine}/{alive.total}
              </span>
            </button>
            <button className="ghost-btn pause-btn" type="button" onClick={onPause} data-testid="btn-pause">
              Pause
            </button>
          </div>
        )}
      </div>
      {(density === 'full' || peek) && others.length > 0 && (
        <div className="team-strip" data-testid="team-strip">
          {others.map((t, slot) => {
            // Display slots, not roster indices: the main panels own
            // team-panel-0/1, and roster members rotate through them (#401).
            const i = slot + 2;
            return (
              <div
                key={t.id}
                className="team-chip"
                data-testid={`team-panel-${i}`}
                style={{ '--team-accent': t.accent } as CSSProperties}
              >
                <span className="team-name">{teamLabel(t)}</span>
                <span className="team-hp" data-testid={`team-${i}-hp`}>
                  {teamPct(t)}
                </span>
                <div className="team-bar">
                  <div
                    className="team-bar-fill"
                    style={{ width: `${Math.min(100, (t.hp / (t.maxHp || 1)) * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {density === 'compact' && !peek && (
        <button
          className="enemy-row"
          type="button"
          data-testid="enemy-row"
          onClick={() => setPeek(true)}
          aria-label="Show full enemy cards for this turn"
        >
          {[enemy, ...others].map((t) =>
            t ? (
              <span key={t.id} className="enemy-chip" style={{ '--team-accent': t.accent } as CSSProperties}>
                <span className="team-name">{teamLabel(t)}</span>
                <span className="team-hp">{teamPct(t)}</span>
                <span className="team-bar">
                  <span
                    className="team-bar-fill"
                    style={{ width: `${Math.min(100, (t.hp / (t.maxHp || 1)) * 100)}%` }}
                  />
                </span>
              </span>
            ) : null,
          )}
        </button>
      )}

      <div className="hud-bottom">
        <div className="move-cluster">
          <button
            type="button"
            className="pad-btn"
            aria-label="Walk left"
            data-testid="btn-left"
            disabled={!canSteer}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              onMove(-1);
            }}
            onPointerUp={disarm}
            onPointerLeave={disarm}
            onPointerCancel={disarm}
          >
            ◀
          </button>
          <div className="aim-cluster">
            <button
              type="button"
              className="pad-btn pad-btn-small"
              aria-label="Aim up"
              disabled={!canAim && !canReel}
              onPointerDown={() => {
                if (ropeAttached) {
                  onReel(-1);
                  return;
                }
                holdAimUp.current = true;
                onAim(1);
              }}
              onPointerUp={() => {
                holdAimUp.current = false;
                onReel(0);
              }}
              onPointerLeave={() => {
                holdAimUp.current = false;
                onReel(0);
              }}
              onPointerCancel={() => {
                holdAimUp.current = false;
                onReel(0);
              }}
            >
              ▲
            </button>
            <button
              type="button"
              className="pad-btn pad-btn-small"
              aria-label="Aim down"
              disabled={!canAim && !canReel}
              onPointerDown={() => {
                if (ropeAttached) {
                  onReel(1);
                  return;
                }
                holdAimDown.current = true;
                onAim(-1);
              }}
              onPointerUp={() => {
                holdAimDown.current = false;
                onReel(0);
              }}
              onPointerLeave={() => {
                holdAimDown.current = false;
                onReel(0);
              }}
              onPointerCancel={() => {
                holdAimDown.current = false;
                onReel(0);
              }}
            >
              ▼
            </button>
          </div>
          <button
            type="button"
            className="pad-btn"
            aria-label="Walk right"
            data-testid="btn-right"
            disabled={!canSteer}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              onMove(1);
            }}
            onPointerUp={disarm}
            onPointerLeave={disarm}
            onPointerCancel={disarm}
          >
            ▶
          </button>
          <button
            type="button"
            className="pad-btn jump-btn"
            onClick={onJump}
            disabled={!canJump}
            data-testid="btn-jump"
          >
            {ropeAttached ? 'Let go' : 'Jump'}
          </button>
        </div>

        <div className="weapon-dock" role="group" aria-label="Weapons and rope">
          {WEAPON_ORDER.map((id) => {
            const def = WEAPONS[id];
            const count = myTeam?.ammo[id] ?? 0;
            const out = def.ammo !== null && count <= 0;
            return (
              <button
                key={id}
                type="button"
                className={`weapon-card ${snapshot.weapon === id ? 'weapon-active' : ''}`}
                onClick={() => onSelectWeapon(id)}
                disabled={!playerTurn || out || ropeAttached}
                data-testid={`weapon-${id}`}
                title={def.blurb}
              >
                <WeaponIcon id={id} />
                <span className="weapon-name">{def.name}</span>
                <span className="weapon-ammo">{def.ammo === null ? '∞' : count}</span>
              </button>
            );
          })}
          <button
            type="button"
            className={`weapon-card rope-card ${ropeAttached ? 'weapon-active' : ''}`}
            onClick={onRope}
            disabled={!canRope || snapshot.charging}
            aria-pressed={ropeAttached}
            data-testid="btn-rope"
            title="Anchor to the aimed terrain; A/D swing, W/S reel, J lets go"
          >
            <WeaponIcon id="rope" />
            <span className="weapon-name">Rope</span>
            <span className="weapon-ammo">∞</span>
          </button>
        </div>

        <div className="action-cluster">
          <div className="power-wrap">
            <div className="power-label">
              <span>{snapshot.charging ? 'CHARGING' : 'POWER'}</span>
              <span>{Math.round(snapshot.power * 100)}%</span>
            </div>
            <div className="power-track">
              <div
                className={`power-fill ${snapshot.power > 0.85 ? 'power-hot' : ''}`}
                style={{ width: `${snapshot.power * 100}%` }}
              />
            </div>
            <div className="weapon-hint">{weapon.name} · {ammo === Infinity ? '∞' : ammo} rounds</div>
          </div>
          <button
            type="button"
            className="fire-btn"
            data-testid="btn-fire"
            disabled={!playerTurn || ropeAttached}
            onPointerDown={(e) => {
              if (firePointer.current !== null) return;
              firePointer.current = e.pointerId;
              e.currentTarget.setPointerCapture(e.pointerId);
              onChargeStart();
            }}
            onPointerUp={(e) => {
              if (firePointer.current !== e.pointerId) return;
              firePointer.current = null;
              onChargeEnd();
            }}
            onPointerCancel={(e) => {
              if (firePointer.current !== e.pointerId) return;
              firePointer.current = null;
              onChargeCancel();
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <span className="fire-label">
              <svg className="fire-crosshair" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                <circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M10 1v4M10 15v4M1 10h4M15 10h4" stroke="currentColor" strokeWidth="1.6" />
              </svg>
              FIRE
            </span>
            <small>{snapshot.charging ? `${Math.round(snapshot.power * 100)}%` : 'hold'}</small>
          </button>
          <button
            type="button"
            className="ghost-btn end-turn"
            onClick={onEndTurn}
            disabled={!playerTurn || snapshot.charging}
            data-testid="btn-end-turn"
          >
            End turn
          </button>
        </div>
      </div>

      <div className="minimap-wrap">
        <button type="button" className="ghost-btn" onClick={() => setShowMinimap((v) => !v)} data-testid="btn-minimap">
          {showMinimap ? 'Hide map' : 'Map'}
        </button>
        {showMinimap && <canvas ref={minimapRef} className="minimap-canvas" width={160} height={90} data-testid="minimap" />}
      </div>
      <div className="sr-only" aria-live="polite">
        {snapshot.phase === 'aim'
          ? `${snapshot.teams[snapshot.activeTeam]?.name} turn, ${snapshot.activeWormName}, ${Math.ceil(
              snapshot.timeLeft,
            )} seconds left`
          : ''}
        {killMsg ? ` ${killMsg}` : ''}
      </div>
      {snapshot.aiThinking && <div className="ai-banner">{snapshot.teams[snapshot.activeTeam]?.name ?? 'CPU'} is ranging the shot…</div>}
      {paused && <div className="sr-only">Game paused</div>}
    </div>
  );
}
