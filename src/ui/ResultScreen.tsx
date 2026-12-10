import type { SessionResult } from '../types';
import type { Stage } from '../state/stages';
import { MAPS } from './MatchSetupFields';
import { reasonCopy } from './resultLines';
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
  // A null winner is a draw in every mode: sudden-death can leave no team
  // alive, and multiplayer assassinate can end with 3+ teams standing.
  const outcome = result.winnerTeam === null ? 'draw' : hotseat || won ? 'win' : 'loss';
  // Name the played map, not always the island (#468).
  const mapLabel = MAPS.find((m) => m.value === (result.config.map ?? 'island'))?.label ?? 'Island';

  return (
    <div className="result-shell">
      <div className={`result-card result-card-${outcome}`} data-testid="result-screen">
        <p className="eyebrow">{outcome === 'draw' || hotseat ? 'Match complete' : won ? `${mapLabel} secured` : `${mapLabel} lost`}</p>
        <h1>
          {hotseat
            ? result.winnerTeam === null
              ? 'Draw!'
              : result.winnerTeam === 0
                ? 'Player 1 wins!'
                : 'Player 2 wins!'
            : outcome === 'draw'
              ? 'Draw!'
              : won
                ? 'Victory!'
                : result.endReason === 'surrender'
                  ? 'Retreat!'
                  : result.endReason === 'time' ||
                      (result.config.mode === 'assassinate' && outcome === 'loss')
                    ? 'Defeat!'
                    : 'Wiped out!'}
        </h1>
        <p className="result-reason" data-testid="result-reason">{reasonCopy(result.endReason, result.config.mode, outcome)}</p>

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
