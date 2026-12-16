import { Application, ColorMatrixFilter, Container, Graphics, Sprite, Text, Texture, Ticker } from 'pixi.js';
import { ACTION, MOB, SIGHT, SPEECH, WEAPONS, WORM, WORLD_H, WORLD_W, arenaScale, windLabel } from './config';
import { aimPoint } from './aim';
import type { GameEngine, Mob } from './engine';
import type { GameEvent, GameSnapshot, WeaponId, Worm } from './types';
import { previewFlight } from './ai';
import { TerrainPainter } from './terrain-painter';
import { CELL, COLS, mulberry32 } from './terrain';
import { paintBackdrop } from './sky';
import { readPixiColor } from './canvasPalette';
import { GAMEPLAY_COLOR_TOKENS, MAP_SCENE_TOKENS } from './palette';
import { SpeechQueue, type SpeechContext, type SpeechView } from './speech';
import { SpeechBubble } from './speech-bubble';

const FONT_DISPLAY = 'Anton, Impact, sans-serif';
const FONT_BODY = '"Space Grotesk", system-ui, sans-serif';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: number;
  gravity: number;
  shape: 'circle' | 'ring';
  growth: number;
}

interface FloatText {
  view: Text;
  vy: number;
  life: number;
}

interface CaveMote {
  view: Sprite;
  homeX: number;
  homeY: number;
  spread: number;
  vx: number;
  vy: number;
  phase: number;
  life: number;
  maxLife: number;
  alpha: number;
  sway: number;
  twinkle: number;
}

/** How each biome's cave motes move: rise (px/s, negative floats up), sway (px), twinkle rate. */
const MOTE_STYLE: Record<string, { rise: number; sway: number; twinkle: number }> = {
  island: { rise: -7, sway: 8, twinkle: 1.4 },
  mesa: { rise: -2, sway: 4, twinkle: 0.5 },
  desert: { rise: -2, sway: 5, twinkle: 0.4 },
  canyon: { rise: -10, sway: 6, twinkle: 1.8 },
  arctic: { rise: 3, sway: 7, twinkle: 0.9 },
};

/** Per-weapon trail look; indexed by `Projectile.weapon`. */
const PROJECTILE_TRAILS: Partial<Record<WeaponId, { color: number; size: number; life: number }>> = {
  bazooka: { color: 0xffa34d, size: 2.8, life: 0.42 },
  grenade: { color: 0xb8d77e, size: 1.9, life: 0.32 },
  shotgun: { color: 0xf2d8b4, size: 1.2, life: 0.12 },
  dynamite: { color: 0xff6b5b, size: 2.2, life: 0.38 },
};

class WormView {
  readonly root = new Container();
  private readonly body = new Graphics();
  private readonly heldWeapon = new Graphics();
  private readonly bar = new Graphics();
  private readonly marker = new Graphics();
  private readonly label: Text;
  private readonly hpText: Text;
  private lastFacing = 1;
  private lastLaunched = false;
  private lastWeapon: WeaponId | null = null;
  private lastHp = -1;
  private lastActive = false;
  private lastVest = -1;
  private readonly flash = new ColorMatrixFilter();
  private flashLeft = 0;
  private bob = Math.random() * Math.PI * 2;
  /** Team index: selects the body pattern so teams differ beyond hue (#473). */
  private readonly pattern: number;

  constructor(worm: Worm, color: number, name: string, pattern: number) {
    this.pattern = pattern;
    this.body.pivot.set(0, -15);
    this.body.position.set(0, -15);
    this.root.addChild(this.body);
    this.root.addChild(this.heldWeapon);
    this.root.addChild(this.bar);
    this.root.addChild(this.marker);
    this.label = new Text({
      text: name,
      style: {
        fontFamily: FONT_BODY,
        fontSize: 11,
        fontWeight: '600',
        fill: 0xf4ead7,
        stroke: { color: 0x0d1114, width: 3 },
      },
    });
    this.label.anchor.set(0.5, 1);
    this.label.position.set(0, -46);
    this.root.addChild(this.label);

    this.hpText = new Text({
      text: '',
      style: { fontFamily: FONT_BODY, fontSize: 9, fontWeight: '700', fill: 0xf4ead7 },
    });
    this.hpText.anchor.set(0.5, 0);
    this.hpText.position.set(0, -43);
    this.root.addChild(this.hpText);

    this.flash.tint(0xff6b5b);
    this.drawWorm(color, 1, false, pattern);
  }

  private drawWorm(color: number, facing: number, launched = false, pattern = 0): void {
    const g = this.body;
    g.clear();
    // Ground shadow.
    g.ellipse(2, 2, 14, 4).fill({ color: 0x000000, alpha: 0.3 });

    // L-shape body: base curves back on the ground, head/chest point up and forward.
    // Built from overlapping ellipses for a smooth cylindrical read.
    const segments: Array<{ x: number; y: number; rx: number; ry: number }> = launched
      ? [
          // Flailing: stretched out.
          { x: -6, y: -4, rx: 7, ry: 5 },
          { x: 0, y: -10, rx: 6, ry: 5 },
          { x: 6, y: -16, rx: 6, ry: 5 },
          { x: 10, y: -22, rx: 5, ry: 5 },
        ]
      : [
          // Resting L-shape: base back, head forward/up.
          { x: -4, y: -2, rx: 7, ry: 5 },
          { x: 0, y: -9, rx: 6, ry: 5 },
          { x: 4, y: -17, rx: 6, ry: 5 },
          { x: 6, y: -24, rx: 5, ry: 5 },
        ];

    for (const seg of segments) {
      g.ellipse(seg.x, seg.y, seg.rx, seg.ry).fill(color);
      g.ellipse(seg.x, seg.y, seg.rx, seg.ry).stroke({ width: 1.5, color: 0x15201f, alpha: 0.7 });
    }
    // Soft highlight on top segments.
    g.ellipse(2, -12, 4, 2).fill({ color: 0xffffff, alpha: 0.22 });
    // Team pattern (#473): redundant shape coding so teams stay distinct
    // under deuteranopia and even if two teams share a hue.
    if (pattern === 1) {
      g.ellipse(-3, -7, 6.5, 2.4).fill({ color: 0x101a1c, alpha: 0.65 });
      g.ellipse(3, -16, 6, 2.4).fill({ color: 0x101a1c, alpha: 0.65 });
    } else if (pattern === 2) {
      g.circle(-5, -5, 2.2).fill({ color: 0xffffff, alpha: 0.9 });
      g.circle(0, -12, 2.2).fill({ color: 0xffffff, alpha: 0.9 });
      g.circle(6 + facing * 2, -29, 2.2).fill({ color: 0xffffff, alpha: 0.9 });
    } else if (pattern === 3) {
      g.moveTo(-7, -10.5).lineTo(7, -17.5).stroke({ width: 4, color: 0xf4ead7, alpha: 0.95 });
    }
    // Team-colored belt on the middle segment.
    g.roundRect(-2, -12, 8, 3, 1.5).fill({ color, alpha: 0.92 });
    // Tail coil on the ground.
    g.ellipse(-9, -1, 5, 3).fill(color);
    g.ellipse(-9, -1, 5, 3).stroke({ width: 1.2, color: 0x15201f, alpha: 0.7 });
    // Head (bulbous front segment).
    g.circle(6 + facing * 2, -26, 7).fill(color);
    g.circle(6 + facing * 2, -26, 7).stroke({ width: 1.5, color: 0x15201f, alpha: 0.8 });
    // Large cartoon eyes, closely spaced, tiny pupils.
    const eyeX = 4 + facing * 2;
    g.circle(eyeX - 3, -27, 4.2).fill(0xfdf6e6);
    g.circle(eyeX + 3, -27, 4.2).fill(0xfdf6e6);
    // Headband drawn after the eye whites so its team mark is not covered by
    // the eyes (#474 review); pupils and catchlights still draw last.
    g.roundRect(0 + facing * 2, -31, 12, 4, 2).fill(pattern === 0 ? 0x101a1c : 0xf4ead7);
    if (pattern === 1) {
      g.rect(3 + facing * 2, -31, 2, 4).fill({ color: 0x101a1c, alpha: 0.85 });
      g.rect(7 + facing * 2, -31, 2, 4).fill({ color: 0x101a1c, alpha: 0.85 });
    } else if (pattern === 2) {
      g.circle(3 + facing * 2, -29, 1.1).fill({ color: 0x101a1c, alpha: 0.85 });
      g.circle(7 + facing * 2, -29, 1.1).fill({ color: 0x101a1c, alpha: 0.85 });
    } else if (pattern === 3) {
      g.moveTo(2 + facing * 2, -27.5).lineTo(10 + facing * 2, -30.5).stroke({ width: 1.6, color: 0x101a1c, alpha: 0.9 });
    }
    g.circle(eyeX - 3 + facing * 1.2, -27, 1.4).fill(0x12181a);
    g.circle(eyeX + 3 + facing * 1.2, -27, 1.4).fill(0x12181a);
    // Catchlights.
    g.circle(eyeX - 3.6 + facing * 1.2, -28, 0.6).fill(0xffffff);
    g.circle(eyeX + 2.4 + facing * 1.2, -28, 0.6).fill(0xffffff);
    // Small expressive mouth.
    g.moveTo(eyeX - 2, -22).lineTo(eyeX, -21).lineTo(eyeX + 2, -22).stroke({ width: 1.2, color: 0x35231d, alpha: 0.8 });
    this.lastFacing = facing;
  }

