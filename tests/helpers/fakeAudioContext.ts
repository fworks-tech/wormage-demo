interface FakeNode {
  connect: (dest: unknown) => unknown;
  disconnect: () => void;
}

function fakeNode(): FakeNode {
  return { connect: (dest) => dest, disconnect: () => {} };
}

interface FakeParam {
  value: number;
  setValueAtTime: () => void;
  exponentialRampToValueAtTime: () => void;
}

function fakeParam(): FakeParam {
  return { value: 0, setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} };
}

interface FakeGain extends FakeNode {
  gain: FakeParam;
}

interface FakePanner extends FakeNode {
  pan: { value: number };
}

interface FakeSource extends FakeNode {
  buffer: unknown;
  playbackRate: { value: number };
  onended: (() => void) | null;
  starts: number;
  stops: number;
}

interface FakeOscillator extends FakeNode {
  type: string;
  frequency: FakeParam;
  onended: (() => void) | null;
  starts: number;
}

interface FakeCompressor extends FakeNode {
  threshold: FakeParam;
  ratio: FakeParam;
}

/** Minimal AudioContext surface used by SamplePool and SoundKit tests. */
export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  state = 'running';
  sampleRate = 44100;
  currentTime = 0;
  destination = fakeNode();
  sources: FakeSource[] = [];
  gains: FakeGain[] = [];
  panners: FakePanner[] = [];
  oscillators: FakeOscillator[] = [];
  compressors: FakeCompressor[] = [];
  suspends = 0;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  resume(): Promise<void> {
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspends += 1;
    return Promise.resolve();
  }

  createGain(): FakeGain {
    const gain: FakeGain = { ...fakeNode(), gain: fakeParam() };
    this.gains.push(gain);
    return gain;
  }

  createStereoPanner(): FakePanner {
    const panner: FakePanner = { ...fakeNode(), pan: { value: 0 } };
    this.panners.push(panner);
    return panner;
  }

  createDynamicsCompressor(): FakeCompressor {
    const comp: FakeCompressor = { ...fakeNode(), threshold: fakeParam(), ratio: fakeParam() };
    this.compressors.push(comp);
    return comp;
  }

  createBufferSource(): FakeSource {
    const source: FakeSource = {
      ...fakeNode(),
      buffer: null,
      playbackRate: { value: 1 },
      onended: null,
      starts: 0,
      stops: 0,
    };
    const start = () => {
      source.starts += 1;
    };
    const stop = () => {
      source.stops += 1;
    };
    this.sources.push(source);
    return Object.assign(source, { start, stop });
  }

  createOscillator(): FakeOscillator {
    const osc: FakeOscillator = {
      ...fakeNode(),
      type: '',
      frequency: fakeParam(),
      onended: null,
      starts: 0,
    };
    const start = () => {
      osc.starts += 1;
    };
    this.oscillators.push(osc);
    return Object.assign(osc, { start, stop: () => {} });
  }

  createBiquadFilter(): FakeNode & { type: string; frequency: FakeParam } {
    return { ...fakeNode(), type: '', frequency: fakeParam() };
  }

  createBuffer(_channels: number, length: number): { getChannelData: () => Float32Array } {
    return { getChannelData: () => new Float32Array(length) };
  }

  decodeAudioData(data: ArrayBuffer): Promise<{ duration: number }> {
    if (data.byteLength === 0) return Promise.reject(new Error('bad audio'));
    return Promise.resolve({ duration: 1 });
  }
}
