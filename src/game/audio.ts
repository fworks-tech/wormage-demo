import { SamplePool } from './samplePool';

export type SfxName =
  | 'click'
  | 'fire'
  | 'boom'
  | 'mine'
  | 'jump'
  | 'bounce'
  | 'hurt'
  | 'bite'
  | 'death'
  | 'splash'
  | 'turn'
  | 'victory'
  | 'blip';

/** Synthesized sound kit with an optional sample pool on top: samples play when decoded files exist, synthesis is always the fallback. */
export class SoundKit {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private pool: SamplePool | null = null;
  /** Shared output bus for synth and samples; routed to destination directly until samples decode, then through a compressor. */
  private bus: AudioNode | null = null;
  private compressed = false;
  /** Scheduled sources, so mute/teardown can stop them before suspending. */
  private readonly live = new Set<OscillatorNode | AudioBufferSourceNode>();
  enabled: boolean;

  constructor(enabled: boolean) {
    this.enabled = enabled;
  }

  private ensure(): AudioContext | null {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noise) return this.noise;
    const length = Math.floor(ctx.sampleRate * 1.2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }

  play(name: SfxName, pan = 0): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = 0.35;
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      master.connect(panner);
      panner.connect(this.bus ?? ctx.destination);
    } else {
      master.connect(this.bus ?? ctx.destination);
    }

    const track = (src: OscillatorNode | AudioBufferSourceNode) => {
      this.live.add(src);
      src.onended = () => {
        this.live.delete(src);
      };
    };

    const tone = (freq: number, endFreq: number, duration: number, type: OscillatorType, gain = 0.5) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      env.gain.setValueAtTime(gain, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(env).connect(master);
      track(osc);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    };

    const noiseBurst = (duration: number, filterFreq: number, gain = 0.7) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer(ctx);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(filterFreq, now);
      filter.frequency.exponentialRampToValueAtTime(180, now + duration);
      const env = ctx.createGain();
      env.gain.setValueAtTime(gain, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + duration);
      src.connect(filter).connect(env).connect(master);
      track(src);
      src.start(now);
      src.stop(now + Math.min(duration, 1.1));
    };

    switch (name) {
      case 'click':
        tone(520, 320, 0.06, 'square', 0.14);
        break;
      case 'fire':
        noiseBurst(0.22, 1800, 0.35);
        tone(220, 60, 0.25, 'sawtooth', 0.18);
        break;
      case 'boom':
        noiseBurst(0.75, 1100, 0.9);
        tone(96, 32, 0.6, 'sine', 0.6);
        break;
      case 'jump':
        tone(240, 480, 0.14, 'triangle', 0.2);
        break;
      case 'bounce':
        tone(380, 220, 0.07, 'square', 0.12);
        break;
      case 'hurt':
        tone(180, 90, 0.16, 'sawtooth', 0.25);
        break;
      case 'bite':
        // Short muffled chomp for mob bites; the hurt zap stays for damage.
        noiseBurst(0.08, 520, 0.3);
        tone(110, 55, 0.09, 'triangle', 0.22);
        break;
      case 'death':
        tone(320, 60, 0.7, 'triangle', 0.3);
        break;
      case 'splash':
        noiseBurst(0.4, 900, 0.3);
        break;
      case 'turn':
        tone(440, 660, 0.12, 'sine', 0.2);
        break;
      case 'blip':
        tone(620, 620, 0.04, 'square', 0.12);
        break;
      case 'victory':
        [523, 659, 784, 1047].forEach((f, i) => {
          const osc = ctx.createOscillator();
          const env = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.value = f;
          const start = now + i * 0.12;
          env.gain.setValueAtTime(0.0001, start);
          env.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
          env.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
          osc.connect(env).connect(master);
          track(osc);
          osc.start(start);
          osc.stop(start + 0.35);
        });
        break;
      case 'mine':
        // Deeper thud + debris rattle — distinct from 'boom'.
        noiseBurst(0.5, 600, 0.7);
        tone(72, 28, 0.5, 'sine', 0.5);
        tone(140, 60, 0.25, 'square', 0.15);
        break;
      default:
        break;
    }
  }

  /**
   * Creates the sample pool once and loads its manifest. Safe to skip or
   * repeat: synthesis stays the fallback, and a missing manifest just
   * leaves the pool empty (a later call retries).
   */
  async loadSamples(baseUrl = `${import.meta.env.BASE_URL}sounds/`): Promise<void> {
    if (this.pool) {
      await this.pool.load();
      this.insertCompressor();
      return;
    }
    try {
      const ctx = this.ensure();
      if (!ctx) return;
      const gain = typeof ctx.createGain === 'function' ? ctx.createGain() : null;
      this.bus = gain ?? ctx.destination;
      this.bus.connect(ctx.destination);
      this.pool = new SamplePool(ctx, this.bus, baseUrl);
    } catch {
      return; // blocked context: synthesis fallback, exactly as before
    }
    await this.pool.load();
    this.insertCompressor();
  }

  /** Routes the shared bus through a compressor, but only once samples exist — synth-only playback stays exactly as it was. */
  private insertCompressor(): void {
    const ctx = this.ctx;
    if (this.compressed || !ctx || !this.bus || !this.pool?.hasAnySample()) return;
    if (typeof ctx.createDynamicsCompressor !== 'function') return;
    try {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 4;
      comp.connect(ctx.destination);
      this.bus.disconnect();
      this.bus.connect(comp);
      this.compressed = true;
    } catch {
      // Limiter is decoration: the bus still reaches the destination.
    }
  }

  /** Plays a sample when one exists for this id, otherwise the synth voice with the same name (pan applies to both paths). */
  playOrSynth(sampleId: string, synthName: SfxName, options: { pan?: number } = {}): void {
    if (!this.enabled) return;
    if (this.pool && this.ensure() && this.pool.play(sampleId, options)) return;
    this.play(synthName, options.pan ?? 0);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.ensure();
    } else {
      this.pool?.stopAll();
    }
  }

  /** Stop scheduled nodes, then freeze rendering so nothing leaks into later screens. */
  suspend(): void {
    this.pool?.stopAll();
    for (const src of this.live) {
      try {
        src.stop();
      } catch {
        // Already stopped: onended cleans up the set.
      }
      try {
        src.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.live.clear();
    if (this.ctx?.state === 'running') void this.ctx.suspend().catch(() => {});
  }
}
