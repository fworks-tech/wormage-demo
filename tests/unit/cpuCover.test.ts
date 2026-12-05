import { expect, test } from 'vitest';
import {
  coverBonus,
  mobReachable,
  planAiTurn,
  segmentBlocked,
} from '../../src/game/ai';
import type { AiTerrain, AiWorm } from '../../src/game/ai';
import { AI, WATER_Y, profileWeights } from '../../src/game/config';
import { terrain } from './terrainFixture';

/** Ridge at x in [450, 550], top at y = 440, elsewhere flat at 500. */
const ridge: AiTerrain = {
  isSolid: (x, y) => y >= (x >= 450 && x <= 550 ? 440 : 500),
  groundY: (x, fromY, maxDown = 260) => {
    const top = x >= 450 && x <= 550 ? 440 : 500;
    return fromY <= top && fromY + maxDown >= top ? top : null;
  },
  waterY: WATER_Y,
};

/** Low tunnel: floor at 500, ceiling rock y in [420, 460] covering the probe. */
const tunnel: AiTerrain = {
  isSolid: (x, y) => y >= 500 || (y >= 420 && y <= 460),
  groundY: (x, fromY, maxDown = 260) => {
    if (fromY <= 420 && fromY + maxDown >= 420) return 420;
    if (fromY > 420 && fromY < 460) return fromY;
    if (fromY <= 500 && fromY + maxDown >= 500) return 500;
    return null;
  },
  waterY: WATER_Y,
};
/** Floating shelf x in [600, 700] at y = 300 over flat ground at 500. */
const shelf: AiTerrain = {
  isSolid: (x, y) => y >= 500 || (x >= 600 && x <= 700 && y >= 300),
  groundY: (x, fromY, maxDown = 260) => {
    if (x >= 600 && x <= 700) {
      if (fromY <= 300 && fromY + maxDown >= 300) return 300;
      // Inside the rock the first solid is the scan start itself: a wall.
      if (fromY > 300 && fromY <= 500) return fromY;
      return null;
    }
    return fromY <= 500 && fromY + maxDown >= 500 ? 500 : null;
  },
  waterY: WATER_Y,
};

const ammo = {
  bazooka: 999,
  grenade: 3,
  shotgun: 4,
  dynamite: 2,
  medkit: 2,
  shield: 1,
};

test('segmentBlocked detects rock between two points', () => {
  const wall = terrain(500);
  expect(segmentBlocked(wall, 100, 488, 700, 488)).toBe(true);
  expect(segmentBlocked(wall, 100, 488, 400, 488)).toBe(false);
  expect(segmentBlocked(wall, 100, 488, 100, 488)).toBe(false);
});

test('mobReachable follows mob walking rules', () => {
  const flat = terrain();
  expect(mobReachable(flat, { x: 100, y: 482 }, { x: 300, y: 500 })).toBe(true);
  // The shelf wall is a 200 px step: far beyond the mob's 40 px limit.
  expect(mobReachable(shelf, { x: 550, y: 482 }, { x: 650, y: 500 })).toBe(false);
  expect(mobReachable(shelf, { x: 100, y: 482 }, { x: 300, y: 500 })).toBe(true);
  // Walkable column, unreachable height: the pose floats 100 px above ground.
  expect(mobReachable(flat, { x: 100, y: 482 }, { x: 300, y: 400 })).toBe(false);
  // Low tunnel: the scan starts inside ceiling rock, like the engine's
  // walkMob fallback the planner must mirror to avoid a false refuge.
  expect(mobReachable(tunnel, { x: 100, y: 482 }, { x: 300, y: 500 })).toBe(true);
});

test('coverBonus rewards poses hidden from the enemy', () => {
  // Pillar rock between the poses; standing ground is clear on both sides.
  const pillar: AiTerrain = {
    isSolid: (x, y) => y >= 500 || (x >= 490 && x <= 510 && y >= 380),
    groundY: (x, fromY, maxDown = 260) =>
      fromY <= 500 && fromY + maxDown >= 500 ? 500 : null,
    waterY: WATER_Y,
  };
  const weights = profileWeights('textbook');
  const enemy: AiWorm = { id: 'b', teamId: 1, x: 700, y: 500 };
  expect(coverBonus(pillar, { x: 300, y: 500 }, [enemy], [], weights)).toBe(weights.coverScale);
  expect(coverBonus(pillar, { x: 600, y: 500 }, [enemy], [], weights)).toBe(0);
});

test('coverBonus rewards a mob-safe shelf when the horde is near', () => {
  const weights = profileWeights('textbook');
  const mob: AiWorm = { id: 'mob-1', teamId: -1, x: 550, y: 482 };
  // On the shelf, 218 px from the mob, unreachable: full refuge bonus.
  expect(coverBonus(shelf, { x: 650, y: 288 }, [], [mob], weights)).toBe(weights.refugeScale);
  // Same mob, standing on open ground next to it: no refuge.
  expect(coverBonus(shelf, { x: 300, y: 500 }, [], [mob], weights)).toBe(0);
});

test('planner favors the occluded side of a ridge', () => {
  const worm: AiWorm = { id: 'a', teamId: 0, x: 300, y: 500 };
  const enemy: AiWorm = { id: 'b', teamId: 1, x: 700, y: 500 };
  // Bazooka only: drops plant at the enemy's feet and would win on raw
  // damage anywhere, hiding the cover preference under test.
  const plan = planAiTurn({
    terrain: ridge,
    worm,
    worms: [worm, enemy],
    ammo: { bazooka: 999, grenade: 0, shotgun: 0, dynamite: 0, medkit: 0, shield: 0 },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
  });
  expect(plan).not.toBeNull();
  // The firing pose must hide from the enemy behind the ridge.
  expect(segmentBlocked(ridge, plan!.fireX, plan!.fireY - 12, enemy.x, enemy.y - 12)).toBe(true);
});

test('cover scoring consumes no simulation budget', () => {
  const report: { sims: number } = { sims: 0 };
  const worm: AiWorm = { id: 'a', teamId: 0, x: 300, y: 500 };
  const enemy: AiWorm = { id: 'b', teamId: 1, x: 700, y: 500 };
  planAiTurn({
    terrain: ridge,
    worm,
    worms: [worm, enemy],
    ammo: { ...ammo },
    wind: 0,
    timeLeft: 45,
    difficulty: { angleError: 0, powerError: 0 },
    rng: () => 0.5,
    report,
  });
  expect(report.sims).toBeLessThanOrEqual(AI.planSimBudget);
});
