import type { CpuProfile, EndReason, TeamSnapshot } from './game/types';

export interface SessionConfig {
  turnSeconds: number;
  wind: 'off' | 'light' | 'strong';
  difficulty: 'rookie' | 'veteran' | 'elite';
  seed: number;
  map?: 'island' | 'mesa' | 'canyon' | 'desert' | 'arctic' | 'highlands';
  mode?: 'deathmatch' | 'assassinate' | 'sudden-death' | 'fort';
  loadout?: 'default' | 'heavy' | 'scout';
  wormsPerTeam?: number;
  hotseat?: boolean;
  humanCount?: number;
  cpuProfile?: CpuProfile;
  cpuProfiles?: Array<CpuProfile | undefined>;
  teamCount?: number;
  teamNames?: string[];
  teamColors?: string[];
  actionMode?: boolean;
}

export interface SessionResult {
  winnerTeam: number | null;
  playerTeam: number;
  playerWon: boolean;
  score: number;
  durationSeconds: number;
  endReason: EndReason;
  kills: number;
  teamKills?: number[];
  /** Final team table for the result standings, in roster order. */
  standings?: TeamSnapshot[];
  config: SessionConfig;
  recordedAt: string;
  /** Stage id when this match was played as a stage, if any. */
  stageId?: string;
}

export type Screen = 'menu' | 'game' | 'result' | 'online-game' | 'online-result';
