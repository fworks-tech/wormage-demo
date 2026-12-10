import { afterEach, describe, expect, test, vi } from 'vitest';
import { SamplePool } from '../../src/game/samplePool';
import { SoundKit } from '../../src/game/audio';
import { FakeAudioContext } from '../helpers/fakeAudioContext';

const MANIFEST = {
  version: 1,
  sounds: {
    'fire.test': { category: 'weapon', variants: 2, file: 'fire-{n}.ogg', gain: 0.8, pitchJitter: 0.05 },
    'ui.test': { category: 'ui', variants: 1, file: 'ui.ogg', gain: 0.5, pitchJitter: 0 },
    'impact.test': { category: 'impact', variants: 1, file: 'impact.ogg', gain: 0.6, pitchJitter: 0.05 },
    'worm.test': { category: 'worm', variants: 1, file: 'worm.ogg', gain: 0.6, pitchJitter: 0.05 },
    'mob.test': { category: 'mob', variants: 1, file: 'mob.ogg', gain: 0.6, pitchJitter: 0.05 },
    'env.test': { category: 'environment', variants: 1, file: 'env.ogg', gain: 0.6, pitchJitter: 0.05 },
  },
};

function stubFetch(handler: (url: string) => Response): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => handler(url)));
}

function manifestResponse(): Response {
  return new Response(JSON.stringify(MANIFEST), { status: 200 });
}

function audioResponse(): Response {
  return new Response(new ArrayBuffer(8), { status: 200 });
}

async function loadedPool(handler: (url: string) => Response): Promise<{ pool: SamplePool; ctx: FakeAudioContext }> {
  stubFetch(handler);
  const ctx = new FakeAudioContext();
  const pool = new SamplePool(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, '/sounds/');
  await pool.load();
  return { pool, ctx };
}

const okHandler = (url: string): Response => (url.endsWith('sounds.json') ? manifestResponse() : audioResponse());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeAudioContext.instances = [];
});

describe('SamplePool.load', () => {
  test('a 404 manifest leaves the pool empty and load still resolves', async () => {
    const { pool } = await loadedPool(() => new Response(null, { status: 404 }));
    expect(pool.has('fire.test')).toBe(false);
    expect(pool.play('fire.test')).toBe(false);
  });

  test('a throwing fetch leaves the pool empty and load still resolves', async () => {
    stubFetch(() => {
      throw new Error('network down');
    });
    const ctx = new FakeAudioContext();
    const pool = new SamplePool(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, '/sounds/');
    await expect(pool.load()).resolves.toBeUndefined();
    expect(pool.play('fire.test')).toBe(false);
  });

  test('concurrent loads fetch the manifest once', async () => {
    let manifestFetches = 0;
    stubFetch((url) => {
      if (url.endsWith('sounds.json')) manifestFetches += 1;
      return okHandler(url);
    });
    const ctx = new FakeAudioContext();
    const pool = new SamplePool(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, '/sounds/');
    await Promise.all([pool.load(), pool.load()]);
    await pool.load();
    expect(manifestFetches).toBe(1);
    expect(pool.has('fire.test')).toBe(true);
  });

  test('a failed manifest load may be retried by a later call', async () => {
    let available = false;
    let manifestFetches = 0;
    const { pool } = await loadedPool((url) => {
      if (url.endsWith('sounds.json')) {
        manifestFetches += 1;
        return available ? manifestResponse() : new Response(null, { status: 404 });
      }
      return audioResponse();
    });
    expect(pool.has('fire.test')).toBe(false);
    available = true;
    await pool.load();
    expect(manifestFetches).toBe(2);
    expect(pool.has('fire.test')).toBe(true);
    expect(pool.play('fire.test')).toBe(true);
  });

  test('a missing variant is skipped and the sound still plays', async () => {
    const { pool } = await loadedPool((url) =>
      url.includes('fire-2') ? new Response(null, { status: 404 }) : okHandler(url),
    );
    expect(pool.has('fire.test')).toBe(true);
    expect(pool.play('fire.test')).toBe(true);
  });

  test('a variant that fails to decode is skipped', async () => {
    const { pool } = await loadedPool((url) =>
      url.includes('fire-1') ? new Response(new ArrayBuffer(0), { status: 200 }) : okHandler(url),
    );
    expect(pool.has('fire.test')).toBe(true);
    expect(pool.play('fire.test')).toBe(true);
  });

  test('an unknown id never plays', async () => {
    const { pool } = await loadedPool(okHandler);
    expect(pool.has('nope')).toBe(false);
    expect(pool.play('nope')).toBe(false);
  });
});

