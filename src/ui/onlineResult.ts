import type { GameEngine } from '../game/engine';
import type { SessionResult } from '../types';

/** Human copy for server match rejections; never leak raw technical errors. */
const FRIENDLY_ONLINE_ERRORS: Record<string, string> = {
  'not your turn': 'Wait for your turn.',
  'not a participant': 'You are not in this match.',
  'match is full': 'Room is full.',
  'full': 'Room is full.',
  'match not found': 'Match not found. Check the code.',
  'not_found': 'Match not found. Check the code.',
  'match not ready': 'The match is not ready yet.',
  'match finished': 'This match already ended.',
  'stale action tick': 'Syncing with the server…',
  'stale sync tick': 'Syncing with the server…',
  'shot not found': 'Syncing with the server…',
  'shot still in flight': 'Wait for the shot to land.',
  'fire had no effect': 'Syncing with the server…',
  'release had no effect': 'Syncing with the server…',
  'action log full': 'This match hit its action limit.',
  'illegal action for current phase': 'That move is not allowed right now.',
  'unknown weapon': 'That weapon is not available.',
  'engine version mismatch: match uses different rules':
    'This match was made with a different game version. Update the game.',
};

export function friendlyOnlineError(raw: unknown): string {
  if (typeof raw === 'string' && FRIENDLY_ONLINE_ERRORS[raw]) return FRIENDLY_ONLINE_ERRORS[raw];
  return 'Connection hiccup — retrying…';
}

/** Server text from an axios-style rejection; null when absent. */
export function serverErrorMessage(error: unknown): string | null {
  const response = (error as { response?: { data?: { message?: unknown } } } | null)?.response;
  return typeof response?.data?.message === 'string' ? response.data.message : null;
}

/** Win is relative to the viewing team; guests are not team 0. */
export function resolvePlayerWon(winnerTeam: number | null, playerTeam: number): boolean {
  return winnerTeam === playerTeam;
}

interface TerminalMatch {
  winnerTeam: number | null;
  endReason: string | null;
}

/**
 * Result from the server-settled terminal record. Null while undecided, so
 * the opponent of a forfeit finishes even though no action was appended.
 */
export function terminalOnlineResult(
  match: TerminalMatch,
  engine: GameEngine,
  seed: number,
  viewerTeam: number,
): SessionResult | null {
  if (match.winnerTeam == null) return null;
  return buildSessionResult(engine, seed, viewerTeam, {
    endReason: (match.endReason as SessionResult['endReason'] | null) ?? 'wipeout',
    winnerTeam: match.winnerTeam,
  });
}

interface SurrenderOverride {
  endReason: SessionResult['endReason'];
  winnerTeam: number | null;
}

/** SessionResult from live engine state, relative to the viewing team. */
export function buildSessionResult(
  engine: GameEngine,
  seed: number,
  viewerTeam: number,
  override?: SurrenderOverride,
): SessionResult {
  const winnerTeam = override?.winnerTeam ?? engine.winnerTeam;
  const result: SessionResult = {
    winnerTeam,
    playerTeam: viewerTeam,
    playerWon: resolvePlayerWon(winnerTeam, viewerTeam),
    // Score follows the effective winner, so a surrendered or settled win
    // keeps the victory bonus even though the engine never ended locally.
    score: engine.scoreFor(viewerTeam, winnerTeam),
    teamKills: engine.teams.map((t) => engine.kills[t.id] ?? 0),
    standings: engine.snapshot().teams,
    durationSeconds: Math.round(engine.elapsed),
    endReason: override?.endReason ?? engine.endReason ?? 'wipeout',
    kills: engine.kills[viewerTeam] ?? 0,
    config: {
      turnSeconds: engine.config.turnSeconds,
      wind: engine.config.wind,
      difficulty: engine.config.difficulty,
      seed,
      map: engine.config.map ?? 'island',
      mode: engine.config.mode ?? 'deathmatch',
      loadout: engine.config.loadout ?? 'default',
      actionMode: engine.config.actionMode === true,
      wormsPerTeam: engine.config.wormsPerTeam ?? 3,
      hotseat: engine.config.hotseat ?? false,
      humanCount: engine.config.humanCount,
      cpuProfile: engine.config.cpuProfile,
      cpuProfiles: engine.config.cpuProfiles,
      teamCount: engine.config.teamCount ?? 2,
      teamNames: engine.config.teamNames,
      teamColors: engine.config.teamColors,
    },
    recordedAt: new Date().toISOString(),
  };
  // Log the prepared result: GameView flushes before the delayed finish
  // callback, so this record cannot prove the card actually rendered —
  // online forfeits override winner and reason server-side, so the engine
  // state alone cannot explain the card.
  engine.logDebug('match.result', 'Result prepared for player', {
    winnerTeam: result.winnerTeam,
    playerTeam: result.playerTeam,
    playerWon: result.playerWon,
    endReason: result.endReason,
    mode: result.config.mode,
    score: result.score,
    kills: result.kills,
    overridden: override !== undefined,
  }, 'system');
  return result;
}
