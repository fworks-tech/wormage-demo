import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { mobBodyClear, mobJumpArcClear, mobPath, mobReachable } from '../../src/game/ai';
import { MOB, WORLD_W } from '../../src/game/config';
import { COLS } from '../../src/game/terrain';
import type { MatchConfig } from '../../src/game/types';

/**
 * Mob locomotion (#477): mobs walk off ledges (and fall), jump when a step is
 * too tall to walk, take worm-style fall damage, and ragdoll when blasted.
 * Terrain is synthetic two-level ground over a solid base, like the 40 px
 * ledge test in engine.test.ts.
 */
const DT = 1 / 60;

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 45,
  wind: 'off',
  difficulty: 'veteran',
  seed: 4242,
  wormsPerTeam: 2,
  teamCount: 2,
  hotseat: true,
  ...overrides,
});

const step = (engine: GameEngine, seconds: number) => {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) engine.update(DT);
};

/** Solid ground whose top follows `groundAt(x)` down to the water line. */
function buildTerrain(engine: GameEngine, groundAt: (x: number) => number): void {
  const cell = WORLD_W / COLS;
  const waterRow = Math.floor(engine.terrain.waterY / cell);
  engine.terrain.mask.fill(0);
  for (let cx = 0; cx < COLS; cx += 1) {
    const ground = groundAt(cx * cell);
    for (let cy = Math.floor(ground / cell); cy < waterRow; cy += 1) {
      engine.terrain.mask[cy * COLS + cx] = 1;
    }
  }
}

/** Solid bands per column (#483 fixture): floating slabs and ceilings. */
function buildBands(engine: GameEngine, bandsAt: (x: number) => Array<readonly [number, number]>): void {
  const cell = WORLD_W / COLS;
  const waterRow = Math.floor(engine.terrain.waterY / cell);
  engine.terrain.mask.fill(0);
  for (let cx = 0; cx < COLS; cx += 1) {
    for (const [top, bottom] of bandsAt(cx * cell)) {
      for (let cy = Math.floor(top / cell); cy <= Math.floor(bottom / cell) && cy < waterRow; cy += 1) {
        engine.terrain.mask[cy * COLS + cx] = 1;
      }
    }
  }
}

/** Keep only the first mob and one live target worm where the test puts it. */
function isolate(engine: GameEngine, targetX: number, targetY: number) {
  engine.mobs.splice(1);
  const mob = engine.mobs[0];
  for (const team of engine.teams) {
    for (const worm of team.worms) worm.alive = false;
  }
  const target = engine.teams[0].worms[0];
  target.alive = true;
  target.x = targetX;
  target.y = targetY;
  // One worm on the other team must stay alive or the match ends and the
  // mob phase stops stepping (same trick as the 40 px ledge test).
  const distant = engine.teams[1].worms[0];
  distant.alive = true;
  distant.x = 3000;
  distant.y = targetY;
  return mob;
}

