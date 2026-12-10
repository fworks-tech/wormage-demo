import { Container, Graphics, Text } from 'pixi.js';
import { SPEECH } from './config';
import type { SpeechView } from './speech';

const FONT_DISPLAY = 'Anton, Impact, sans-serif';

/**
 * Browser- and palette-free inputs the renderer resolves: reduced motion and
 * the bone/accent colors. This file stays a pure Pixi view with no DOM reads.
 */
export interface SpeechStyle {
  reducedMotion: boolean;
  bone: number;
  accent: number;
}

export interface BubblePlacementInput {
  /** Speaker anchor in world units. */
  x: number;
  y: number;
  /** Body size in local px (pre-scale). */
  w: number;
  h: number;
  baseScale: number;
  /** Enter-pop scale (1 outside the enter phase). */
  popScale: number;
  bounds: { left: number; right: number; top: number };
  /** Latched side from the utterance's first frame; undefined decides now. */
  latchedBelow?: boolean;
}

export interface BubblePlacement {
  /** Bubble origin in world units. */
  cx: number;
  by: number;
  below: boolean;
  /** Tail apex in local px, tracking the speaker even when the body is clamped. */
  tailX: number;
}

/**
 * Pure placement math: clamp the body inside the camera bounds by its actual
 * half-width, keep the tail pointing at the speaker, and latch the
 * above/below side so camera pans cannot flip a live bubble mid-flight.
 */
export function bubblePlacement(input: BubblePlacementInput): BubblePlacement {
  const inv = 1 / input.baseScale;
  const halfWorld = (input.w / 2 + SPEECH.edgeMarginPx) * inv;
  const lo = input.bounds.left + halfWorld;
  const hi = input.bounds.right - halfWorld;
  const cx = lo <= hi ? Math.min(hi, Math.max(lo, input.x)) : (lo + hi) / 2;
  const hWorld = input.h * inv;
  const above = input.y - SPEECH.offsetY * inv - hWorld > input.bounds.top;
  const below = input.latchedBelow ?? !above;
  const by = below ? input.y + 12 * inv : input.y - SPEECH.offsetY * inv - hWorld;
  const pop = Math.max(0.01, input.popScale);
  const tailLimit = Math.max(0, input.w / 2 - 10);
  const tailX = Math.min(tailLimit, Math.max(-tailLimit, ((input.x - cx) * input.baseScale) / pop));
  return { cx, by, below, tailX };
}

/** Single pooled bubble: rounded body, tail, and wrapped label. */
export class SpeechBubble {
  readonly root = new Container();
  private readonly body = new Graphics();
  private readonly label: Text;
  private latchSeq = -1;
  private latchedBelow: boolean | undefined;

  constructor(bone: number) {
    this.label = new Text({
      text: '',
      style: {
        fontFamily: FONT_DISPLAY,
        fontSize: SPEECH.fontPx,
        fill: bone,
        wordWrap: true,
        wordWrapWidth: SPEECH.wrapPx,
        lineHeight: SPEECH.fontPx + 4,
      },
    });
    this.label.anchor.set(0.5, 1);
    this.root.addChild(this.body, this.label);
    this.root.visible = false;
  }

  render(view: SpeechView, baseScale: number, time: number, bounds: { left: number; right: number; top: number }, style: SpeechStyle): void {
    const reduced = style.reducedMotion;
    this.root.visible = true;
    // Reduced motion skips the typewriter, pop and fade: the line is simply there.
    this.label.text = reduced ? view.text : view.shown;
    const w = Math.min(SPEECH.wrapPx, this.label.width) + SPEECH.paddingX * 2;
    const h = this.label.height + SPEECH.paddingY * 2;
    // Enter pops with ease-out-back; exit fades. update(0) freezes via t.
    const popScale = Math.max(
      0.01,
      reduced ? 1 : view.phase === 'enter' ? 1 + 2.2 * (view.t - 1) ** 3 + 1.2 * (view.t - 1) ** 2 : 1,
    );
    if (this.latchSeq !== view.seq) {
      this.latchSeq = view.seq;
      this.latchedBelow = undefined;
    }
    const placement = bubblePlacement({
      x: view.x,
      y: view.y,
      w,
      h,
      baseScale,
      popScale,
      bounds,
      latchedBelow: this.latchedBelow,
    });
    this.latchedBelow = placement.below;
    const inv = 1 / baseScale;
    const bob = reduced || view.phase !== 'hold' ? 0 : Math.sin(time * 3) * 2 * inv;
    this.root.position.set(placement.cx, placement.by + bob);
    this.root.scale.set(popScale / baseScale);
    this.root.alpha = reduced ? 1 : view.phase === 'exit' ? view.t : 1;

    this.body.clear();
    // Tail points back at the worm, even when the body is clamped at an edge.
    const tailDir = placement.below ? -1 : 1;
    const tailBaseY = tailDir > 0 ? h : 0;
    this.body
      .moveTo(placement.tailX - 6, tailBaseY)
      .lineTo(placement.tailX + 6, tailBaseY)
      .lineTo(placement.tailX, tailBaseY + tailDir * SPEECH.tailPx)
      .closePath()
      .fill(style.bone);
    this.body.roundRect(-w / 2, 0, w, h, 8).fill(style.bone);
    this.body.roundRect(-w / 2, 0, w, h, 8).stroke({ width: 2, color: style.accent, alpha: 0.9 });
    // Label sits inside the body; dark text reads on the bone fill.
    this.label.position.set(0, h - SPEECH.paddingY);
    this.label.style.fill = 0x15201f;
  }

  hide(): void {
    this.root.visible = false;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
