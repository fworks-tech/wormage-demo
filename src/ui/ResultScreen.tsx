import type { CSSProperties } from 'react';
import type { SessionResult } from '../types';
import type { Stage } from '../state/stages';
import { resultLine } from './resultLines';
import { teamDisplayLabel, teamHpPercent } from './hudTeams';
import { playUiClick } from './uiSound';

interface ResultScreenProps {
  result: SessionResult;
  saving: boolean;
  saveError: boolean;
  sound: boolean;
  onRetry: () => void;
  onPlayAgain: () => void;
  onMenu: () => void;
  nextStage: Stage | null;
  isStage: boolean;
  onNextStage?: () => void;
}

const REASON_COPY: Record<string, string> = {
  wipeout: 'Enemy team wiped out',
  surrender: 'You called the retreat',
  time: 'Clock ran out',
};

export function ResultScreen({
  result,
  saving,
  saveError,
  sound,
  onRetry,
  onPlayAgain,
  onMenu,
  nextStage,
  isStage,
  onNextStage,
}: ResultScreenProps) {
  const hotseat = Boolean(result.config.hotseat);
  const won = result.playerWon;
  const outcome = hotseat ? (result.winnerTeam === null ? 'draw' : 'win') : won ? 'win' : 'loss';
  // Local alias so the length guard below narrows the array for the whole block.
  const standings = result.standings;

  return (
    <div className="result-shell">
      <div className={`result-card result-card-${outcome}`} data-testid="result-screen">
        <p className="eyebrow">{hotseat ? 'Match complete' : won ? 'Island secured' : 'Island lost'}</p>
        <h1>
          {hotseat
            ? result.winnerTeam === null
              ? 'Draw!'
              : result.winnerTeam === 0
                ? 'Player 1 wins!'
                : 'Player 2 wins!'
            : won
              ? 'Victory!'
              : result.endReason === 'surrender'
                ? 'Retreat!'
                : result.endReason === 'time'
                  ? 'Defeat!'
                  : 'Wiped out!'}
        </h1>
        <p className="result-reason">{REASON_COPY[result.endReason] ?? result.endReason}</p>
        <p className="result-line" data-testid="result-line">
          {resultLine(result)}
        </p>

        {standings && standings.length > 0 && (
          <div className="standings" data-testid="result-standings">
            <p className="standings-title">Final standings</p>
            {standings.map((t) => (
              <div
                key={t.id}
                className="standings-row"
                style={{ '--team-accent': t.accent } as CSSProperties}
              >
                <span className="team-name">{teamDisplayLabel(standings, t)}</span>
                <span className="team-hp">{teamHpPercent(t)}</span>
                <div className="team-bar">
                  <div
                    className="team-bar-fill"
                    style={{ width: `${Math.min(100, (t.hp / (t.maxHp || 1)) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {(saving || saveError) && (
          <div className={`save-state ${saveError ? 'save-error' : ''}`} data-testid="save-state">
            {saving && <span>Saving match…</span>}
            {saveError && (
              <span>
                Could not save match.{' '}
                <button type="button" className="link-btn" onClick={() => { playUiClick(sound); onRetry(); }} data-testid="btn-retry-save">
                  Retry
                </button>
              </span>
            )}
          </div>
        )}

        <div className="result-actions">
          {isStage && won && nextStage && (
            <button type="button" className="primary-btn big" onClick={() => { playUiClick(sound); onNextStage?.(); }} data-testid="btn-next-stage">
              Next stage
            </button>
          )}
          {isStage && won && !nextStage && (
            <p className="campaign-complete" data-testid="campaign-complete">
              Campaign complete
            </p>
          )}
          <button
            type="button"
            className={isStage && won && nextStage ? 'ghost-btn' : 'primary-btn big'}
            onClick={() => { playUiClick(sound); onPlayAgain(); }}
            data-testid="btn-play-again"
          >
            Play again
          </button>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => { playUiClick(sound); onMenu(); }}
            disabled={saving}
            data-testid="btn-main-menu"
          >
            Quit to main menu
          </button>
        </div>
      </div>
    </div>
  );
}
