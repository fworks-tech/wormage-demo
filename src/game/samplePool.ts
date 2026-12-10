interface SoundDef {
  category: string;
  variants: number;
  file: string;
  gain: number;
  pitchJitter: number;
}

interface SoundManifest {
  version: number;
  sounds: Record<string, SoundDef>;
}

interface PlayOptions {
  /** Pan from -1 (left) to 1 (right), clamped. */
  pan?: number;
  /** Linear gain multiplier applied on top of the manifest gain. */
  volume?: number;
}

const MAX_VOICES = 24;
/** Stop the oldest voice of a category when its cap is reached. */
const CATEGORY_CAP: Record<string, number> = { weapon: 6, impact: 8, worm: 6, mob: 4, environment: 4, ui: 3 };

interface Voice {
  source: AudioBufferSourceNode;
  category: string;
}

/**
 * Decoded sample playback behind the synthesized kit. Every failure (no
 * manifest, missing file, bad decode) is silent: callers fall back to
 * synthesis, so the pool must never throw.
 */
export class SamplePool {
  private buffers = new Map<string, AudioBuffer[]>();
  private voices: Voice[] = [];
  private manifest: SoundManifest | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly ctx: AudioContext,
    private readonly master: AudioNode,
    private readonly baseUrl = '/sounds/',
  ) {}

  /** Loads the manifest and decodes every variant. Concurrent calls share one load; a failed manifest may be retried by a later call. */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.doLoad().then((ok) => {
      if (!ok) this.loading = null;
    });
    return this.loading;
  }

  private async doLoad(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}sounds.json`);
      if (!res.ok) return false;
      const manifest = (await res.json()) as SoundManifest;
      if (manifest?.version !== 1 || typeof manifest.sounds !== 'object' || manifest.sounds === null) return false;
      this.manifest = manifest;
    } catch {
      return false; // no manifest: the synth fallback keeps working
    }
    // shortcut: every variant decodes up front; revisit with lazy per-sound loading if real files grow large.
    const jobs: Promise<void>[] = [];
    const decoded = new Map<string, Array<AudioBuffer | null>>();
    for (const [id, def] of Object.entries(this.manifest.sounds)) {
      if (!def || !Number.isInteger(def.variants) || def.variants < 1 || typeof def.file !== 'string') continue;
      const slots: Array<AudioBuffer | null> = Array.from({ length: def.variants }, () => null);
      decoded.set(id, slots);
      for (let n = 1; n <= def.variants; n += 1) {
        const url = `${this.baseUrl}${def.file.replace('{n}', String(n))}`;
        jobs.push(
          fetch(url)
            .then((r) => (r.ok ? r.arrayBuffer() : null))
            .then((data) => (data ? this.ctx.decodeAudioData(data) : null))
            .then((buf) => {
              slots[n - 1] = buf;
            })
            .catch(() => {
              slots[n - 1] = null; // missing or corrupt variant: skip silently
            }),
        );
      }
    }
    await Promise.all(jobs);
    for (const [id, slots] of decoded) {
      this.buffers.set(id, slots.filter((b): b is AudioBuffer => b !== null));
    }
    return true;
  }

  /** True when at least one variant of this sound decoded. */
  has(id: string): boolean {
    return (this.buffers.get(id)?.length ?? 0) > 0;
  }

  /** True when at least one variant of any sound decoded. */
  hasAnySample(): boolean {
    for (const list of this.buffers.values()) {
      if (list.length > 0) return true;
    }
    return false;
  }

  /** Plays a random variant. Returns false when there is no sample, so callers can fall back to synthesis. */
  play(id: string, options: PlayOptions = {}): boolean {
    const list = this.buffers.get(id);
    const def = this.manifest?.sounds[id];
    if (!list || list.length === 0 || !def) return false;

    this.enforceCategoryCap(def.category);

    const buffer = list[Math.floor(Math.random() * list.length)];
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1 + (Math.random() * 2 - 1) * def.pitchJitter;

    const gain = this.ctx.createGain();
    gain.gain.value = def.gain * (options.volume ?? 1);

    // StereoPanner is missing only in very old engines; panning is decoration there.
    let tail: AudioNode = gain;
    let panner: StereoPannerNode | null = null;
    if (typeof this.ctx.createStereoPanner === 'function') {
      panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, options.pan ?? 0));
      gain.connect(panner);
      tail = panner;
    }
    source.connect(gain);
    tail.connect(this.master);

    const voice: Voice = { source, category: def.category };
    this.voices.push(voice);
    if (this.voices.length > MAX_VOICES) this.stop(this.voices[0]);
    source.onended = () => {
      this.voices = this.voices.filter((v) => v !== voice);
      source.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };
    source.start();
    return true;
  }

  /** Stops every playing voice, e.g. when the kit is muted, suspended or torn down. */
  stopAll(): void {
    for (const voice of [...this.voices]) this.stop(voice);
  }

  private enforceCategoryCap(category: string): void {
    const cap = CATEGORY_CAP[category];
    if (cap === undefined) return;
    const same = this.voices.filter((v) => v.category === category);
    for (let i = 0; i < same.length - cap + 1; i += 1) this.stop(same[i]);
  }

  private stop(voice: Voice): void {
    try {
      voice.source.stop();
    } catch {
      // already stopped
    }
    this.voices = this.voices.filter((v) => v !== voice);
  }
}