  sync(worm: Worm, color: number, active: boolean, canAct: boolean, dt: number, weapon: WeaponId | null): void {
    this.root.position.set(worm.x, worm.y);
    this.body.rotation = worm.rotation;
    this.heldWeapon.position.set(0, -16);
    this.heldWeapon.rotation = worm.aimAngle;
    if (weapon !== null && weapon !== this.lastWeapon) this.drawHeldWeapon(weapon);
    this.bob += dt * 4;
    if (worm.facing !== this.lastFacing || this.lastLaunched !== worm.launched) this.drawWorm(color, worm.facing, worm.launched, this.pattern);
    this.lastLaunched = worm.launched;
    this.root.alpha = worm.alive ? 1 : 0;
    this.root.visible = worm.alive;
    this.heldWeapon.visible = worm.alive && !worm.rope && weapon !== null;

    this.label.visible = worm.alive;
    this.hpText.visible = worm.alive;
    this.bar.visible = worm.alive;
    this.marker.visible = worm.alive && active;

    const vestMax = ACTION.maxVestPlates * ACTION.plateDurability;
    if (worm.hp !== this.lastHp || active !== this.lastActive || worm.vest !== this.lastVest) {
      // A hit flashes the worm; the filter only exists for those few frames.
      if (this.lastHp >= 0 && worm.hp < this.lastHp) {
        this.flashLeft = 0.18;
        this.root.filters = [this.flash];
      }
      this.lastHp = worm.hp;
      this.lastActive = active;
      this.lastVest = worm.vest;
      this.bar.clear();
      // Vest plates (#512): three blue segments above the hp bar, draining
      // left to right with remaining durability. Action mode only.
      if (vestMax > 0 && worm.vest > 0) {
        const segW = 34 / ACTION.maxVestPlates;
        for (let i = 0; i < ACTION.maxVestPlates; i += 1) {
          const segLeft = -17 + i * segW;
          const segDurability = Math.max(0, Math.min(ACTION.plateDurability, worm.vest - i * ACTION.plateDurability));
          const segRatio = segDurability / ACTION.plateDurability;
          this.bar.roundRect(segLeft, -44, segW - 1.5, 3, 1.5).fill({ color: 0x0a0f10, alpha: 0.7 });
          if (segRatio > 0) {
            this.bar.roundRect(segLeft + 0.5, -43.5, (segW - 2.5) * segRatio, 2, 1).fill(0x4da3ff);
          }
        }
      }
      this.bar.roundRect(-18, -38, 36, 4, 2).fill({ color: 0x0a0f10, alpha: 0.7 });
      const ratio = Math.max(0, worm.hp / worm.maxHp);
      const color = ratio > 0.55
        ? readPixiColor(GAMEPLAY_COLOR_TOKENS.success)
        : ratio > 0.25
          ? readPixiColor(GAMEPLAY_COLOR_TOKENS.warning)
          : readPixiColor(GAMEPLAY_COLOR_TOKENS.danger);
      this.bar.roundRect(-17, -37, 34 * ratio, 2, 1).fill(color);
      this.hpText.text = `${Math.ceil(worm.hp)}`;
      this.hpText.style.fill = ratio > 0.25
        ? readPixiColor(GAMEPLAY_COLOR_TOKENS.bone)
        : readPixiColor(GAMEPLAY_COLOR_TOKENS.damage);
    }
    if (this.flashLeft > 0) {
      this.flashLeft = Math.max(0, this.flashLeft - dt);
      if (this.flashLeft === 0) this.root.filters = [];
    }

    this.marker.clear();
    if (active) {
      const y = -58 + Math.sin(this.bob) * 3;
      this.marker.moveTo(-6, y).lineTo(6, y).lineTo(0, y + 8).closePath().fill(readPixiColor(GAMEPLAY_COLOR_TOKENS.impact));
      this.marker.stroke({ width: 1.5, color: 0x1a1410, alpha: 0.8 });
    }

    if (canAct) {
      this.root.scale.set(1 + Math.sin(this.bob * 1.4) * 0.01, 1 + Math.cos(this.bob * 1.4) * 0.01);
    } else {
      this.root.scale.set(1);
    }
  }

  private drawHeldWeapon(weapon: WeaponId): void {
    const g = this.heldWeapon;
    g.clear();
    // All sprites point along +X; the Graphics container follows the worm's aim angle.
    switch (weapon) {
      case 'bazooka':
        g.roundRect(2, -3.5, 18, 7, 2.2).fill(0x4b5b50);
        g.stroke({ width: 1.2, color: 0x101815, alpha: 0.95 });
        g.roundRect(5, -2.4, 12, 1.5, 0.7).fill({ color: 0xa9b99a, alpha: 0.8 });
        g.roundRect(17, -4.5, 3.5, 9, 1).fill(0xd9caa7);
        g.roundRect(19.5, -3.2, 2.5, 6.4, 1).fill(0x25312c);
        g.roundRect(7, 2.5, 3.5, 5, 1).fill(0x283630);
        g.circle(21, 0, 1.4).fill(0xffc46c);
        break;
      case 'shotgun':
        g.roundRect(1, -3, 7, 6, 1.5).fill(0x805633);
        g.roundRect(6, -4.2, 14, 2.4, 1).fill(0x394844);
        g.roundRect(6, 1.8, 14, 2.4, 1).fill(0x394844);
        g.roundRect(17, -4.6, 3, 9.2, 1).fill(0xd4b777);
        g.roundRect(7, 2, 3, 4.5, 1).fill(0x503b28);
        g.circle(20, -3, 0.8).fill(0xffe4ac);
        g.circle(20, 3, 0.8).fill(0xffe4ac);
        break;
      case 'grenade':
        g.roundRect(1, -2.5, 6, 5, 2).fill(0xd7b48a);
        g.circle(12, 0, 5).fill(0x6f8a52);
        g.stroke({ width: 1.2, color: 0x192117 });
        g.moveTo(8, -2).lineTo(16, -2).stroke({ width: 1, color: 0xaec884, alpha: 0.8 });
        g.moveTo(8, 2).lineTo(16, 2).stroke({ width: 1, color: 0xaec884, alpha: 0.8 });
        g.rect(10.5, -7, 3, 2.5).fill(0xc9b183);
        g.moveTo(13, -6).lineTo(16, -7).stroke({ width: 1.1, color: 0xffd166 });
        break;
      case 'dynamite':
        g.roundRect(3, -4, 6, 9, 2).fill(0xa94c34);
        g.roundRect(9, -5, 6, 10, 2).fill(0xcf6a49);
        g.roundRect(15, -4, 5, 9, 2).fill(0xb4553a);
        g.roundRect(2, -1.4, 18, 2.8, 1).fill(0xd9c9a8);
        g.moveTo(12, -5).lineTo(13, -8).lineTo(15, -9).stroke({ width: 1.2, color: 0xe8ad68 });
        g.circle(15, -9, 1.6).fill({ color: 0xffd166, alpha: 0.95 });
        break;
      case 'medkit':
      case 'shield':
        // Utility items render as a small box; no barrel.
        g.roundRect(-6, -6, 12, 12, 3).fill(weapon === 'medkit' ? 0x7bd389 : 0x7aa2f7);
        break;
      default:
        // A new WeaponId must be drawn here, not silently become dynamite.
        weapon satisfies never;
    }
    this.lastWeapon = weapon;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}

/**
 * Per-mob view (#479): the body container rotates with engine ragdoll state
 * while the shadow stays flat; HP bars and alert glyphs render upright in
 * the shared overlay graphics, like the worm label above WormView.
 */
class MobView {
  readonly root = new Container();
  private readonly body = new Container();
  private readonly gfx = new Graphics();
  private launched = false;

