import { describe, expect, test } from 'vitest';
import { GameEngine } from '../../src/game/engine';
import { CAVE_MOB_GAP, CAVE_TEAM_GAP, WORM } from '../../src/game/config';
import type { MapId, MatchConfig, Worm } from '../../src/game/types';

const DT = 1 / 60;
const MAPS: MapId[] = ['mesa', 'desert', 'arctic', 'canyon'];
const SEEDS = [424242, 777];

const config = (overrides: Partial<MatchConfig> = {}): MatchConfig => ({
  turnSeconds: 45,
  wind: 'light',
  difficulty: 'veteran',
  seed: 424242,
  wormsPerTeam: 3,
  ...overrides,
});

const allWorms = (engine: GameEngine): Worm[] => engine.teams.flatMap((team) => team.worms);
const caveWorms = (engine: GameEngine): Worm[] =>
  [...engine.caveTeams.keys()].flatMap((team) => engine.teams[team].worms);
const deep = (engine: GameEngine, worm: Worm): boolean => worm.y > engine.terrain.surfaceY(worm.x) + 40;

describe('cave spawns: multi-team matches use the caverns', () => {
  test('3 and 4 team matches put whole teams underground', () => {
    let caveTeamsSeen = 0;
    for (const map of MAPS) {
      for (const seed of SEEDS) {
        for (const teamCount of [3, 4] as const) {
          const engine = new GameEngine(config({ map, seed, teamCount }));
          const tag = `${map} seed ${seed} teams ${teamCount}`;
          caveTeamsSeen += engine.caveTeams.size;
          for (const team of engine.teams) {
            const chamber = engine.caveTeams.get(team.id);
            const buried = team.worms.filter((worm) => deep(engine, worm));
            if (chamber) {
              expect(buried.length, `${tag} team ${team.id} is whole underground`).toBe(team.worms.length);
              for (const worm of team.worms) {
                expect(Math.abs(worm.x - chamber.x), `${tag} team ${team.id} worm ${worm.id} inside chamber`).toBeLessThanOrEqual(chamber.width / 2 + 20);
                expect(Math.abs(worm.y - chamber.y), `${tag} team ${team.id} worm ${worm.id} on chamber floor`).toBeLessThanOrEqual(30);
              }
            }
            expect(team.worms.length, `${tag} team ${team.id} roster intact`).toBe(3);
          }
        }
      }
    }
    // Some map/seed combination must actually exercise the cave lottery.
    expect(caveTeamsSeen).toBeGreaterThan(0);
  });

  test('underground teams and mobs keep their distances from everything', () => {
    for (const map of MAPS) {
      for (const seed of SEEDS) {
        const engine = new GameEngine(config({ map, seed, teamCount: 4 }));
        const tag = `${map} seed ${seed}`;
        const worms = allWorms(engine);
        const buried = caveWorms(engine);
        // The worm body is 22 px wide: the centre column alone is not enough.
        for (const worm of buried) {
          expect(
            engine.terrain.isSolid(worm.x - WORM.radius, worm.y - 11) || engine.terrain.isSolid(worm.x + WORM.radius, worm.y - 11),
            `${tag} worm ${worm.id} body clear`,
          ).toBe(false);
        }
        // Teams in the subsoil stay a fair distance apart.
        for (let i = 0; i < buried.length; i += 1) {
          for (let j = i + 1; j < buried.length; j += 1) {
            const a = buried[i];
            const b = buried[j];
            if (a.teamId === b.teamId) {
              expect(Math.hypot(a.x - b.x, a.y - b.y), `${tag} same team spacing`).toBeGreaterThanOrEqual(22);
            } else {
              expect(Math.abs(a.x - b.x), `${tag} teams ${a.teamId}/${b.teamId} gap`).toBeGreaterThanOrEqual(CAVE_TEAM_GAP);
            }
          }
        }
        // No cavern mob sits on a team's face.
        const caveMobs = engine.mobs.filter((mob) => mob.y > engine.terrain.surfaceY(mob.x) + 40);
        for (const mob of caveMobs) {
          for (const worm of buried) {
            expect(Math.hypot(mob.x - worm.x, mob.y - worm.y), `${tag} mob ${mob.id} vs worm ${worm.id}`).toBeGreaterThanOrEqual(CAVE_MOB_GAP);
          }
        }
        // Cavern mobs and loot never overlap.
        for (const mob of caveMobs) {
          expect(engine.terrain.isSolid(mob.x, mob.y), `${tag} mob ${mob.id} not embedded`).toBe(false);
          for (const item of engine.loot) {
            expect(Math.hypot(mob.x - item.x, mob.y - item.y), `${tag} mob ${mob.id} vs loot ${item.id}`).toBeGreaterThanOrEqual(48);
          }
        }
        // Mines stay off every worm.
        for (const item of engine.loot) {
          for (const worm of worms) {
            expect(Math.hypot(item.x - worm.x, item.y - worm.y), `${tag} ${item.kind} ${item.id} vs worm ${worm.id}`).toBeGreaterThanOrEqual(48);
          }
        }
        // Mobs never stack.
        for (let i = 0; i < engine.mobs.length; i += 1) {
          for (let j = i + 1; j < engine.mobs.length; j += 1) {
            expect(Math.hypot(engine.mobs[i].x - engine.mobs[j].x, engine.mobs[i].y - engine.mobs[j].y), `${tag} mobs ${i}/${j}`).toBeGreaterThanOrEqual(48);
          }
        }
      }
    }
  });

  test('every underground spawn reaches a trench mouth', () => {
    for (const map of MAPS) {
      for (const seed of SEEDS) {
        const engine = new GameEngine(config({ map, seed, teamCount: 4 }));
        const terrain = engine.terrain;
        for (const worm of caveWorms(engine)) {
          const seen = new Set<string>();
          const queue: Array<[number, number]> = [[Math.round(worm.x), Math.round(worm.y - 12)]];
          let escaped = false;
          while (queue.length > 0 && !escaped) {
            const [x, y] = queue.pop()!;
            if (x < 0 || x >= 3840 || y < 0 || y >= terrain.waterY) continue;
            const key = `${x},${y}`;
            if (seen.has(key)) continue;
            seen.add(key);
            if (terrain.isSolid(x, y)) continue;
            for (const shaft of terrain.shafts) {
              if (Math.abs(x - shaft) <= 12 && y <= terrain.surfaceY(shaft) + 12) escaped = true;
            }
            queue.push([x - 4, y], [x + 4, y], [x, y - 4], [x, y + 4]);
          }
          expect(escaped, `${map} seed ${seed} worm ${worm.id} can leave the cave`).toBe(true);
        }
      }
    }
  }, 20_000);

  test('an AI team spawned underground completes a turn', () => {
    let tested = 0;
    for (const map of ['mesa', 'arctic'] as const) {
      for (const seed of [424242, 777, 10]) {
        const engine = new GameEngine(config({ map, seed, teamCount: 4, humanCount: 1, turnSeconds: 1 }));
        const caveTeam = [...engine.caveTeams.keys()].find((team) => engine.teams[team].isAi);
        if (caveTeam === undefined) continue;
        tested += 1;
        // Walk the rotation until the cave team is the one playing.
        let guard = 0;
        while (engine.activeTeam !== caveTeam && engine.phase !== 'gameover' && guard++ < 60 * 120) engine.update(DT);
        expect(engine.activeTeam, `${map} seed ${seed} reached the cave team`).toBe(caveTeam);
        const startTurn = engine.turn;
        while (engine.turn === startTurn && guard++ < 60 * 120 && engine.phase !== 'gameover') engine.update(DT);
        expect(engine.turn, `${map} seed ${seed} cave AI team advanced the turn`).toBeGreaterThan(startTurn);
        for (const team of engine.teams) {
          for (const worm of team.worms) {
            if (!worm.alive || !worm.onGround) continue;
            expect(engine.terrain.isSolid(worm.x, worm.y - 12), `${map} seed ${seed} worm ${worm.id} chest clear`).toBe(false);
          }
        }
      }
    }
    expect(tested, 'at least one cave team was AI-controlled').toBeGreaterThan(0);
  });

  test('a cave team is not attacked before its first turn', () => {
    // Seed 26 is a case where a cavern mob would bite team 3 before it played.
    const engine = new GameEngine(config({ map: 'arctic', seed: 26, teamCount: 4, humanCount: 1, turnSeconds: 1 }));
    const caveTeam = [...engine.caveTeams.keys()].find((team) => engine.teams[team].isAi);
    expect(caveTeam).toBeDefined();
    const hp = engine.teams[caveTeam!].worms.map((worm) => worm.hp);
    let guard = 0;
    while (engine.activeTeam !== caveTeam && engine.phase !== 'gameover' && guard++ < 60 * 120) engine.update(DT);
    expect(engine.activeTeam).toBe(caveTeam);
    expect(engine.teams[caveTeam!].worms.map((worm) => worm.hp)).toEqual(hp);
  });

  test('two-team matches keep every worm out of the caverns', () => {
    for (const map of MAPS) {
      const engine = new GameEngine(config({ map, seed: 424242, teamCount: 2 }));
      expect(engine.caveTeams.size).toBe(0);
      for (const worm of allWorms(engine)) {
        for (const chamber of engine.terrain.chambers) {
          const inside = Math.abs(worm.x - chamber.x) <= chamber.width / 2 + 20 && Math.abs(worm.y - chamber.y) <= 30;
          expect(inside, `${map} worm ${worm.id} not in chamber ${chamber.x}`).toBe(false);
        }
      }
    }
  });

  test('same seed, same spawns', () => {
    const a = new GameEngine(config({ map: 'canyon', seed: 777, teamCount: 4 }));
    const b = new GameEngine(config({ map: 'canyon', seed: 777, teamCount: 4 }));
    expect(allWorms(a).map((w) => [w.x, w.y])).toEqual(allWorms(b).map((w) => [w.x, w.y]));
    expect(a.mobs.map((m) => [m.x, m.y])).toEqual(b.mobs.map((m) => [m.x, m.y]));
  });
});
