import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch, rmsOf, RMS_THRESHOLD, CLARITY_THRESHOLD } from '../src/audio/pitch.js';

const SAMPLE_RATES = [48000, 44100];
const SIZE = 2048;

const cents = (freq, ref) => 1200 * Math.log2(freq / ref);

/** Sum of sine harmonics: amps[k] is the amplitude of harmonic k + 1. */
function harmonics(f0, sampleRate, amps, { phaseSeed = 0, size = SIZE, gain = 0.5 } = {}) {
  const out = new Float32Array(size);
  const norm = amps.reduce((a, b) => a + Math.abs(b), 0) || 1;
  amps.forEach((amp, k) => {
    const h = k + 1;
    if (h * f0 >= sampleRate / 2) return;
    const phase = (phaseSeed * (k + 1) * 1.7) % (2 * Math.PI);
    for (let i = 0; i < size; i++) {
      out[i] += (gain * amp * Math.sin((2 * Math.PI * h * f0 * i) / sampleRate + phase)) / norm;
    }
  });
  return out;
}

const sine = (f0, sampleRate, amp = 0.5) => harmonics(f0, sampleRate, [1], { gain: amp });

// Sawtooth-ish: 1/k amplitudes for the first 12 harmonics.
const sawAmps = Array.from({ length: 12 }, (_, k) => 1 / (k + 1));
// Voice-like with a weak fundamental and a dominant 2nd harmonic.
const weakFundamentalAmps = [0.15, 1, 0.7, 0.4, 0.3, 0.15];
// Square-ish: odd harmonics only.
const squareAmps = Array.from({ length: 12 }, (_, k) => ((k + 1) % 2 ? 1 / (k + 1) : 0));

// Deterministic white noise.
function noise(amp, seed = 1, size = SIZE) {
  let s = seed >>> 0;
  const out = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = amp * (s / 2147483648 - 1);
  }
  return out;
}

for (const sr of SAMPLE_RATES) {
  test(`sines within 5 cents @ ${sr} Hz`, () => {
    for (const f of [130.81, 261.63, 440, 659.25]) {
      const { freq, clarity } = detectPitch(sine(f, sr), sr);
      assert.notEqual(freq, null, `${f} Hz returned null`);
      assert.ok(Math.abs(cents(freq, f)) <= 5, `${f} Hz -> ${freq} (${cents(freq, f).toFixed(2)} c)`);
      assert.ok(clarity >= CLARITY_THRESHOLD, `${f} Hz clarity ${clarity}`);
    }
  });

  test(`range edges 75 Hz and 1000 Hz @ ${sr} Hz`, () => {
    for (const f of [75, 1000]) {
      const { freq } = detectPitch(sine(f, sr), sr);
      assert.notEqual(freq, null, `${f} Hz returned null`);
      assert.ok(Math.abs(cents(freq, f)) <= 5, `${f} Hz -> ${freq}`);
    }
  });

  test(`harmonic-rich waves return the fundamental (no octave errors) @ ${sr} Hz`, () => {
    const shapes = { saw: sawAmps, weakFundamental: weakFundamentalAmps, square: squareAmps };
    for (const [shape, amps] of Object.entries(shapes)) {
      for (const f of [110, 196, 261.63, 349.23, 440, 523.25, 659.25]) {
        for (const phaseSeed of [0, 1, 2]) {
          const { freq, clarity } = detectPitch(harmonics(f, sr, amps, { phaseSeed }), sr);
          assert.notEqual(freq, null, `${shape} ${f} Hz returned null (clarity ${clarity})`);
          const c = cents(freq, f);
          assert.ok(Math.abs(c) <= 10, `${shape} ${f} Hz -> ${freq.toFixed(2)} Hz (${c.toFixed(1)} c)`);
        }
      }
    }
  });

  test(`harmonic-rich wave with light noise still finds the fundamental @ ${sr} Hz`, () => {
    for (const f of [196, 261.63, 392]) {
      const clean = harmonics(f, sr, weakFundamentalAmps);
      const n = noise(0.02, 7);
      const mixed = clean.map((v, i) => v + n[i]);
      const { freq } = detectPitch(mixed, sr);
      assert.notEqual(freq, null);
      assert.ok(Math.abs(cents(freq, f)) <= 10, `${f} Hz -> ${freq}`);
    }
  });

  test(`silence returns null @ ${sr} Hz`, () => {
    const { freq, clarity } = detectPitch(new Float32Array(SIZE), sr);
    assert.equal(freq, null);
    assert.equal(clarity, 0);
  });

  test(`white noise returns null @ ${sr} Hz`, () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { freq, clarity } = detectPitch(noise(0.5, seed), sr);
      assert.equal(freq, null, `noise seed ${seed} gave ${freq} (clarity ${clarity})`);
      assert.ok(clarity < CLARITY_THRESHOLD);
    }
  });

  test(`out-of-range tones are not reported in range @ ${sr} Hz`, () => {
    // 40 Hz is below the search range: whatever comes back must not be a
    // confident in-range pitch other than an exact harmonic of 40 Hz.
    const low = detectPitch(sine(40, sr), sr);
    if (low.freq !== null) {
      const ratio = low.freq / 40;
      assert.ok(Math.abs(ratio - Math.round(ratio)) < 0.02, `40 Hz -> ${low.freq}`);
    }
    const high = detectPitch(sine(2000, sr), sr);
    if (high.freq !== null) assert.ok(high.freq <= 1133, `2000 Hz -> ${high.freq}`);
  });
}