  constructor() {
    const shadow = new Graphics();
    shadow.ellipse(0, MOB.radius, 13, 4).fill({ color: 0x000000, alpha: 0.3 });
    this.body.addChild(this.gfx);
    this.root.addChild(shadow, this.body);
    this.draw(false);
  }

  private draw(launched: boolean): void {
    const g = this.gfx;
    g.clear();
    const feet = MOB.radius;
    const skin = 0x3a2f3a;
    // Arms hang when grounded and fling out while launched.
    g.moveTo(-9, feet - 20).lineTo(launched ? -18 : -13, launched ? feet - 30 : feet - 10)
      .stroke({ width: 5, color: skin, alpha: 0.95 });
    g.moveTo(9, feet - 20).lineTo(launched ? 18 : 13, launched ? feet - 30 : feet - 10)
      .stroke({ width: 5, color: skin, alpha: 0.95 });
    // Worm-like silhouette with a darker, sickly skin.
    g.roundRect(-11, feet - 31, 22, 31, 10).fill(skin);
    g.stroke({ width: 2, color: 0x15201f, alpha: 0.85 });
    g.ellipse(-3.5, feet - 28, 4.8, 1.6).fill({ color: 0xffffff, alpha: 0.12 });
    g.rect(-11.5, feet - 30, 23, 5).fill({ color: 0x101a1c, alpha: 0.55 });
    // Red eyes (zombie look).
    g.circle(-4.4, feet - 22, 4.4).fill(0xfdf6e6);
    g.circle(4.4, feet - 22, 4.4).fill(0xfdf6e6);
    g.circle(-4.4, feet - 22, 2.2).fill(0xff3b3b);
    g.circle(4.4, feet - 22, 2.2).fill(0xff3b3b);
    g.circle(-5.1, feet - 23, 0.75).fill(0xff9b9b);
    g.circle(3.7, feet - 23, 0.75).fill(0xff9b9b);
  }

  sync(mob: Mob): void {
    this.root.position.set(mob.x, mob.y);
    this.root.visible = mob.alive;
    this.body.rotation = mob.launched ? mob.rotation : 0;
    if (mob.launched !== this.launched) {
      this.launched = mob.launched;
      this.draw(mob.launched);
    }
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}

export class ArenaRenderer {
  readonly app: Application;
  private readonly engine: GameEngine;
  private readonly root = new Container();
  private readonly world = new Container();
  private readonly terrainLayer = new Container();
  private readonly wormLayer = new Container();
  private readonly mobLayer = new Container();
  private readonly mobGfx = new Graphics();
  private readonly lootLayer = new Container();
  private readonly lootGfx = new Graphics();
  private readonly projectileLayer = new Container();
  private readonly fxLayer = new Container();
  private readonly speechLayer = new Container();
  private readonly aimLayer = new Container();
  private readonly overlay = new Container();

  readonly terrainPainter: TerrainPainter;
  private readonly caveBackdropPainter: TerrainPainter;
  private readonly caveBackdropSprite: Sprite;
  private readonly terrainSprite: Sprite;
  private readonly water = new Graphics();
  private readonly waterSurface = new Graphics();
  private waterPainted = false;
  private vignetteSize = '';
  private readonly aim = new Graphics();
  private readonly rope = new Graphics();
  private readonly fx = new Graphics();
  private readonly caveLayer = new Container();
  private readonly caveMotes: CaveMote[] = [];
  /** Dust at the trench mouths: a visible hint that a cave opens there (#491 follow-up). */
  private readonly entranceMotes: CaveMote[] = [];
  /** Static cave glows, hidden when the active worm cannot see them (#491). */
  /** Opaque shade over everything below the surface until the worm enters it. */
  private readonly subsoilShadow = new Graphics();
  private glowTexture: Texture | null = null;
  /** Radial darkness around an underground worm: clear near it, opaque far away. */
  private readonly sightDarkness = new Sprite();
  private sightArmed = false;
  private sightDarknessTexture: Texture | null = null;
  /** Static mouth-distance grid: which cells belong to the generated cave network. */
  private readonly entranceDistances: Int32Array;
  private readonly wormViews = new Map<string, WormView>();
  private readonly mobViews = new Map<number, MobView>();
  private readonly particles: Particle[] = [];
  private readonly texts: FloatText[] = [];
  private projectileGfx = new Map<number, Graphics>();
  private readonly projectileGlow = new Map<number, Sprite>();
  private readonly speechQueue = new SpeechQueue();
  private readonly speechBubbles: SpeechBubble[] = [];

  private time = 0;
  private speechTime = 0;
  private shake = 0;
  private baseScale = 1;
  private cameraX = 0;
  private cameraY = 0;
  private lastSnapshot: GameSnapshot | null = null;
  /** Action mode (#509): latest pointer world point for the camera bias. */
  private aimPointWorld: { x: number; y: number } | null = null;

  private constructor(app: Application, engine: GameEngine) {
    this.app = app;
    this.engine = engine;

    app.stage.addChild(this.root);
    app.stage.addChild(this.overlay);
    this.root.addChild(this.world);
    this.world.addChild(this.terrainLayer, this.projectileLayer, this.mobLayer, this.lootLayer, this.wormLayer, this.fxLayer, this.speechLayer, this.aimLayer);

    const sky = this.buildSky();
    this.terrainLayer.addChild(sky);
    this.terrainLayer.addChild(this.water);
    this.terrainLayer.addChild(this.waterSurface);

    this.terrainPainter = new TerrainPainter(engine.terrain);
    this.terrainSprite = new Sprite(Texture.from(this.terrainPainter.canvas));
    // Solid copy of the same painting behind the tunnels: the front sprite's
    // holes reveal this texture, and the subsoil shade sits over it like
    // darkness over a wall — the texture stays, only dimmer.
    this.caveBackdropPainter = new TerrainPainter(engine.terrain, { solid: true });
    this.caveBackdropSprite = new Sprite(Texture.from(this.caveBackdropPainter.canvas));
    // Island has no subsoil: keep its craters showing sky/water as before.
    if (engine.terrain.theme !== 'island') {
      this.terrainLayer.addChild(this.caveBackdropSprite);
      this.terrainLayer.addChild(this.subsoilShadow);
      this.paintSubsoilShadow();
    }
    // Ambience sits under the terrain sprite: opaque rock hides motes, cave
    // holes show them, so no mask is needed.
    this.terrainLayer.addChild(this.caveLayer);
    this.terrainLayer.addChild(this.terrainSprite);
    // Above terrain, mobs, loot and worms, below fx/speech/aim: distant
    // entities must sink into the same darkness as the terrain around them,
    // or a mob stays lit inside pitch black. The centre stays transparent,
    // so the active worm itself is unaffected.
    this.sightDarkness.anchor.set(0.5);
    this.sightDarkness.texture = this.sightDarknessTextureGen();
    // Oversized on purpose: at the world edge the clamped camera can show
    // past a range-sized sprite and expose its hard rim. The gradient stops
    // below are fractions of this bigger radius, tuned to the same pixel
    // distances as before (clear ~270px, full dark by ~594px from centre).
    this.sightDarkness.width = this.sightDarkness.height = SIGHT.range * 6;
    this.sightDarkness.visible = false;
    this.entranceDistances = engine.terrain.entranceDistances();
    this.world.addChildAt(this.sightDarkness, 5);
    this.buildCaveAmbience();
    engine.terrain.onCarve = (x, y, radius) => {
      this.terrainPainter.carve(x, y, radius);
      this.terrainSprite.texture.source.update();
      // No backdrop carve/update: solid carve() is a no-op by design.
    };

    this.fxLayer.addChild(this.fx);
    this.lootLayer.addChild(this.lootGfx);
    this.aimLayer.addChild(this.aim);
    this.aimLayer.addChild(this.rope);

    for (const team of engine.teams) {
      for (const worm of team.worms) {
        const view = new WormView(worm, readPixiColor(team.color), worm.name, team.id);
        this.wormViews.set(worm.id, view);
        this.wormLayer.addChild(view.root);
      }
    }

    for (const mob of engine.mobs) {
      const view = new MobView();
      this.mobViews.set(mob.id, view);
      this.mobLayer.addChild(view.root);
    }
    // HP bars and alert glyphs draw over the bodies, always upright (#479).
    this.mobLayer.addChild(this.mobGfx);

    for (let i = 0; i < SPEECH.maxActive; i += 1) {
      const bubble = new SpeechBubble(readPixiColor(GAMEPLAY_COLOR_TOKENS.bone));
      this.speechBubbles.push(bubble);
      this.speechLayer.addChild(bubble.root);
    }

    this.buildVignette();
    this.resize();
    app.renderer.on('resize', () => this.resize());
  }