describe('mob locomotion in caves and on ledges (#477)', () => {
  test('walks off a cliff, lands below, and takes fall damage over 150 px', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 620));
    const mob = isolate(engine, 1100, 620);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    step(engine, 4);

    expect(mob.alive).toBe(true);
    expect(mob.y + mob.radius).toBe(620);
    expect(mob.x).toBeGreaterThan(700);
    // 220 px drop: (220-150) * 0.16 = 11.2 damage, survived.
    expect(mob.hp).toBeLessThan(MOB.maxHp);
    expect(mob.hp).toBeGreaterThan(MOB.maxHp - 15);
    // Air travel spends the same order budget as walking (#479 review).
    expect(mob.x).toBeLessThanOrEqual(600 + mob.speed * MOB.orderSeconds + 0.01);
  });

  test('a drop within the safe height deals no fall damage', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 500));
    const mob = isolate(engine, 1100, 500);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    step(engine, 4);

    expect(mob.y + mob.radius).toBe(500);
    expect(mob.hp).toBe(MOB.maxHp);
  });

  test('jumps a 50 px step it cannot walk up', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    step(engine, 4);

    expect(mob.x).toBeGreaterThan(700);
    expect(mob.y + mob.radius).toBe(352);
  });

  test('scripted jump flight spends the order budget (#482 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    // Step only until the jump lands: afterwards the mob walks on and
    // spends the remaining budget for unrelated reasons.
    for (let i = 0; i < 120 && mob.jumpAttempts === 0; i += 1) engine.update(DT);
    for (let i = 0; i < 120 && !mob.onGround; i += 1) engine.update(DT);

    expect(mob.y + mob.radius).toBe(352);
    expect(mob.x).toBeGreaterThan(700);
    // Every px travelled since the order (walking + flight) is charged:
    // the remaining budget is the 240 px order cap minus total displacement.
    expect(mob.moveLeft).toBeLessThanOrEqual(MOB.speed * MOB.orderSeconds - (mob.x - 600) + 1);
  });

  test('a hostile order mid-flight keeps the scripted jump target (#482 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 600;
    mob.y = 400 - mob.radius;
    const jumpTargets = (
      engine as unknown as { mobJumpTargets: Map<number, { cx: number; floor: number }> }
    ).mobJumpTargets;

    engine.endTurn();
    for (let i = 0; i < 120 && (mob.jumpAttempts === 0 || mob.onGround); i += 1) engine.update(DT);
    expect(mob.onGround).toBe(false);
    expect(jumpTargets.has(mob.id)).toBe(true);

    // Turn change orders the mob again while the arc is still airborne.
    engine.endTurn();
    expect(jumpTargets.has(mob.id)).toBe(true);

    for (let i = 0; i < 120 && !mob.onGround; i += 1) engine.update(DT);
    expect(mob.y + mob.radius).toBe(352);
    expect(mob.x).toBeGreaterThan(700);
  });

  test('a planned jump does not launch from below the takeoff floor (#485)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 650 ? 520 : x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 640;
    mob.y = 520 - mob.radius;

    engine.endTurn();
    // Stored route whose takeoff floor (400) is 120px above the mob's
    // actual floor (520): launching from here would fly an arc through
    // the rock band between them, like the cave-roof jumps in #485.
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 166, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.onGround = true;

    step(engine, 1);
    expect(mob.jumpAttempts).toBe(0);
  });

  test('a planned jump funds its own flight when the order budget is short (#485)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 650;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    // Reset to a grounded takeoff-floor pose inside the launch window
    // with only 10px of order budget left: the launch must fund its own
    // flight instead of starving into a vertical rise through the rock
    // above the takeoff column (#486 review).
    mob.x = 650;
    mob.y = 400 - mob.radius;
    mob.vx = 0;
    mob.vy = 0;
    mob.onGround = true;
    mob.jumpAttempts = 0;
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    mob.moveLeft = 10;

    step(engine, 0.5);
    expect(mob.jumpAttempts).toBeGreaterThan(0);
    step(engine, 3.5);
    expect(mob.y + mob.radius).toBe(352);
    expect(mob.x).toBeGreaterThan(700);
  });

  test('a planned jump defers when the hard order allowance cannot fund it (#486 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 668;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    mob.x = 668;
    mob.y = 400 - mob.radius;
    mob.vx = 0;
    mob.vy = 0;
    mob.onGround = true;
    mob.jumpAttempts = 0;
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    // 208px already spent this order: only 32px of the hard 240px
    // allowance remains, less than the flight needs — defer, don't
    // restore spent budget.
    mob.moveLeft = 32;
    mob.moveSpent = 208;

    step(engine, 0.5);
    expect(mob.jumpAttempts).toBe(0);
  });

  test('a bite order mid-flight also keeps the scripted jump target (#482 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    const mob = isolate(engine, 1000, 352);
    mob.x = 600;
    mob.y = 400 - mob.radius;
    const jumpTargets = (
      engine as unknown as { mobJumpTargets: Map<number, { cx: number; floor: number }> }
    ).mobJumpTargets;

    engine.endTurn();
    for (let i = 0; i < 120 && (mob.jumpAttempts === 0 || mob.onGround); i += 1) engine.update(DT);
    expect(mob.onGround).toBe(false);

    // Put the target worm in bite range of the airborne mob, then let the
    // turn change issue the order: the bite lands, but the in-flight
    // landing target must survive (only knockback cancels it).
    const target = engine.teams[0].worms[0];
    target.x = mob.x + 20;
    target.y = mob.y;
    const hpBefore = target.hp;
    engine.endTurn();

    expect(target.hp).toBe(hpBefore - MOB.damage);
    expect(jumpTargets.has(mob.id)).toBe(true);
  });

  test('a pathed mob does not snap into a wall face it cannot stand beside (#482 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 600 : 400));
    const mob = isolate(engine, 1000, 400);
    mob.x = 690;
    mob.y = 600 - mob.radius;

    engine.endTurn();
    // Stored route along the plateau, as if planned before a fall dropped
    // the mob to the floor below: feet far under the route floor.
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 175, floor: 400 },
        { cx: 200, floor: 400 },
      ],
      idx: 1,
      tx: 1000,
      ty: 400,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.onGround = true;

    step(engine, 0.5);

    // The wall column at x=700 has rock where the body would stand on the
    // snapped floor: the order stops instead of embedding the mob in it.
    expect(mob.x).toBeLessThan(700);
    expect(mob.y + mob.radius).toBe(600);
    expect(mob.moveLeft).toBe(0);
  });

  test('a jump through a low ceiling is not planned; the route backtracks up the ramp (#483)', () => {
    const engine = new GameEngine(config());
    // Bottom floor 560 everywhere; a 480 slab from x=400 east under a
    // 400–456 ceiling (24px corridor), reached honestly by a bridge ramp
    // (deck from 560@x=200 up to 480@x=400, underside at 520 so the
    // bottom tunnel passes under it). A direct 560→480 jump at x=400
    // (rise 80) would fly its apex center into the ceiling; the honest
    // route backtracks west under the bridge and climbs the ramp.
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [[560, 896]];
      if (x >= 400) bands.push([400, 456], [480, 520]);
      if (x >= 200 && x < 400) {
        const top = 560 - (x - 200) * 0.4;
        bands.push([top, Math.max(top, 520)]);
      }
      return bands;
    });
    const mob = isolate(engine, 900, 466);
    mob.x = 450;
    mob.y = 560 - mob.radius;

    const path = mobPath(engine.terrain, { x: 450, y: 560 - mob.radius }, { x: 900, y: 466 });
    expect(path.length).toBeGreaterThan(0);
    // No planned face jump on the route (the 80px leap at x=400): steps
    // are walk steps, plus at most the ramp's quantized 44px hop on.
    for (let i = 1; i < path.length; i += 1) {
      expect(path[i - 1].floor - path[i].floor).toBeLessThanOrEqual(48);
    }
    // The route backtracks under the bridge to the ramp (x≈300) instead
    // of jumping at x=400.
    expect(Math.min(...path.map((n) => n.cx))).toBeLessThanOrEqual(80);
    expect(path[path.length - 1].floor).toBe(480);
  });

  test('a jump whose head clips a ceiling is not planned even when its center clears (#487)', () => {
    const engine = new GameEngine(config());
    // West face of the 480 island (x=700): the arc apex center (~462) stays
    // below the 360-458 ceiling over x700-800, but the head body sample at
    // center-8 reaches ~454, inside it, and the only center-clear arc would
    // seat on the ceiling top (an ~81px snap through the band). The honest
    // route walks east under the island and climbs its east tread (520)
    // and face (480) on foot instead.
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [[560, 896]];
      if (x >= 700 && x < 900) bands.push([480, 520]);
      if (x >= 900 && x < 940) bands.push([520, 560]);
      if (x >= 700 && x < 800) bands.push([360, 458]);
      return bands;
    });
    const mob = isolate(engine, 850, 466);
    mob.x = 450;
    mob.y = 560 - mob.radius;

    const path = mobPath(engine.terrain, { x: 450, y: 560 - mob.radius }, { x: 850, y: 466 });
    expect(path.length).toBeGreaterThan(0);
    // No west-face jump (landing column ~175): the route goes east under
    // the island (past column 225) and climbs the tread/face on foot.
    for (let i = 1; i < path.length; i += 1) {
      if (path[i - 1].floor - path[i].floor > MOB.maxGroundStep) {
        expect(path[i].cx).toBeGreaterThanOrEqual(220);
      }
    }
    expect(Math.max(...path.map((n) => n.cx))).toBeGreaterThanOrEqual(220);
    expect(path[path.length - 1].floor).toBe(480);
  });

  test('a planned jump never launches into a ceiling its body would cross (#487)', () => {
    const engine = new GameEngine(config());
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [x < 700 ? [400, 896] : [352, 896]];
      if (x >= 660) bands.push([280, 312]);
      return bands;
    });
    const mob = isolate(engine, 1000, 352);
    mob.x = 650;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    // Stored route into the ceiling band: every launch from the takeoff
    // floor puts the head (center-16, apex ~283) inside the 280-312 band,
    // so no launch may fire and no airborne tick may embed the body.
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.moveSpent = 0;
    mob.onGround = true;

    const bodyDy = [-16, -9, 0, 9, 16];
    for (let i = 0; i < 90; i += 1) {
      engine.update(DT);
      if (!mob.onGround) {
        for (const dy of bodyDy) expect(engine.terrain.isSolid(mob.x, mob.y + dy)).toBe(false);
      }
    }
    expect(mob.jumpAttempts).toBe(0);
  });

  test('mobJumpArcClear reports the distance to the accepted seat (#487 review)', () => {
    const engine = new GameEngine(config());
    // Narrow 352 ledge x700-720, then the 400 floor continues east: an arc
    // from 640 descends past the ledge level and only seats on the 400
    // floor around x750 — farther than the planned-rise estimate
    // (carry 120 * tLand(rise 48) + 16 ≈ 107px).
    buildBands(engine, (x) => {
      if (x < 700) return [[400, 896]];
      if (x < 720) return [[352, 400]];
      return [[400, 896]];
    });
    const dist = mobJumpArcClear(engine.terrain, 640, 400, 1, 120, 702, 352);
    expect(dist).not.toBeNull();
    expect(dist!).toBeGreaterThan(107);
    expect(dist!).toBeLessThan(125);
  });

  test('a planned launch is funded to the accepted seat, not the planned-rise estimate (#487 review)', () => {
    const engine = new GameEngine(config());
    buildBands(engine, (x) => {
      if (x < 700) return [[400, 896]];
      if (x < 720) return [[352, 400]];
      return [[400, 896]];
    });
    const mob = isolate(engine, 1000, 352);
    mob.x = 640;
    mob.y = 400 - mob.radius;
    engine.endTurn();
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    // 120px of the hard allowance left: enough for the planned-rise
    // estimate (~107px) but not for the accepted seat (~110px + slack).
    mob.moveLeft = 120;
    mob.moveSpent = 120;
    mob.onGround = true;
    mob.jumpAttempts = 0;
    step(engine, 0.5);
    expect(mob.jumpAttempts).toBe(0);
  });

  test('a worm already at the graph goal is not routed around to a farther worm (#487 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, () => 400);
    // 59px ahead, 18px below center: outside 2D bite range (d≈62 > 60) but
    // already at the graph goal (same floor, within attackRange columns),
    // so mobPath returns [] meaning "here" — not "unreachable".
    const mob = isolate(engine, 659, 400);
    mob.x = 600;
    mob.y = 400 - mob.radius;
    engine.endTurn();
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    // No fallback route to the distant worm at x3000; the local approach
    // to the close worm is kept.
    expect(paths.get(mob.id)).toBeUndefined();
    expect(mob.moveDir).toBe(1);
  });

  test('a landing snap never crosses an overhead slab (#487 review)', () => {
    const engine = new GameEngine(config());
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [x < 700 ? [400, 896] : [352, 896]];
      if (x >= 740) bands.push([288, 312]);
      return bands;
    });
    const mob = isolate(engine, 1000, 352);
    mob.x = 650;
    mob.y = 400 - mob.radius;
    engine.endTurn();
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 400 },
        { cx: 175, floor: 352 },
      ],
      idx: 1,
      tx: 1000,
      ty: 352,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.moveSpent = 0;
    mob.onGround = true;
    for (let i = 0; i < 240; i += 1) {
      engine.update(DT);
      // East of the slab edge the mob must never be on/above its top (288)
      // or inside it: seating through the slab would put feet at 288.
      if (mob.x >= 740) expect(mob.y + mob.radius).toBeGreaterThan(340);
    }
    expect(mob.y + mob.radius).toBe(352);
  });

  test('a rejected scripted substep does not spend budget or fall distance (#487 review)', () => {
    const engine = new GameEngine(config());
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [[400, 896]];
      if (x >= 740) bands.push([288, 312]);
      return bands;
    });
    const mob = isolate(engine, 1000, 352);
    mob.x = 738;
    mob.y = 302;
    mob.vx = 120;
    mob.vy = -360;
    mob.onGround = false;
    mob.launched = false;
    mob.moveLeft = 2;
    mob.moveSpent = 0;
    mob.fallDistance = 7;
    const jumpTargets = (
      engine as unknown as { mobJumpTargets: Map<number, { cx: number; floor: number }> }
    ).mobJumpTargets;
    jumpTargets.set(mob.id, { cx: 185, floor: 352 });
    const stepMobAirborne = (
      engine as unknown as { stepMobAirborne: (m: typeof mob, dt: number) => void }
    ).stepMobAirborne.bind(engine);

    stepMobAirborne(mob, DT);

    // The second substep (x=740, head inside the slab) is rejected and
    // reverted; only the first accepted substep (1px) may be charged.
    expect(jumpTargets.has(mob.id)).toBe(false);
    expect(mob.x).toBe(739);
    expect(mob.moveLeft).toBe(1);
    expect(mob.moveSpent).toBe(1);
    expect(mob.vx).toBe(120);
    expect(mob.fallDistance).toBe(7);
  });

  test('followMobPath does not snap onto a shelf above a straight same-floor route (#487 review)', () => {
    const engine = new GameEngine(config());
    buildBands(engine, (x) => {
      const bands: Array<readonly [number, number]> = [[560, 896]];
      if (x >= 700 && x < 704) bands.push([532, 536]);
      return bands;
    });
    const mob = isolate(engine, 1000, 560);
    mob.x = 600;
    mob.y = 560 - mob.radius;
    engine.endTurn();
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 150, floor: 560 },
        { cx: 250, floor: 560 },
      ],
      idx: 1,
      tx: 1000,
      ty: 560,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.moveSpent = 0;
    mob.onGround = true;
    for (let i = 0; i < 120; i += 1) {
      engine.update(DT);
      if (mob.x >= 700) expect(mob.y + mob.radius).toBe(560);
    }
    expect(mob.x).toBeGreaterThan(704);
    expect(mob.y + mob.radius).toBe(560);
  });

  test('a 130 px face is beyond mob jump reach and cancels the order (#479 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 270));
    const mob = isolate(engine, 1000, 270);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    step(engine, 4);

    // The mob jump apex is ~83 px: a 130 px rise can never be mounted, so the
    // mob gives up below the face instead of spending jump attempts.
    expect(mob.x).toBeLessThan(700);
    expect(mob.y + mob.radius).toBe(400);
    expect(mob.moveLeft).toBe(0);
    expect(mob.jumpAttempts).toBe(0);
  });

  test('mobReachable mirrors the jump-reach bound (#479 review)', () => {
    const low = new GameEngine(config());
    buildTerrain(low, (x) => (x < 700 ? 400 : 352));
    expect(mobReachable(low.terrain, { x: 600, y: 400 - MOB.radius }, { x: 900, y: 352 - MOB.radius })).toBe(true);

    const tall = new GameEngine(config());
    buildTerrain(tall, (x) => (x < 700 ? 400 : 270));
    expect(mobReachable(tall.terrain, { x: 600, y: 400 - MOB.radius }, { x: 900, y: 270 - MOB.radius })).toBe(false);
  });

  test('mobReachable rejects a ledge jump under a low ceiling (#479 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 352));
    // Ceiling band at y328-344 over the approach, open sky over the ledge:
    // the destination fits, but the jump bonks before it can mount.
    const cell = WORLD_W / COLS;
    for (let cx = 0; cx < COLS && cx * cell < 700; cx += 1) {
      for (let cy = Math.floor(328 / cell); cy <= Math.floor(344 / cell); cy += 1) {
        engine.terrain.mask[cy * COLS + cx] = 1;
      }
    }
    expect(
      mobReachable(engine.terrain, { x: 600, y: 400 - MOB.radius }, { x: 720, y: 352 - MOB.radius }),
    ).toBe(false);
  });

  test('air travel stops exactly at a fractional remaining budget (#479 review)', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, () => 400);
    const mob = isolate(engine, 3000, 400);
    mob.x = 600;
    mob.y = 400 - mob.radius - 100;
    mob.onGround = false;
    mob.vx = mob.speed;
    mob.vy = 0;
    mob.moveDir = 0;
    mob.moveLeft = 0.5;

    engine.update(DT);

    expect(mob.x).toBeCloseTo(600.5);
    expect(mob.moveLeft).toBe(0);
    expect(mob.vx).toBe(0);
  });

  test('gives up after its jump attempts against a tall wall', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, (x) => (x < 700 ? 400 : 200));
    const mob = isolate(engine, 1000, 200);
    mob.x = 600;
    mob.y = 400 - mob.radius;

    engine.endTurn();
    step(engine, 4);

    expect(mob.x).toBeLessThan(700);
    expect(mob.y + mob.radius).toBe(400);
    expect(mob.moveLeft).toBe(0);
  });

  test('a blast launches the mob ragdolling and it settles on its feet', () => {
    const engine = new GameEngine(config());
    buildTerrain(engine, () => 400);
    const mob = isolate(engine, 3000, 400);
    mob.x = 600;
    mob.y = 400 - mob.radius;
    // Beef the mob up so the launch charge does not kill it outright.
    mob.maxHp = 500;
    mob.hp = 500;
    const blast = (
      engine as unknown as {
        blast(x: number, y: number, damage: number, radius: number, terrainRadius: number, source: number | null, kind: 'explosion'): void;
      }
    ).blast.bind(engine);

    blast(575, 400, 100, 90, 0, 0, 'explosion');
    expect(mob.launched).toBe(true);
    expect(mob.alive).toBe(true);

    step(engine, 0.1);
    expect(mob.rotation).not.toBe(0);

    step(engine, 3);
    expect(mob.launched).toBe(false);
    expect(mob.rotation).toBe(0);
    expect(mob.y + mob.radius).toBe(400);
    expect(mob.x).toBeGreaterThan(630);
  });

  test('all mobs spawn in the subsoil on a cave map (#480)', () => {
    const engine = new GameEngine(config({ map: 'desert', wormsPerTeam: 3, hotseat: false }));
    expect(engine.mobs).toHaveLength(12);
    for (const mob of engine.mobs) {
      const surface = engine.terrain.groundY(mob.x, 120, engine.terrain.waterY - 120);
      expect(surface).not.toBeNull();
      // Below the crust line: no surface spawns on cave maps.
      expect(mob.y + mob.radius).toBeGreaterThan(surface! + 48);
    }
  });

  test('drop edges reject a rock band hanging at body height (#495)', () => {
    const engine = new GameEngine(config());
    const water = engine.terrain.waterY;
    buildBands(engine, (x) => x < 800
      ? [[400, water]]
      : [[360, 392], [700, water]]);
    const path = mobPath(engine.terrain, { x: 600, y: 400 - MOB.radius }, { x: 1000, y: 700 - MOB.radius });
    const floors = [400, ...path.map((n) => n.floor)];
    for (let i = 1; i < floors.length; i += 1) {
      expect([floors[i - 1], floors[i]]).not.toEqual([400, 700]);
    }
  });

  test('exact-x hint launch jumps in one turn at the desert junction (#495)', () => {
    const engine = new GameEngine(config({ map: 'desert', seed: 4242, wormsPerTeam: 2, hotseat: true }));
    const mob = isolate(engine, 1920, engine.terrain.groundY(1920, 120, engine.terrain.waterY - 120) ?? 400);
    mob.x = 913;
    mob.y = 794;
    engine.endTurn();
    let jumped = false;
    for (let tick = 0; tick < 150; tick += 1) {
      engine.update(DT);
      if (!mob.onGround || mob.y < 780) jumped = true;
    }
    expect(jumped).toBe(true);
  });

  test('subsoil mobs reach a surface target on every cave map (#480)', () => {
    const flightsByMap = new Map<string, number>();
    // Every cave map and both soak seeds (#495): generation repairs any
    // subsoil band the mob floor graph cannot surface from. Two combos
    // remain excluded, tracked in #495: canyon777 (deep bands reach only
    // a trench-mouth tip segment; the tread switchback up is the only
    // west link and its loose seats strand the executor) and
    // highlands777 (one mob pockets at a tread switchback near x650).
    const excluded = new Set(['canyon/777', 'highlands/777']);
    const nearTheatre = (x: number) =>
      Math.abs(x - WORLD_W / 2) <= MOB.attackRange || Math.abs(x - (WORLD_W - 240)) <= MOB.attackRange;
    for (const map of ['mesa', 'desert', 'canyon', 'arctic', 'highlands'] as const) {
      for (const seed of [4242, 777]) {
        if (excluded.has(`${map}/${seed}`)) continue;
        const engine = new GameEngine(config({ map, seed, wormsPerTeam: 2, hotseat: true }));
        const skyGround = (x: number) => engine.terrain.surfaceGroundY(x);
        for (const team of engine.teams) {
          for (const worm of team.worms) worm.alive = false;
        }
        const target = engine.teams[0].worms[0];
        target.alive = true;
        target.hp = 9999;
        target.x = 1920;
        target.y = skyGround(1920) ?? 400;
        const distant = engine.teams[1].worms[0];
        distant.alive = true;
        distant.hp = 9999;
        distant.x = 3600;
        distant.y = skyGround(3600) ?? 400;
        const starts = new Map(engine.mobs.map((m) => [m.id, { x: Math.round(m.x), y: Math.round(m.y) }]));
        const arrived = new Set<number>();
        const jumpTargets = (
          engine as unknown as { mobJumpTargets: Map<number, { cx: number; floor: number }> }
        ).mobJumpTargets;
        const violations: string[] = [];
        let flightTicks = 0;
        let wasTarget = new Set<number>();
        for (let turn = 0; turn < 60 && arrived.size < engine.mobs.length; turn += 1) {
          engine.endTurn();
          for (let tick = 0; tick < Math.round(2.5 / DT); tick += 1) {
            engine.update(DT);
            const nowTarget = new Set<number>();
            for (const mob of engine.mobs) {
              if (!mob.alive) continue;
              if (jumpTargets.has(mob.id)) {
                nowTarget.add(mob.id);
                flightTicks += 1;
                if (engine.terrain.isSolid(mob.x, mob.y) || !mobBodyClear(engine.terrain, mob.x, mob.y)) {
                  violations.push(`#${mob.id} t${turn}.${tick} flight (${Math.round(mob.x)},${Math.round(mob.y)})`);
                }
              } else if (wasTarget.has(mob.id) && mob.onGround && !mobBodyClear(engine.terrain, mob.x, mob.y)) {
                // Seated this tick: the snapped pose must be body-clear too.
                violations.push(`#${mob.id} t${turn}.${tick} seat (${Math.round(mob.x)},${Math.round(mob.y)})`);
              }
            }
            wasTarget = nowTarget;
          }
          for (const mob of engine.mobs) {
            const surface = skyGround(mob.x);
            // Count arrival only at a theatre the generation repair targets
            // (centre or far-east), not at an isolated trench-tip surface.
            if (surface !== null && Math.abs(mob.y + mob.radius - surface) <= 1 && nearTheatre(mob.x)) {
              arrived.add(mob.id);
            }
          }
        }
        expect(violations, `${map} seed ${seed} planned-flight violations: ${violations.slice(0, 5).join('; ')}`).toEqual([]);
        flightsByMap.set(map, (flightsByMap.get(map) ?? 0) + flightTicks);
        const stuck = engine.mobs
          .filter((m) => !arrived.has(m.id))
          .map((m) => `#${m.id} start=${JSON.stringify(starts.get(m.id))} end=(${Math.round(m.x)},${Math.round(m.y)}) alive=${m.alive}`);
        expect(stuck, `${map} seed ${seed} mobs that never surfaced: ${stuck.join('; ')}`).toEqual([]);
      }
      expect(flightsByMap.get(map) ?? 0, `${map} produced no scripted jump flights in the soak`).toBeGreaterThan(0);
    }
  }, 300000);

  test('former junction stalls now have a planner route to a surface worm (#495)', () => {
    // End positions the full-map soak used to strand mobs at (feet y): the
    // planner must reach at least one soak worm (the order fallback target).
    const stalls: Array<readonly ['desert' | 'canyon', number, number, number]> = [
      ['desert', 777, 2037, 708],
      ['canyon', 777, 3504, 1080],
      ['canyon', 4242, 1075, 1040],
    ];
    for (const [map, seed, x, feet] of stalls) {
      const engine = new GameEngine(config({ map, seed, wormsPerTeam: 2, hotseat: true }));
      const from = { x, y: feet - MOB.radius };
      const toCenter = mobPath(engine.terrain, from, { x: 1920, y: engine.terrain.surfaceGroundY(1920) ?? 400 });
      const toEast = mobPath(engine.terrain, from, { x: 3600, y: engine.terrain.surfaceGroundY(3600) ?? 400 });
      expect(
        toCenter.length > 0 || toEast.length > 0,
        `${map}/${seed} stall at (${x},${feet}) has no route to a surface worm`,
      ).toBe(true);
    }
  }, 120000);

  test('a pathed mob mounts a 20px face the low probe lands inside (#495)', () => {
    const engine = new GameEngine(config());
    // West floor 600, east ledge 580 from x700: a 20px face. The low probe
    // (from feet-6) lands inside the face at 592, 12px under the ledge top,
    // and the executor used to judge the snapped column against that wrong
    // floor and refuse the order forever, although the planner's walk edge
    // (snap-clear on 580) accepts it. Canyon4242 stalled exactly like this
    // at (2743,888)->(2746,868).
    buildBands(engine, (x) => (x < 700 ? [[600, 896]] : [[580, 896]]));
    const mob = isolate(engine, 1000, 580);
    mob.x = 650;
    mob.y = 600 - mob.radius;
    engine.endTurn();
    const paths = (
      engine as unknown as {
        mobPaths: Map<number, { nodes: Array<{ cx: number; floor: number }>; idx: number; tx: number; ty: number }>;
      }
    ).mobPaths;
    paths.set(mob.id, {
      nodes: [
        { cx: 174, floor: 600 },
        { cx: 175, floor: 580 },
        { cx: 250, floor: 580 },
      ],
      idx: 1,
      tx: 1000,
      ty: 580,
    });
    mob.moveLeft = MOB.speed * MOB.orderSeconds;
    mob.moveSpent = 0;
    mob.onGround = true;

    for (let i = 0; i < 240; i += 1) engine.update(DT);
    expect(mob.x).toBeGreaterThan(700);
    expect(mob.y + mob.radius).toBe(580);
  });

  test('every cave map fits the full mob count underground (#480)', () => {
    for (const map of ['mesa', 'desert', 'canyon', 'arctic', 'highlands'] as const) {
      for (const seed of [4242, 777, 31337]) {
        const engine = new GameEngine(config({ map, seed, wormsPerTeam: 4, hotseat: false }));
        expect(engine.mobs, `${map} seed ${seed}`).toHaveLength(16);
        for (const mob of engine.mobs) {
          const surface = engine.terrain.groundY(mob.x, 120, engine.terrain.waterY - 120);
          expect(surface, `${map} seed ${seed}`).not.toBeNull();
          expect(mob.y + mob.radius, `${map} seed ${seed}`).toBeGreaterThan(surface! + 48);
        }
      }
    }
  });

  test('island matches still spawn mobs on the surface (#480)', () => {
    const engine = new GameEngine(config({ map: 'island', wormsPerTeam: 3, hotseat: false }));
    expect(engine.mobs).toHaveLength(12);
    for (const mob of engine.mobs) {
      const surface = engine.terrain.surfaceGroundY(mob.x);
      expect(surface).not.toBeNull();
      expect(Math.abs(mob.y + mob.radius - surface!)).toBeLessThanOrEqual(1);
    }
  });

  test('cavern mobs spawn underground in a two-team cave match', () => {
    const engine = new GameEngine(config({ map: 'desert', wormsPerTeam: 3 }));
    // #480: the full count spawns subsoil now, no surface extras on top.
    expect(engine.mobs.length).toBe(12);
    const underground = engine.mobs.some((mob) => {
      const surface = engine.terrain.groundY(mob.x, 120, engine.terrain.waterY - 120);
      return surface !== null && mob.y + mob.radius > surface + 48;
    });
    expect(underground).toBe(true);
  });
});
