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

/** Single pooled bubble: rounded body, tail, and wrapped label. */
export class SpeechBubble {
  readonly root = new Container();
  private readonly body = new Graphics();
  private readonly label: Text;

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
    // Bounds arrive in world units while the bubble keeps screen-size text via
    // inverse scale: convert local px footprints to world before clamping.
    const inv = 1 / baseScale;
    const half = Math.min(
      (SPEECH.wrapPx / 2 + SPEECH.paddingX + 24) * inv,
      (bounds.right - bounds.left) / 2 - SPEECH.edgeMarginPx * inv,
    );
    const cx = Math.min(
      bounds.right - half - SPEECH.edgeMarginPx * inv,
      Math.max(bounds.left + half + SPEECH.edgeMarginPx * inv, view.x),
    );
    const w = Math.min(SPEECH.wrapPx, this.label.width) + SPEECH.paddingX * 2;
    const h = this.label.height + SPEECH.paddingY * 2;
    const hWorld = h * inv;
    const offsetWorld = SPEECH.offsetY * inv;
    const belowGapWorld = 12 * inv;
    const above = view.y - offsetWorld - hWorld > bounds.top;
    const by = above ? view.y - offsetWorld - hWorld : view.y + belowGapWorld;
    const bob = reduced || view.phase !== 'hold' ? 0 : Math.sin(time * 3) * 2 * inv;
    // Enter pops with ease-out-back; exit fades. update(0) freezes via t.
    const scale = reduced ? 1 : view.phase === 'enter' ? 1 + 2.2 * (view.t - 1) ** 3 + 1.2 * (view.t - 1) ** 2 + view.t * 0 : 1;
    this.root.position.set(cx, by + bob);
    this.root.scale.set(Math.max(0.01, reduced ? 1 : view.phase === 'enter' ? Math.max(0.01, scale) : 1) / baseScale);
    this.root.alpha = reduced ? 1 : view.phase === 'exit' ? view.t : 1;

    this.body.clear();
    // Tail points back at the worm.
    const tailDir = above ? 1 : -1;
    this.body.moveTo(-6, tailDir > 0 ? h : 0).lineTo(6, tailDir > 0 ? h : 0).lineTo(0, tailDir > 0 ? h + SPEECH.tailPx : -SPEECH.tailPx).closePath().fill(style.bone);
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