  static async create(host: HTMLElement, engine: GameEngine): Promise<ArenaRenderer> {
    const app = new Application();
    await app.init({
      resizeTo: host,
      backgroundAlpha: 0,
      antialias: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
      preference: 'webgl',
    });
    host.appendChild(app.canvas);
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.touchAction = 'none';
    return new ArenaRenderer(app, engine);
  }

  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  get scale(): number {
    return this.baseScale;
  }

  setAimPoint(x: number, y: number): void {
    this.aimPointWorld = { x, y };
  }

  clearAimPoint(): void {
    this.aimPointWorld = null;
  }

  worldToScreen(x: number, y: number): { x: number; y: number } {
    return {
      x: x * this.baseScale + this.root.position.x,
      y: y * this.baseScale + this.root.position.y,
    };
  }

  speak(event: GameEvent, ctx: SpeechContext): void {
    if (
      event.type !== 'turn' && event.type !== 'hurt' && event.type !== 'death'
      && event.type !== 'gameover' && event.type !== 'mobDeath' && event.type !== 'fire'
      && event.type !== 'nearMiss' && event.type !== 'loot' && event.type !== 'jump'
      && event.type !== 'rope' && event.type !== 'mobFear'
    ) {
      return;
    }
    // Resolve each speaker's team color and anchor from the engine; the queue
    // owns cooldowns, line picks and capacity.
    const anchorOf = (wormId: string): { x: number; y: number } | undefined => {
      for (const t of this.engine.teams) {
        const worm = t.worms.find((w) => w.id === wormId);
        if (worm) return { x: worm.x, y: worm.y - 26 };
      }
      return undefined;
    };
    const utterances = this.speechQueue.speakAll(event, ctx, (wormId) => {
      const team = this.engine.teams.find((t) => t.worms.some((w) => w.id === wormId));
      const anchor =
        event.type === 'death' && wormId === event.wormId
          ? { x: event.x, y: event.y }
          : anchorOf(wormId);
      return { color: team?.color ?? 'var(--bone)', anchor };
    });
    for (const u of utterances) this.speechQueue.push(u);
  }

  clearSpeech(): void {
    this.speechQueue.clear();
    for (const bubble of this.speechBubbles) bubble.hide();
  }

  speechSnapshot(): SpeechView[] {
    return this.speechQueue.snapshot();
  }

  private buildSky(): Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = WORLD_W;
    canvas.height = WORLD_H;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      paintBackdrop(ctx, this.engine.terrain, { clouds: true });
    }
    const texture = Texture.from(canvas);
    return new Sprite(texture);
  }

