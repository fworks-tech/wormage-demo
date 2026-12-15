import { ACTION, WEAPONS } from '../game/config';
import type { GameSnapshot, WeaponId } from '../game/types';

export interface ActionHudModel {
  hp: number;
  maxHp: number;
  lives: number;
  /** Per-plate fill ratios (segment i drains after the previous one). */
  vestPlates: number[];
  weapon: WeaponId;
  ammo: number | null;
  cooldownSeconds: number;
  cooldownRatio: number;
  matchSecondsLeft: number;
  wormName: string;
}

/**
 * Pure action-HUD derivation (#510): the local player's controlled worm
 * (first living worm of the first human team) drives every field. Returns
 * null outside action mode so the duel HUD stays byte-identical.
 */
export function actionHudModel(snapshot: GameSnapshot): ActionHudModel | null {
  if (!snapshot.actionMode) return null;
  const myTeam = snapshot.teams.find((t) => !t.isAi) ?? snapshot.teams[0];
  const worm = myTeam?.worms.find((w) => w.alive) ?? myTeam?.worms[0];
  if (!worm) return null;
  const weapon = worm.actionWeapon ?? 'bazooka';
  const def = WEAPONS[weapon];
  const cooldownTotal = def.cooldown ?? 0;
  const cooldownSeconds = Math.max(0, worm.cooldowns?.[weapon] ?? worm.cooldown ?? 0);
  const vest = worm.vest ?? 0;
  const vestPlates = Array.from({ length: ACTION.maxVestPlates }, (_, i) =>
    Math.max(0, Math.min(1, (vest - i * ACTION.plateDurability) / ACTION.plateDurability))
  );
  return {
    hp: worm.hp,
    maxHp: worm.maxHp,
    lives: worm.lives ?? 1,
    vestPlates,
    weapon,
    ammo: def.ammo === null ? null : (worm.actionAmmo?.[weapon] ?? 0),
    cooldownSeconds,
    cooldownRatio: cooldownTotal > 0 ? cooldownSeconds / cooldownTotal : 0,
    matchSecondsLeft: Math.max(0, Math.round(snapshot.timeLeft)),
    wormName: worm.name,
  };
}
