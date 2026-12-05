import type { GameSnapshot, TeamSnapshot } from '../game/types';

/** Prototype TEAM title: `TEAM A (IRONCLAD)`, derived from roster order. */
export function teamDisplayLabel(teams: GameSnapshot['teams'], team: TeamSnapshot | undefined) {
  const name = (team?.name ?? '').toUpperCase();
  if (!team) return name;
  const i = teams.findIndex((t) => t.id === team.id);
  return i >= 0 ? `TEAM ${String.fromCharCode(65 + i)} (${name})` : name;
}

/** Prototype TEAM percent: hp rendered as `100%`, never raw points. */
export function teamHpPercent(team: TeamSnapshot | undefined) {
  return `${Math.min(100, Math.round(((team?.hp ?? 0) / (team?.maxHp || 1)) * 100))}%`;
}

/** Pick the two teams shown in the HUD side panels. Pure so it is unit-testable. */
export function pickHudTeams(snapshot: GameSnapshot) {
  const activeTeamSnap = snapshot.teams[snapshot.activeTeam];
  const activeIsHuman = !activeTeamSnap?.isAi;
  // Show the active human's ammo on their turn (hotseat); otherwise the player's team.
  const myTeam = activeIsHuman ? activeTeamSnap : snapshot.teams[0];
  // Oppose the displayed team, never the active team: during the opponent's
  // turn the active team IS the enemy, and filtering by it mirrors myTeam (#344).
  const myTeamId = myTeam?.id;
  // Show the nearest alive opposing team so 3+ team matches and eliminated enemies are handled.
  const opposingAlive = snapshot.teams.filter((t) => t.id !== myTeamId && t.worms.some((w) => w.alive));
  const enemy = opposingAlive[0] ?? snapshot.teams.find((t) => t.id !== myTeamId) ?? snapshot.teams[1];
  return { myTeam, enemy };
}

/** Every other team for the compact strip: 3+ team matches show all bars. */
export function otherHudTeams(snapshot: GameSnapshot, myTeamId: number | undefined, enemyId: number | undefined) {
  return snapshot.teams.filter((t) => t.id !== myTeamId && t.id !== enemyId);
}

/** Living worms for one team and across all teams, for the status badge. */
export function aliveCounts(snapshot: GameSnapshot, myTeamId: number | undefined) {
  const mine = snapshot.teams.find((t) => t.id === myTeamId)?.worms.filter((w) => w.alive).length ?? 0;
  const total = snapshot.teams.reduce((sum, t) => sum + t.worms.filter((w) => w.alive).length, 0);
  return { mine, total };
}

/** Worm kills credited to one team; mob kills never count (engine-side rule). */
export function killCount(snapshot: GameSnapshot, myTeamId: number | undefined) {
  if (myTeamId === undefined) return 0;
  const i = snapshot.teams.findIndex((t) => t.id === myTeamId);
  return i >= 0 ? (snapshot.kills[i] ?? 0) : 0;
}