  private buildVignette(): void {
    const W = this.app.screen.width;
    const H = this.app.screen.height;
    // Resize fires repeatedly (window drag, fullscreen): rebuild only on a real
    // size change and dispose the old overlay, or every resize leaks a canvas
    // texture.
    const size = `${W}x${H}`;
    if (size === this.vignetteSize) return;
    for (const child of this.overlay.removeChildren()) {
      if (child instanceof Sprite) child.destroy({ texture: true, textureSource: true });
      else child.destroy({ children: true });
    }
    // The live overlay is gone: a failed rebuild below must not leave the old
    // size marked as ready, or returning to it would skip the rebuild.
    this.vignetteSize = '';
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const grad = ctx.createRadialGradient(
      W / 2,
      H / 2,
      H * 0.35,
      W / 2,
      H / 2,
      H * 0.92,
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(2,6,8,0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    const sprite = new Sprite(Texture.from(canvas));
    sprite.alpha = 0.9;
    this.overlay.addChild(sprite);
    // Cache only a complete overlay: a failed context check retries next resize.
    this.vignetteSize = size;
  }

  private resize(): void {
    const { width, height } = this.app.screen;
    this.baseScale = arenaScale(width, height);
    this.root.scale.set(this.baseScale);
    const viewW = width / this.baseScale;
    const viewH = height / this.baseScale;
    this.cameraX = Math.max(0, Math.min(WORLD_W - viewW, this.cameraX));
    this.cameraY = Math.max(0, Math.min(WORLD_H - viewH, this.cameraY));
    this.root.position.set(-this.cameraX * this.baseScale, -this.cameraY * this.baseScale);
    this.buildVignette();
  }

  toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = this.app.screen.width / rect.width;
    const scaleY = this.app.screen.height / rect.height;
    const localX = (clientX - rect.left) * scaleX;
    const localY = (clientY - rect.top) * scaleY;
    return {
      x: (localX - this.root.position.x) / this.baseScale,
      y: (localY - this.root.position.y) / this.baseScale,
    };
  }

  handleEvent(event: GameEvent): void {
    switch (event.type) {
      case 'fire': {
        this.burst(event.x, event.y, 12, readPixiColor(GAMEPLAY_COLOR_TOKENS.impact), 200, 'circle', 0.45);
        this.burst(event.x, event.y, 6, readPixiColor(GAMEPLAY_COLOR_TOKENS.bone), 260, 'circle', 0.3);
        this.shake = Math.max(this.shake, 2.5);
        break;
      }
      case 'shotgun': {
        for (let i = 0; i < 10; i += 1) {
          const spread = (Math.random() - 0.5) * 0.12;
          this.particles.push({
            x: event.x,
            y: event.y,
            vx: Math.cos(event.angle + spread) * (500 + Math.random() * 400),
            vy: Math.sin(event.angle + spread) * (500 + Math.random() * 400),
            life: 0.22,
            maxLife: 0.22,
            size: 1.6,
            color: readPixiColor(GAMEPLAY_COLOR_TOKENS.bone),
            gravity: 0,
            shape: 'circle',
            growth: 0,
          });
        }
        break;
      }
      case 'impact': {
        this.burst(event.x, event.y, 6, readPixiColor(GAMEPLAY_COLOR_TOKENS.impact), 150, 'circle', 0.3);
        break;
      }
      case 'explosion': {
        this.explode(event.x, event.y, event.radius);
        break;
      }
      case 'mineExplosion': {
        const { x, y, radius } = event;
        this.shake = Math.max(this.shake, 3 + radius * 0.08);
        // Ring
        this.particles.push({
          x, y, vx: 0, vy: 0, life: 0.4, maxLife: 0.4,
          size: radius * 0.35, color: readPixiColor(GAMEPLAY_COLOR_TOKENS.danger), gravity: 0, shape: 'ring', growth: radius * 2.2,
        });
        // Orange/red sparks
        this.burst(x, y, 20, readPixiColor(GAMEPLAY_COLOR_TOKENS.danger), 340, 'circle', 0.55);
        this.burst(x, y, 10, readPixiColor(GAMEPLAY_COLOR_TOKENS.impact), 240, 'circle', 0.3);
        // Dark smoke puffs
        for (let i = 0; i < 12; i += 1) {
          const angle = Math.random() * Math.PI * 2;
          this.particles.push({
            x, y,
            vx: Math.cos(angle) * 30,
            vy: Math.sin(angle) * 20 - 20,
            life: 0.7 + Math.random() * 0.6, maxLife: 1.3,
            size: radius * 0.12 + Math.random() * radius * 0.12,
            color: 0x2c2020, gravity: -20, shape: 'circle', growth: 14,
          });
        }
        break;
      }
      case 'hurt': {
        this.addText(event.x, event.y, `-${event.amount}`, readPixiColor(GAMEPLAY_COLOR_TOKENS.damage));
        break;
      }
      case 'death': {
        this.burst(event.x, event.y - 14, 26, readPixiColor(event.color), 240, 'circle', 0.9);
        this.burst(event.x, event.y - 14, 12, 0x2a2320, 90, 'circle', 1.2);
        this.addText(event.x, event.y - 40, 'ELIMINATED', readPixiColor(GAMEPLAY_COLOR_TOKENS.impact), 14);
        break;
      }
      case 'splash': {
        this.splash(event.x, event.y);
        break;
      }
      case 'bounce': {
        this.burst(event.x, event.y, 3, 0xbba06f, 80, 'circle', 0.25);
        break;
      }
      case 'jump': {
        this.burst(event.x, event.y, 5, 0xbba06f, 60, 'circle', 0.3);
        break;
      }
      case 'rope': {
        this.burst(event.x, event.y, 5, 0xbba06f, 60, 'circle', 0.3);
        break;
      }
      default:
        break;
    }
  }

  private burst(
    x: number,
    y: number,
    count: number,
    color: number,
    speed: number,
    shape: 'circle' | 'ring',
    life: number,
  ): void {
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const velocity = speed * (0.35 + Math.random() * 0.65);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * velocity,
        vy: Math.sin(angle) * velocity - 40,
        life: life * (0.6 + Math.random() * 0.6),
        maxLife: life,
        size: 1.5 + Math.random() * 3,
        color,
        gravity: 260,
        shape,
        growth: 0,
      });
    }
  }

  private explode(x: number, y: number, radius: number): void {
    this.shake = Math.max(this.shake, Math.min(16, 5 + radius * 0.12));
    this.particles.push({
      x,
      y,
      vx: 0,
      vy: 0,
      life: 0.45,
      maxLife: 0.45,
      size: radius * 0.4,
      color: 0xfff1c4,
      gravity: 0,
      shape: 'ring',
      growth: radius * 2.4,
    });
    this.burst(x, y, 26, 0xffb347, 380, 'circle', 0.6);
    this.burst(x, y, 14, 0xfff0b8, 260, 'circle', 0.35);
    this.burst(x, y, 16, 0x6b4a2f, 300, 'circle', 0.9);
    for (let i = 0; i < 16; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * 40,
        vy: Math.sin(angle) * 30 - 30,
        life: 0.8 + Math.random() * 0.7,
        maxLife: 1.4,
        size: radius * 0.16 + Math.random() * radius * 0.15,
        color: 0x2c3230,
        gravity: -26,
        shape: 'circle',
        growth: 18,
      });
    }
  }

  private splash(x: number, y: number): void {
    for (let i = 0; i < 14; i += 1) {
      this.particles.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 180,
        vy: -120 - Math.random() * 160,
        life: 0.8,
        maxLife: 0.8,
        size: 2 + Math.random() * 3,
        color: 0x8fd7d7,
        gravity: 520,
        shape: 'circle',
        growth: 0,
      });
    }
  }

  private addText(x: number, y: number, value: string, color: number, size = 15): void {
    const view = new Text({
      text: value,
      style: {
        fontFamily: FONT_DISPLAY,
        fontSize: size,
        fill: color,
        stroke: { color: 0x0b0f10, width: 4 },
      },
    });
    view.anchor.set(0.5, 1);
    view.position.set(x, y);
    this.fxLayer.addChild(view);
    this.texts.push({ view, vy: -46, life: 1 });
  }

  render(dt: number, paused: boolean): number {
    this.time += dt;
    if (!paused) this.speechTime += dt;
    const blips = this.speechQueue.update(paused ? 0 : dt);
    // Live worms carry their bubble; the dead stay where they fell.
    for (const u of this.speechQueue.active) {
      if (u.kind === 'death' || u.kind === 'victory' || u.kind === 'drown' || u.kind === 'selfkill' || u.kind === 'falldeath') continue;
      for (const team of this.engine.teams) {
        const worm = team.worms.find((w) => w.id === u.wormId);
        if (worm && worm.alive) {
          u.x = worm.x;
          u.y = worm.y - 26;
        }
      }
    }
    const snapshot = this.engine.snapshot();
    this.lastSnapshot = snapshot;

    // Camera follow with dead-zone, clamped to world bounds. Mobs are not
    // camera targets (#501): early-game mobs sit in the subsoil outside worm
    // sight, so following them would leak unseen positions and whip the
    // camera away from the acting worm every turn.
    const { width, height } = this.app.screen;
    const viewW = width / this.baseScale;
    const viewH = height / this.baseScale;
    let targetX = 0; let targetY = 0;
    const projs = this.engine.projectilesInFlight;
    if (this.engine.actionMode) {
      // Action mode (#509): stay on the local player's worm with a light
      // bias toward the aim cursor; projectiles never yank the camera.
      const local = this.engine.teams.find((t) => !t.isAi)?.worms.find((w) => w.alive) ?? this.engine.activeWorm;
      if (local) {
        targetX = local.x; targetY = local.y;
        if (this.aimPointWorld) {
          const dx = (this.aimPointWorld.x - local.x) * ACTION.cameraBias;
          const dy = (this.aimPointWorld.y - local.y) * ACTION.cameraBias;
          const len = Math.hypot(dx, dy);
          const scale = len > ACTION.cameraBiasMaxPx ? ACTION.cameraBiasMaxPx / len : 1;
          targetX += dx * scale;
          targetY += dy * scale;
        }
      }
    } else if (projs.length) {
      targetX = projs.reduce((a, p) => a + p.x, 0) / projs.length;
      targetY = projs.reduce((a, p) => a + p.y, 0) / projs.length;
    } else {
      const w = this.engine.activeWorm;
      if (w) { targetX = w.x; targetY = w.y; }
    }
    const desiredX = Math.max(0, Math.min(WORLD_W - viewW, targetX - viewW / 2));
    const desiredY = Math.max(0, Math.min(WORLD_H - viewH, targetY - viewH / 2));
    const dz = 60;
    if (Math.abs(desiredX - this.cameraX) > dz) this.cameraX += (desiredX - this.cameraX) * 0.12;
    if (Math.abs(desiredY - this.cameraY) > dz) this.cameraY += (desiredY - this.cameraY) * 0.12;
    this.root.position.set(-this.cameraX * this.baseScale, -this.cameraY * this.baseScale);

    for (const team of this.engine.teams) {
      for (const worm of team.worms) {
        const view = this.wormViews.get(worm.id);
        if (!view) continue;
        const active = worm.id === snapshot.activeWormId && !paused;
        const canAct = active && snapshot.phase === 'aim' && !team.isAi;
        const heldWeapon = worm.id === snapshot.activeWormId ? snapshot.weapon : null;
        view.sync(worm, readPixiColor(team.color), active, canAct, paused ? 0 : dt, heldWeapon);
        // Own worm always stays clear; everyone else only while in sight (#491).
        view.root.visible = worm.alive &&
          (worm.id === snapshot.activeWormId || this.engine.canActiveSee(worm.x, worm.y - WORM.radius));
      }
    }

    // Hostile mobs move in the fixed-step engine; rendering only reads their state.
    // Bodies rotate with ragdoll state (#479); bars and glyphs stay upright.
    this.mobGfx.clear();
    for (const mob of this.engine.mobs) {
      this.mobViews.get(mob.id)?.sync(mob);
      if (!mob.alive) continue;
      const x = mob.x;
      const y = mob.y;
      const visible = this.engine.canActiveSee(x, y);
      const view = this.mobViews.get(mob.id);
      if (view) view.root.visible = visible;
      if (!visible) continue;
      const r = mob.radius;
      const bw = 28;
      this.mobGfx.rect(x - bw / 2, y - r - 9, bw, 3).fill(0x101a1c);
      this.mobGfx.rect(x - bw / 2, y - r - 9, bw * (mob.hp / mob.maxHp), 3).fill(0xff6b5b);
      // Alarm glyph above the bar: pale when curious, red when enraged.
      const alert = Math.max(mob.threat, mob.fear * 0.5);
      if (alert > 0.05) {
        const color = alert >= 0.66 ? 0xff3b3b : alert >= 0.33 ? 0xffd166 : 0xf4ead7;
        const pulse = 0.7 + 0.3 * Math.sin(this.time * 8);
        this.mobGfx.roundRect(x - 1.5, y - r - 24, 3, 8, 1.5).fill({ color, alpha: pulse });
        this.mobGfx.circle(x, y - r - 13.5, 1.8).fill({ color, alpha: pulse });
      }
    }

    // Loot (mines, ammo, secrets) — rendered in the arena so mines are visible.
    this.lootGfx.clear();
    for (const item of snapshot.loot) {
      if (item.x < 0) continue;
      const x = item.x;
      const y = item.y;
      if (!this.engine.canActiveSee(x, y)) continue;
      if (item.kind === 'mine') {
        // Ground shadow.
        this.lootGfx.ellipse(x, y + 10, 9, 3).fill({ color: 0x000000, alpha: 0.3 });
        // Canister body.
        this.lootGfx.roundRect(x - 7, y - 6, 14, 12, 3).fill(0x3a2f3a);
        this.lootGfx.roundRect(x - 7, y - 6, 14, 12, 3).stroke({ width: 1.5, color: 0x15201f, alpha: 0.9 });
        // Metallic band.
        this.lootGfx.rect(x - 7, y - 1, 14, 3).fill(0x8a7a6a);
        // Fuse nub.
        const fuseColor = item.armed ? (Math.floor(this.time * 8) % 2 === 0 ? 0xff3b3b : 0xff8a6b) : 0xffd166;
        this.lootGfx.circle(x, y - 8, 2.5).fill(fuseColor);
        if (item.armed) {
          // Armed glow.
          this.lootGfx.circle(x, y - 2, 11).fill({ color: 0xff3b3b, alpha: 0.18 });
        }
      } else if (item.kind === 'ammo') {
        this.lootGfx.ellipse(x, y + 8, 7, 2.5).fill({ color: 0x000000, alpha: 0.25 });
        this.lootGfx.roundRect(x - 6, y - 4, 12, 8, 2).fill(0x8a6a3a);
        this.lootGfx.roundRect(x - 6, y - 4, 12, 8, 2).stroke({ width: 1, color: 0x15201f, alpha: 0.8 });
        this.lootGfx.rect(x - 3, y - 2, 6, 4).fill(0xffd166);
      } else if (item.kind === 'plate') {
        // Vest plate (#512): small blue slab, distinct from ammo/secret.
        this.lootGfx.ellipse(x, y + 8, 7, 2.5).fill({ color: 0x000000, alpha: 0.25 });
        this.lootGfx.roundRect(x - 6, y - 5, 12, 10, 2).fill(0x2a4a6b);
        this.lootGfx.roundRect(x - 6, y - 5, 12, 10, 2).stroke({ width: 1, color: 0x15201f, alpha: 0.8 });
        this.lootGfx.rect(x - 4, y - 2, 8, 3).fill(0x4da3ff);
      } else {
        // secret
        this.lootGfx.ellipse(x, y + 8, 7, 2.5).fill({ color: 0x000000, alpha: 0.25 });
        this.lootGfx.circle(x, y - 2, 6).fill(0x7bd389);
        this.lootGfx.circle(x, y - 2, 6).stroke({ width: 1, color: 0x15201f, alpha: 0.8 });
        this.lootGfx.circle(x - 1.5, y - 3.5, 1.5).fill(0xffffff);
      }
    }

    // projectiles
    const alive = new Set<number>();
    for (const p of this.engine.projectilesInFlight) {
      alive.add(p.id);
      const trail = PROJECTILE_TRAILS[p.weapon] ?? PROJECTILE_TRAILS.bazooka!;
      let g = this.projectileGfx.get(p.id);
      if (!g) {
        g = this.drawProjectile(p.weapon);
        this.projectileGfx.set(p.id, g);
        this.projectileLayer.addChild(g);
      }
      g.position.set(p.x, p.y);
      g.rotation = Math.atan2(p.vy, p.vx);
      const visible = this.engine.canActiveSee(p.x, p.y);
      g.visible = visible;
      if (p.fuse !== null) {
        const blink = p.age > p.fuse - 0.9 ? 1 + Math.sin(this.time * 30) * 0.12 : 1;
        g.scale.set(blink);
      }
      let glow = this.projectileGlow.get(p.id);
      if (!glow) {
        glow = new Sprite(this.caveGlowTexture());
        glow.anchor.set(0.5);
        glow.blendMode = 'add';
        this.projectileGlow.set(p.id, glow);
        // Behind every projectile graphic.
        this.projectileLayer.addChildAt(glow, 0);
      }
      glow.position.set(p.x, p.y);
      glow.visible = visible;
      glow.tint = trail.color;
      glow.width = glow.height = trail.size * 9;
      glow.alpha = 0.55 + Math.sin(this.time * 14 + p.id) * 0.2;
      if (visible && Math.random() < 0.55) {
        this.particles.push({
          x: p.x,
          y: p.y,
          vx: (Math.random() - 0.5) * 26,
          vy: (Math.random() - 0.5) * 20 - 14,
          life: trail.life,
          maxLife: 0.45,
          size: trail.size,
          color: trail.color,
          gravity: -14,
          shape: 'circle',
          growth: 3,
        });
      }
    }
    for (const [id, g] of this.projectileGfx) {
      if (!alive.has(id)) {
        g.destroy();
        this.projectileGfx.delete(id);
      }
    }
    for (const [id, glow] of this.projectileGlow) {
      if (!alive.has(id)) {
        glow.destroy();
        this.projectileGlow.delete(id);
      }
    }

    this.drawRope(paused);
    this.drawAim(snapshot, dt, paused);
    this.drawFx(dt, paused);
    this.updateCaveAmbience(dt, paused);
    this.drawSpeech();
    this.drawWater();

    if (!paused && this.shake > 0.1) {
      this.shake *= Math.pow(0.001, dt);
    } else if (paused) {
      this.shake = 0;
    }
    const shake = paused ? 0 : this.shake;
    this.world.position.set(
      (Math.random() - 0.5) * shake,
      (Math.random() - 0.5) * shake,
    );
    return blips;
  }

  private drawSpeech(): void {
    const { width, height } = this.app.screen;
    const viewW = width / this.baseScale;
    const viewH = height / this.baseScale;
    const bounds = {
      left: this.cameraX,
      right: this.cameraX + viewW,
      top: this.cameraY,
    };
    // DOM reads stay at the canvas boundary: the bubble itself is Pixi-only.
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const bone = readPixiColor(GAMEPLAY_COLOR_TOKENS.bone);
    const views = this.speechQueue.snapshot();
    for (let i = 0; i < this.speechBubbles.length; i += 1) {
      const bubble = this.speechBubbles[i];
      const view = views[i];
      if (!view) {
        bubble.hide();
        continue;
      }
      // A bubble and its worm belong together: off camera, neither shows.
      const inView =
        view.x >= bounds.left &&
        view.x <= bounds.right &&
        view.y >= bounds.top &&
        view.y <= bounds.top + viewH;
      if (!inView) {
        bubble.hide();
        continue;
      }
      // A hidden speaker's bubble would reveal its position (#491).
      const speaker = this.engine.teams.flatMap((t) => t.worms).find((w) => w.id === view.wormId);
      if (speaker && speaker.id !== this.engine.activeWorm?.id && !this.engine.canActiveSee(view.x, view.y)) {
        bubble.hide();
        continue;
      }
      bubble.render(view, this.baseScale, this.speechTime, bounds, {
        reducedMotion,
        bone,
        accent: readPixiColor(view.color),
      });
    }
  }

  private drawProjectile(weapon: WeaponId): Graphics {
    const g = new Graphics();
    if (weapon === 'bazooka') {
      g.roundRect(-7, -3, 14, 6, 3).fill(0xe9e2cf);
      g.moveTo(7, 0).lineTo(2, -4).lineTo(2, 4).closePath().fill(0xff6b5b);
      g.moveTo(-7, 0).lineTo(-12, -3).lineTo(-12, 3).closePath().fill(0xffb347);
      g.circle(-11, 0, 3).fill({ color: 0xffd166, alpha: 0.65 });
    } else if (weapon === 'grenade') {
      g.circle(0, 0, 5).fill(0x6d8f4f);
      g.circle(-1.6, -1.6, 1.6).fill(0xa9c97f);
      g.rect(-1.5, -8, 3, 3).fill(0xd8d2c0);
    } else if (weapon === 'shotgun') {
      g.roundRect(-9, -1.4, 18, 2.8, 1.4).fill(0xfff0c2);
    } else {
      g.roundRect(-3.5, -9, 7, 18, 2).fill(0xb03a2f);
      g.rect(-3.5, -4, 7, 4).fill(0xf4ead7);
      g.circle(0, -12, 2.5).fill({ color: 0xffd166, alpha: 0.9 });
    }
    return g;
  }

  private drawRope(paused: boolean): void {
    this.rope.clear();
    if (paused) return;
    for (const team of this.engine.teams) {
      for (const worm of team.worms) {
        if (!worm.rope) continue;
        this.rope
          .moveTo(worm.x, worm.y - 14)
          .lineTo(worm.rope.anchorX, worm.rope.anchorY)
          .stroke({ width: 2, color: 0xe8d6b0, alpha: 0.9 });
        this.rope.circle(worm.rope.anchorX, worm.rope.anchorY, 3).fill(0xffe08a);
      }
    }
  }

  private drawAim(snapshot: GameSnapshot, dt: number, paused: boolean): void {
    this.aim.clear();
    const activeWorm = this.engine.activeWorm;
    if (!activeWorm || snapshot.phase !== 'aim' || paused) return;
    if (activeWorm.rope) return;
    // The CPU keeps its reticle hidden while walking; the aim animation is the tell.
    if (this.engine.teams[snapshot.activeTeam].isAi && !this.engine.aiAiming) return;
    // Action mode fires the controlled worm's weapon at fixed speedMax,
    // which is power 1 in the preview's speed interpolation. A lit grenade
    // previews as a grenade even if another weapon is now selected.
    const weapon = WEAPONS[this.engine.actionMode ? (activeWorm.litFuse != null ? 'grenade' : (activeWorm.actionWeapon ?? 'bazooka')) : snapshot.weapon];
    const power = this.engine.actionMode ? 1 : Math.max(0.14, snapshot.power);
    const angle = activeWorm.aimAngle;

    const muzzleX = activeWorm.x + Math.cos(angle) * 18;
    const muzzleY = activeWorm.y - 14 + Math.sin(angle) * 18;
    this.aim
      .moveTo(activeWorm.x, activeWorm.y - 14)
      .lineTo(muzzleX, muzzleY)
      .stroke({ width: 2, color: 0xffe08a, alpha: 0.85 });

    if (weapon.kind === 'drop') return;

    const preview = previewFlight(this.engine.terrain, muzzleX, muzzleY, angle, power, weapon.id, this.engine.wind, 16, activeWorm.litFuse ?? undefined);
    for (const [index, point] of preview.entries()) {
      const t = (index + 1) / preview.length;
      this.aim.circle(point.x, point.y, 1.6).fill({ color: 0xffe08a, alpha: 0.32 + t * 0.4 });
    }

    const point = aimPoint(this.engine.terrain, activeWorm.x, activeWorm.y, angle);
    this.aim.circle(point.x, point.y, 9 + Math.sin(this.time * 5) * 1.2).stroke({
      width: 2,
      color: 0xffe08a,
      alpha: 0.85,
    });
    this.aim
      .moveTo(point.x - 14, point.y)
      .lineTo(point.x - 5, point.y)
      .moveTo(point.x + 5, point.y)
      .lineTo(point.x + 14, point.y)
      .moveTo(point.x, point.y - 14)
      .lineTo(point.x, point.y - 5)
      .moveTo(point.x, point.y + 5)
      .lineTo(point.x, point.y + 14)
      .stroke({ width: 2, color: 0xffe08a, alpha: 0.7 });

    // power arc under the worm; moveTo first so it never joins the reticle path
    if (snapshot.power > 0.01) {
      const arc = Math.PI * 0.9;
      const start = Math.PI * 0.55;
      const radius = 22;
      this.aim
        .moveTo(activeWorm.x + Math.cos(start) * radius, activeWorm.y - 2 + Math.sin(start) * radius)
        .arc(activeWorm.x, activeWorm.y - 2, radius, start, start + arc * snapshot.power)
        .stroke({ width: 3, color: snapshot.power > 0.85 ? 0xff6b5b : 0x9ee37d, alpha: 0.9 });
    }
  }

  private drawFx(dt: number, paused: boolean): void {
    const g = this.fx;
    g.clear();
    if (!paused) {
      for (let i = this.particles.length - 1; i >= 0; i -= 1) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.size += p.growth * dt;
        // Out-of-sight particles still age out, just do not draw: an unseen
        // explosion behind cave rock must not leak through the darkness.
        if (!this.engine.canActiveSee(p.x, p.y)) continue;
        const alpha = Math.max(0, p.life / p.maxLife);
        if (p.shape === 'ring') {
          g.circle(p.x, p.y, p.size).stroke({ width: 3, color: p.color, alpha: alpha * 0.8 });
        } else {
          g.circle(p.x, p.y, Math.max(0.4, p.size)).fill({ color: p.color, alpha: alpha * 0.92 });
        }
      }

      for (let i = this.texts.length - 1; i >= 0; i -= 1) {
        const t = this.texts[i];
        t.life -= dt * 0.85;
        t.view.y += t.vy * dt;
        t.vy *= 0.94;
        t.view.alpha = Math.max(0, Math.min(1, t.life));
        t.view.visible = this.engine.canActiveSee(t.view.x, t.view.y);
        if (t.life <= 0) {
          t.view.destroy();
          this.texts.splice(i, 1);
        }
      }
    } else {
      for (const t of this.texts) t.view.visible = this.engine.canActiveSee(t.view.x, t.view.y);
      // keep rendering current particles without integrating
      for (const p of this.particles) {
        if (!this.engine.canActiveSee(p.x, p.y)) continue;
        const alpha = Math.max(0, p.life / p.maxLife);
        if (p.shape === 'ring') {
          g.circle(p.x, p.y, p.size).stroke({ width: 3, color: p.color, alpha: alpha * 0.8 });
        } else {
          g.circle(p.x, p.y, Math.max(0.4, p.size)).fill({ color: p.color, alpha: alpha * 0.92 });
        }
      }
    }
    if (this.particles.length > 420) this.particles.splice(0, this.particles.length - 420);
  }

  private caveMoteTint(): number {
    const palette = MAP_SCENE_TOKENS[this.engine.terrain.theme as keyof typeof MAP_SCENE_TOKENS] ?? MAP_SCENE_TOKENS.island;
    return readPixiColor(palette.mote);
  }

  /** Soft round glow shared by cave motes and entrance lights. */
  private caveGlowTexture(): Texture {
    if (this.glowTexture) return this.glowTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const glow = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
      glow.addColorStop(0, 'rgba(255,255,255,0.9)');
      glow.addColorStop(0.4, 'rgba(255,255,255,0.35)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 16, 16);
    }
    this.glowTexture = Texture.from(canvas);
    return this.glowTexture;
  }

  /** Additive motes and entrance-driven light inside the carved tunnels, drawn under the terrain. */
  private buildCaveAmbience(): void {
    const terrain = this.engine.terrain;
    // Only circles fully underground: a ramp-mouth cut is open to the sky and
    // its motes would show above the surface.
    const cuts = terrain.generationCuts.filter((cut) =>
      cut.radius >= 12 &&
      cut.y - cut.radius > terrain.surfaceY(cut.x) + 8 &&
      cut.y + cut.radius < terrain.waterY,
    );
    if (cuts.length === 0) return;
    const texture = this.caveGlowTexture();

    const rng = mulberry32((this.engine.terrain.seed ^ 0x7ea51) >>> 0);
    const tint = this.caveMoteTint();
    const style = MOTE_STYLE[this.engine.terrain.theme] ?? MOTE_STYLE.island!;
    for (let i = 0; i < 120; i += 1) {
      const home = cuts[Math.floor(rng() * cuts.length)];
      const view = new Sprite(texture);
      view.anchor.set(0.5);
      view.tint = tint;
      view.blendMode = 'add';
      view.width = view.height = 6 + rng() * 8;
      const mote: CaveMote = {
        view,
        homeX: home.x,
        homeY: home.y,
        spread: home.radius,
        vx: (rng() - 0.5) * 10,
        vy: style.rise - rng() * 4,
        phase: rng() * Math.PI * 2,
        life: rng() * 5,
        maxLife: 5 + rng() * 5,
        alpha: 0.18 + rng() * 0.3,
        sway: style.sway,
        twinkle: style.twinkle,
      };
      view.x = mote.homeX + (rng() - 0.5) * mote.spread;
      view.y = mote.homeY + (rng() - 0.5) * mote.spread;
      this.caveLayer.addChild(view);
      this.caveMotes.push(mote);
    }

    // Entrance dust: the same motes spread along each trench descent, visible
    // from the surface as a hint that a cave opens there. Unlike cave motes
    // they may show above the surface line and ignore canActiveSee — the
    // signal only has a job while the player is looking for the entrance.
    // Homes sit on the ramp steps themselves near the mouth (within 30px of
    // the surface line): clustering them at the mouth point leaves a
    // slope-cut entrance (mouth at the foot of a hill) looking like a pile
    // at the tip, but deeper steps would glow inside the hidden descent.
    for (const shaftX of terrain.shafts) {
      const steps = terrain.entranceCuts.filter(
        (cut) => Math.abs(cut.x - shaftX) < 700 &&
          cut.y > terrain.surfaceY(cut.x) - 30 && cut.y <= terrain.surfaceY(cut.x) + 30,
      );
      if (steps.length === 0) continue;
      for (let i = 0; i < 28; i += 1) {
        const step = steps[Math.floor(rng() * steps.length)];
        const view = new Sprite(texture);
        view.anchor.set(0.5);
        view.tint = tint;
        view.blendMode = 'add';
        view.width = view.height = 8 + rng() * 8;
        const mote: CaveMote = {
          view,
          homeX: step.x,
          homeY: step.y,
          spread: 16,
          vx: (rng() - 0.5) * 8,
          vy: style.rise * 0.5 - rng() * 3,
          phase: rng() * Math.PI * 2,
          life: rng() * 5,
          maxLife: 4 + rng() * 4,
          alpha: 0.25 + rng() * 0.25,
          sway: style.sway,
          twinkle: style.twinkle,
        };
        view.x = mote.homeX + (rng() - 0.5) * mote.spread;
        view.y = mote.homeY + (rng() - 0.5) * mote.spread * 0.6;
        this.caveLayer.addChild(view);
        this.entranceMotes.push(mote);
      }
    }
  }

  /**
   * Shade under the surface, drawn over the solid cave backdrop: tunnels read
   * as terrain in shadow from outside, not as a flat fill or a black void.
   */
  private paintSubsoilShadow(): void {
    const terrain = this.engine.terrain;
    const g = this.subsoilShadow;
    g.clear();
    g.moveTo(0, terrain.surfaceY(0));
    for (let x = 4; x <= WORLD_W; x += 4) g.lineTo(x, terrain.surfaceY(x));
    g.lineTo(WORLD_W, terrain.waterY);
    g.lineTo(0, terrain.waterY);
    g.closePath();
    // Fixed near-black, not a soil tone: deep front rock already reaches the
    // darkest soil color, so a soil-colored shade merges with it at depth and
    // the tunnel edge vanishes. Blending toward black keeps a tonal step at
    // every depth while the texture underneath still shows through.
    g.fill({ color: 0x0d0906, alpha: 0.7 });
  }

  /** Inverted glow: transparent at the centre, opaque darkness at the rim. */
  private sightDarknessTextureGen(): Texture {
    if (this.sightDarknessTexture) return this.sightDarknessTexture;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
      grad.addColorStop(0, 'rgba(8,5,3,0)');
      grad.addColorStop(0.1, 'rgba(8,5,3,0)');
      grad.addColorStop(0.13, 'rgba(8,5,3,0.85)');
      grad.addColorStop(0.22, 'rgba(8,5,3,1)');
      grad.addColorStop(1, 'rgba(8,5,3,1)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 256, 256);
    }
    this.sightDarknessTexture = Texture.from(canvas);
    return this.sightDarknessTexture;
  }

  private updateCaveAmbience(dt: number, paused: boolean): void {
    // Arm in the generated cave network (trench included) or strict subsoil.
    // The trench is open sky overhead, so activeSubsoil alone misses it; the
    // mouth-distance grid distinguishes it from a surface crater, which is
    // not part of the generated network and never arms the darkness.
    const worm = this.engine.activeWorm;
    this.updateSightLatch(worm);
    this.sightDarkness.visible = worm !== null && this.sightArmed;
    if (worm && this.sightDarkness.visible) this.sightDarkness.position.set(worm.x, worm.y - WORM.radius);
    if (paused) return;
    this.updateMotes(this.caveMotes, dt, true);
    // Entrance dust: same drift/lifecycle, but always visible — it marks the
    // trench mouth from the surface, before any worm gets near it.
    this.updateMotes(this.entranceMotes, dt, false);
  }

  /**
   * Latched sight state: once inside the trench/tunnel air (generated cave
   * air, more than a body radius below the surface line) the strict
   * darkness stays armed through jumps and falls — a vertical jump crosses
   * the surface line at its apex, which must not pop vision off mid-air.
   * Releases only when grounded back on the surface side: shallow ground
   * near the mouth, or any grounded spot outside the network with no
   * rock overhead (a deep surface crater is surface play, not subsoil).
   * The depth margin keeps a jump over the mouth itself (straddle cells at
   * the surface line) on the surface side.
   */
  private updateSightLatch(worm: Worm | null): void {
    if (worm === null) {
      this.sightArmed = false;
      return;
    }
    // Eyes cell: the centre cell can sit in a rock seam between overlapping
    // ramp circles on a scalloped floor, reading as outside the network.
    const cell = ((((worm.y - WORM.radius) / CELL) | 0) * COLS) + ((worm.x / CELL) | 0);
    const depth = worm.y - this.engine.terrain.surfaceY(worm.x);
    const dist = cell >= 0 && cell < this.entranceDistances.length ? this.entranceDistances[cell] : -1;
    if (worm.parachuting) {
      this.sightArmed = false;
    } else if (this.engine.activeSubsoil || (depth > WORM.radius && dist >= 0)) {
      this.sightArmed = true;
    } else if (worm.onGround && dist < 4 && (depth <= WORM.radius || (dist < 0 && !this.engine.activeSubsoil))) {
      this.sightArmed = false;
    }
  }

  /** Shared mote drift/lifecycle; gated motes also need cave air in sight. */
  private updateMotes(motes: CaveMote[], dt: number, gated: boolean): void {
    const terrain = this.engine.terrain;
    for (const mote of motes) {
      mote.life += dt;
      mote.phase += dt * 1.4;
      const view = mote.view;
      view.x += (mote.vx + Math.sin(mote.phase) * mote.sway) * dt;
      view.y += mote.vy * dt;
      view.alpha = Math.sin(Math.min(1, mote.life / mote.maxLife) * Math.PI) * mote.alpha * (0.7 + 0.3 * Math.sin(mote.phase * mote.twinkle));
      const strayed = Math.abs(view.x - mote.homeX) > mote.spread || Math.abs(view.y - mote.homeY) > mote.spread;
      // Motes are drawn above the sky, so gated ones must stay in cave air.
      const underground = view.y > terrain.surfaceY(view.x) + 4 && view.y < terrain.waterY - 4;
      if (mote.life >= mote.maxLife || strayed || (gated && (!underground || terrain.isSolid(view.x, view.y)))) {
        mote.life = 0;
        view.x = mote.homeX + Math.sin(mote.phase) * mote.spread * 0.4;
        view.y = mote.homeY + Math.cos(mote.phase * 1.3) * mote.spread * 0.4;
      }
      // After the reset, so a mote moved back home is judged where it renders.
      view.visible = !gated || (underground && view.y > terrain.surfaceY(view.x) + 4 && view.y < terrain.waterY - 4 &&
        this.engine.canActiveSee(view.x, view.y));
    }
  }

  private drawWater(): void {
    const waterY = this.engine.terrain.waterY;
    // The body never moves: paint it once instead of clearing 3840 px every frame.
    if (!this.waterPainted) {
      this.waterPainted = true;
      // The sky already paints the sea body; only the shimmer bands are added
      // here so the menu and the match show the same water.
      for (let i = 0; i < 4; i += 1) {
        const y = waterY + 5 + i * 10;
        this.water
          .moveTo(0, y)
          .lineTo(WORLD_W, y)
          .stroke({ width: 1, color: i % 2 ? readPixiColor('--water-crest') : readPixiColor('--water-crest-warm'), alpha: 0.12 });
      }
    }
    // Only the surface animates: a slow swell with a second, deeper crest.
    const phase = this.time * 0.8;
    const step = 48;
    const points = Math.ceil(WORLD_W / step);
    this.waterSurface.clear();
    this.waterSurface.moveTo(0, waterY + 2 + Math.sin(phase) * 1.5);
    for (let i = 1; i <= points; i += 1) {
      const x = i * step;
      this.waterSurface.lineTo(x, waterY + 2 + Math.sin(phase + x * 0.006) * 1.5);
    }
    this.waterSurface.stroke({ width: 2, color: readPixiColor('--water-crest'), alpha: 0.2 + Math.sin(phase) * 0.04 });
    this.waterSurface.moveTo(0, waterY + 7 + Math.sin(phase * 0.7 + 1) * 2);
    for (let i = 1; i <= points; i += 1) {
      const x = i * step;
      this.waterSurface.lineTo(x, waterY + 7 + Math.sin(phase * 0.7 + 1 + x * 0.004) * 2);
    }
    this.waterSurface.stroke({ width: 1, color: readPixiColor('--water-crest-warm'), alpha: 0.08 + Math.sin(phase * 0.7) * 0.02 });
  }

  get windText(): string {
    return this.lastSnapshot ? windLabel(this.lastSnapshot.wind) : '';
  }

  destroy(): void {
    this.engine.terrain.onCarve = null;
    for (const view of this.wormViews.values()) view.destroy();
    this.wormViews.clear();
    for (const view of this.mobViews.values()) view.destroy();
    this.mobViews.clear();
    for (const bubble of this.speechBubbles) bubble.destroy();
    this.speechBubbles.length = 0;
    this.speechQueue.clear();
    this.app.ticker.stop();
    this.app.destroy(true, { children: true, texture: true, textureSource: true });
  }
}

export type ArenaHandle = { renderer: ArenaRenderer; ticker: Ticker };