describe('SamplePool.play', () => {
  test('pan is clamped to [-1, 1] and volume scales the manifest gain', async () => {
    const { pool, ctx } = await loadedPool(okHandler);
    expect(pool.play('fire.test', { pan: 5, volume: 0.5 })).toBe(true);
    expect(ctx.panners.at(-1)?.pan.value).toBe(1);
    expect(ctx.gains.at(-1)?.gain.value).toBeCloseTo(0.4);
    expect(pool.play('fire.test', { pan: -5 })).toBe(true);
    expect(ctx.panners.at(-1)?.pan.value).toBe(-1);
  });

  test('pitch jitter stays within the manifest bounds', async () => {
    const { pool, ctx } = await loadedPool(okHandler);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(pool.play('fire.test')).toBe(true);
    expect(ctx.sources.at(-1)?.playbackRate.value).toBeCloseTo(0.95);
    vi.spyOn(Math, 'random').mockReturnValue(0.9999);
    expect(pool.play('fire.test')).toBe(true);
    expect(ctx.sources.at(-1)?.playbackRate.value).toBeLessThanOrEqual(1.05);
    expect(ctx.sources.at(-1)?.playbackRate.value).toBeGreaterThan(1);
  });

  test('the weapon category cap stops the oldest voice', async () => {
    const { pool, ctx } = await loadedPool(okHandler);
    for (let i = 0; i < 7; i += 1) expect(pool.play('fire.test')).toBe(true);
    expect(ctx.sources[0].stops).toBe(1);
    expect(ctx.sources[1].stops).toBe(0);
    expect(ctx.sources[6].starts).toBe(1);
  });

  test('the global voice cap stops the oldest voice across categories', async () => {
    const { pool, ctx } = await loadedPool(okHandler);
    // Fill every category cap below the global one: 6+8+6+4 = 24 voices.
    for (let i = 0; i < 6; i += 1) pool.play('fire.test');
    for (let i = 0; i < 8; i += 1) pool.play('impact.test');
    for (let i = 0; i < 6; i += 1) pool.play('worm.test');
    for (let i = 0; i < 4; i += 1) pool.play('mob.test');
    expect(ctx.sources).toHaveLength(24);
    expect(pool.play('env.test')).toBe(true);
    expect(ctx.sources[0].stops).toBe(1);
    expect(ctx.sources[24].starts).toBe(1);
  });

  test('stopAll stops every playing voice', async () => {
    const { pool, ctx } = await loadedPool(okHandler);
    pool.play('fire.test');
    pool.play('ui.test');
    pool.stopAll();
    expect(ctx.sources.every((s) => s.stops === 1)).toBe(true);
  });
});

describe('SoundKit.playOrSynth', () => {
  function stubKit(): { kit: SoundKit; ctx: () => FakeAudioContext } {
    vi.stubGlobal('window', { AudioContext: FakeAudioContext });
    const kit = new SoundKit(true);
    return { kit, ctx: () => FakeAudioContext.instances.at(-1)! };
  }

  test('falls back to synthesis when no sample exists, without a compressor in the path', async () => {
    stubFetch(() => new Response(null, { status: 404 }));
    const { kit, ctx } = stubKit();
    await kit.loadSamples('/sounds/');
    kit.playOrSynth('fire.test', 'fire', { pan: -0.5 });
    // The synth 'fire' voice is one sawtooth tone over a noise burst, panned like a sample would be.
    expect(ctx().oscillators).toHaveLength(1);
    expect(ctx().panners.at(-1)?.pan.value).toBe(-0.5);
    expect(ctx().compressors).toHaveLength(0);
  });

  test('plays the sample instead of synthesis when one exists, compressing the shared path', async () => {
    stubFetch(okHandler);
    const { kit, ctx } = stubKit();
    await kit.loadSamples('/sounds/');
    kit.playOrSynth('fire.test', 'fire', { pan: 0.5 });
    expect(ctx().oscillators).toHaveLength(0);
    expect(ctx().sources.some((s) => s.starts === 1)).toBe(true);
    expect(ctx().panners.at(-1)?.pan.value).toBe(0.5);
    expect(ctx().compressors).toHaveLength(1);
  });

  test('suspend stops sample voices before freezing the context', async () => {
    stubFetch(okHandler);
    const { kit, ctx } = stubKit();
    await kit.loadSamples('/sounds/');
    kit.playOrSynth('fire.test', 'fire');
    const source = ctx().sources.find((s) => s.starts === 1)!;
    kit.suspend();
    expect(source.stops).toBeGreaterThanOrEqual(1);
    expect(ctx().suspends).toBe(1);
  });

  test('muting stops sample voices', async () => {
    stubFetch(okHandler);
    const { kit, ctx } = stubKit();
    await kit.loadSamples('/sounds/');
    kit.playOrSynth('fire.test', 'fire');
    const source = ctx().sources.find((s) => s.starts === 1)!;
    kit.setEnabled(false);
    expect(source.stops).toBeGreaterThanOrEqual(1);
  });

  test('enabling sound does not start a sample load by itself', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchFn);
    const { kit } = stubKit();
    kit.setEnabled(true);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