test('rmsOf and gate threshold', () => {
  assert.equal(rmsOf(new Float32Array(16)), 0);
  const s = sine(440, 48000, 0.5);
  assert.ok(Math.abs(rmsOf(s) - 0.5 / Math.SQRT2) < 0.01);
  assert.ok(RMS_THRESHOLD > 0 && RMS_THRESHOLD < 0.05);
  assert.ok(rmsOf(noise(0.001)) < RMS_THRESHOLD, 'very quiet noise is gated');
});

test('pitch.js imports in node without browser globals', async () => {
  assert.equal(typeof globalThis.window, 'undefined');
  const mod = await import('../src/audio/pitch.js');
  assert.equal(typeof mod.startListening, 'function');
  assert.equal(typeof mod.detectPitch, 'function');
});

test('startListening rejects with code "unsupported" without getUserMedia', async () => {
  const { startListening } = await import('../src/audio/pitch.js');
  // node 24 has a global navigator without mediaDevices.
  await assert.rejects(startListening(() => {}), (err) => err.code === 'unsupported');
});

test('startListening frames carry rawFreq (unsmoothed) next to the median-smoothed freq', async () => {
  const { startListening, SMOOTHING_SIZE } = await import('../src/audio/pitch.js');
  const sr = 48000;
  // One buffer per detector frame: a steady A4, one stray B4, then silence.
  const feed = [440, 440, 440, 493.88, 440, 0, 0];
  let reads = 0;

  class FakeNode {
    connect() {}
    disconnect() {}
  }
  class FakeContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = sr;
      this.destination = new FakeNode();
    }
    createMediaStreamSource() {
      return new FakeNode();
    }
    createGain() {
      const node = new FakeNode();
      node.gain = { value: 1 };
      return node;
    }
    createAnalyser() {
      const node = new FakeNode();
      node.fftSize = 2048;
      node.getFloatTimeDomainData = (buf) => {
        const f = feed[Math.min(reads, feed.length - 1)];
        reads++;
        const s = f ? sine(f, sr, 0.3) : new Float32Array(buf.length);
        buf.set(s.subarray(0, buf.length));
      };
      return node;
    }
  }
  const stream = { getTracks: () => [{ stop() {} }] };

  const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia: async () => stream } },
    configurable: true,
    writable: true,
  });
  globalThis.window = { AudioContext: FakeContext };
  try {
    const frames = [];
    let handle;
    await new Promise((resolve, reject) => {
      startListening((frame) => {
        frames.push(frame);
        if (frames.length === feed.length) resolve();
      }).then((h) => {
        handle = h;
      }, reject);
    });
    handle.stop();

    assert.ok(SMOOTHING_SIZE >= 3);
    frames.forEach((frame, i) => {
      assert.ok('rawFreq' in frame, `frame ${i} has rawFreq`);
      for (const key of ['freq', 'clarity', 'rms', 'time']) assert.ok(key in frame, `frame ${i} has ${key}`);
      if (feed[i]) {
        assert.ok(Math.abs(cents(frame.rawFreq, feed[i])) <= 5, `frame ${i} raw ${frame.rawFreq}`);
        assert.ok(Math.abs(cents(frame.freq, 440)) <= 5, `frame ${i} smoothed ${frame.freq}`);
      } else {
        assert.equal(frame.rawFreq, null, `frame ${i} gated`);
        assert.equal(frame.freq, null, `frame ${i} gated`);
      }
    });
    // The stray B4 shows in rawFreq but the median keeps freq on A4.
    assert.ok(Math.abs(cents(frames[3].rawFreq, 493.88)) <= 5);
    assert.ok(Math.abs(cents(frames[3].freq, 440)) <= 5);
  } finally {
    delete globalThis.window;
    if (navDescriptor) Object.defineProperty(globalThis, 'navigator', navDescriptor);
    else delete globalThis.navigator;
  }
});
