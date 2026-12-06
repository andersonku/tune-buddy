import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RANGES } from '../src/audio/notes.js';
import {
  MAJOR_SCALE,
  SOLFEGE,
  PATTERNS,
  degreeToMidi,
  solfegeFor,
  keyName,
  pickTunes,
} from '../src/audio/phrases.js';

// Small deterministic PRNG so pickTunes tests are reproducible.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const levelsFor = (count) => Array.from({ length: count }, (_, i) => 1 + Math.floor((i * 3) / count));

test('MAJOR_SCALE and SOLFEGE match the spec', () => {
  assert.deepEqual(MAJOR_SCALE, [0, 2, 4, 5, 7, 9, 11]);
  assert.deepEqual(SOLFEGE, ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti']);
});

test('degreeToMidi: in octave, above and below', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((d) => degreeToMidi(60, d)), [60, 62, 64, 65, 67, 69, 71]);
  assert.equal(degreeToMidi(60, 7), 72, 'do above');
  assert.equal(degreeToMidi(60, 9), 76, 'mi above');
  assert.equal(degreeToMidi(60, 14), 84, 'two octaves up');
  assert.equal(degreeToMidi(60, -1), 59, 'ti below');
  assert.equal(degreeToMidi(60, -3), 55, 'sol below');
  assert.equal(degreeToMidi(60, -7), 48, 'do below');
  assert.equal(degreeToMidi(60, -8), 47, 'ti an octave below ti');
  // Other keys: E♭ major.
  assert.deepEqual([-1, 0, 2, 4, 5, 7].map((d) => degreeToMidi(63, d)), [62, 63, 67, 70, 72, 75]);
});

test('solfegeFor wraps by octave', () => {
  assert.equal(solfegeFor(0), 'do');
  assert.equal(solfegeFor(4), 'sol');
  assert.equal(solfegeFor(6), 'ti');
  assert.equal(solfegeFor(7), 'do');
  assert.equal(solfegeFor(9), 'mi');
  assert.equal(solfegeFor(-1), 'ti');
  assert.equal(solfegeFor(-3), 'sol');
  assert.equal(solfegeFor(-7), 'do');
  assert.equal(solfegeFor(-8), 'ti');
});

test('keyName for all 12 tonics and any octave', () => {
  const expected = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  for (let pc = 0; pc < 12; pc++) {
    assert.equal(keyName(60 + pc), expected[pc], `tonic ${60 + pc}`);
    assert.equal(keyName(48 + pc), expected[pc], `tonic ${48 + pc}`);
    assert.equal(keyName(72 + pc), expected[pc], `tonic ${72 + pc}`);
  }
  assert.equal(keyName(63), 'E♭');
});

test('PATTERNS obey the spec rules', () => {
  assert.ok(PATTERNS.length >= 18 && PATTERNS.length <= 24, `about 20 patterns, got ${PATTERNS.length}`);
  const seen = new Set();
  for (const { degrees, level } of PATTERNS) {
    const label = `${level}: ${degrees.join(',')}`;
    assert.ok([1, 2, 3].includes(level), label);
    assert.ok(degrees.every(Number.isInteger), label);
    assert.ok([0, 2, 4].includes(degrees[0]), `starts on do, mi or sol: ${label}`);
    assert.ok(!seen.has(degrees.join(',')), `duplicate ${label}`);
    seen.add(degrees.join(','));

    const steps = degrees.slice(1).map((d, i) => Math.abs(d - degrees[i]));
    const semis = degrees.slice(1).map((d, i) => Math.abs(degreeToMidi(60, d) - degreeToMidi(60, degrees[i])));
    assert.ok(steps.every((s) => s > 0), `no repeated notes: ${label}`);
    assert.ok(semis.every((s) => s <= 7), `leaps at most a fifth: ${label}`);
    // Mostly do..la; ti below / do above only appear in level 3.
    assert.ok(degrees.every((d) => d >= -1 && d <= 7), label);
    if (level < 3) assert.ok(degrees.every((d) => d >= 0 && d <= 5), `do..la only: ${label}`);

    if (level === 1) {
      assert.equal(degrees.length, 3, label);
      assert.ok(steps.every((s) => s === 1), `steps only: ${label}`);
    } else if (level === 2) {
      assert.ok(degrees.length >= 3 && degrees.length <= 4, label);
      assert.ok(steps.every((s) => s <= 2), `skips of a third at most: ${label}`);
      assert.ok(steps.some((s) => s === 2), `has a skip: ${label}`);
    } else {
      assert.ok(degrees.length >= 4 && degrees.length <= 5, label);
    }
  }
  // ti below / do above are used sparingly.
  const outside = PATTERNS.filter((p) => p.degrees.some((d) => d < 0 || d > 5));
  assert.ok(outside.length <= 3, `${outside.length} patterns leave do..la`);
  for (const level of [1, 2, 3]) {
    assert.ok(PATTERNS.filter((p) => p.level === level).length >= 5, `level ${level} has choice`);
  }
});

test('PATTERNS are frozen', () => {
  assert.ok(Object.isFrozen(PATTERNS));
  assert.ok(Object.isFrozen(PATTERNS[0]));
  assert.ok(Object.isFrozen(PATTERNS[0].degrees));
});

const patternKey = (degrees) => degrees.join(',');
const levelOf = new Map(PATTERNS.map((p) => [patternKey(p.degrees), p.level]));

function checkRound(tunes, count, range, label) {
  assert.equal(tunes.length, count, label);
  const [lo, hi] = range;
  const tonic = tunes[0]?.tonic;
  const expectedLevels = levelsFor(count);
  tunes.forEach((t, i) => {
    const at = `${label} tune ${i}`;
    assert.equal(t.tonic, tonic, `one key per round: ${at}`);
    assert.equal(t.keyName, keyName(tonic), at);
    assert.ok(levelOf.has(patternKey(t.degrees)), `degrees come from PATTERNS: ${at}`);
    assert.equal(t.level, levelOf.get(patternKey(t.degrees)), at);
    assert.equal(t.level, expectedLevels[i], `level ramp: ${at}`);
    assert.deepEqual(t.notes, t.degrees.map((d) => degreeToMidi(tonic, d)), at);
    t.notes.forEach((m) => assert.ok(Number.isInteger(m) && m >= lo && m <= hi, `${at} note ${m} out of range`));
    if (i > 0) assert.notEqual(patternKey(t.degrees), patternKey(tunes[i - 1].degrees), `consecutive repeat: ${at}`);
  });
}

test('pickTunes: 6 tunes over many seeds and all RANGES', () => {
  for (const [name, range] of Object.entries(RANGES)) {
    const keys = new Set();
    for (let seed = 1; seed <= 300; seed++) {
      const tunes = pickTunes(6, { range, rng: mulberry32(seed) });
      checkRound(tunes, 6, range, `${name} seed ${seed}`);
      assert.deepEqual(tunes.map((t) => t.level), [1, 1, 2, 2, 3, 3]);
      // With this many shapes, a round of 6 never needs to repeat one.
      assert.equal(new Set(tunes.map((t) => patternKey(t.degrees))).size, 6, `${name} seed ${seed}`);
      keys.add(tunes[0].keyName);
    }
    assert.ok(keys.size >= 6, `${name} uses a variety of keys: ${[...keys]}`);
  }
});

test('pickTunes: other counts split levels into thirds', () => {
  for (const count of [1, 2, 3, 4, 5, 7, 9, 12, 30]) {
    for (const [name, range] of Object.entries(RANGES)) {
      for (let seed = 1; seed <= 40; seed++) {
        checkRound(pickTunes(count, { range, rng: mulberry32(seed) }), count, range, `${name} n=${count} seed ${seed}`);
      }
    }
  }
  assert.deepEqual(levelsFor(3), [1, 2, 3]);
  assert.deepEqual(levelsFor(9), [1, 1, 1, 2, 2, 2, 3, 3, 3]);
  assert.deepEqual(pickTunes(0, { rng: mulberry32(1) }), []);
});

test('pickTunes: defaults to 6 tunes in the kid range', () => {
  const tunes = pickTunes(undefined, { rng: mulberry32(5) });
  checkRound(tunes, 6, RANGES.kid, 'default');
  assert.equal(pickTunes().length, 6);
});

test('pickTunes: deterministic with injected rng', () => {
  for (const range of Object.values(RANGES)) {
    assert.deepEqual(pickTunes(6, { range, rng: mulberry32(42) }), pickTunes(6, { range, rng: mulberry32(42) }));
  }
  const a = JSON.stringify(Array.from({ length: 10 }, (_, s) => pickTunes(6, { rng: mulberry32(s) })));
  const b = JSON.stringify(Array.from({ length: 10 }, (_, s) => pickTunes(6, { rng: mulberry32(s + 100) })));
  assert.notEqual(a, b);
});

test('pickTunes: rng edge values and returned arrays are fresh copies', () => {
  for (const rng of [() => 0, () => 0.999999999]) {
    for (const range of Object.values(RANGES)) checkRound(pickTunes(6, { range, rng }), 6, range, 'edge rng');
  }
  const [first] = pickTunes(1, { rng: mulberry32(1) });
  first.degrees.push(99);
  assert.ok(PATTERNS.every((p) => !p.degrees.includes(99)));
});

test('pickTunes: narrow and odd ranges', () => {
  // Reversed range behaves like the sorted one.
  checkRound(pickTunes(6, { range: [69, 60], rng: mulberry32(3) }), 6, [60, 69], 'reversed');
  // A range of 4 semitones only fits small shapes; levels borrow, notes stay in range.
  const narrow = pickTunes(6, { range: [60, 64], rng: mulberry32(3) });
  assert.equal(narrow.length, 6);
  narrow.forEach((t, i) => {
    t.notes.forEach((m) => assert.ok(m >= 60 && m <= 64));
    assert.equal(t.tonic, narrow[0].tonic);
    if (i > 0) assert.notEqual(patternKey(t.degrees), patternKey(narrow[i - 1].degrees));
  });
  // Nothing fits a single note: skip everything.
  assert.deepEqual(pickTunes(6, { range: [60, 60], rng: mulberry32(1) }), []);
});

// ---------------------------------------------------------------------------
// tone.js: imports in node, and playPhrase scheduling against a fake context.

test('tone.js imports in node and is silent without Web Audio', async () => {
  assert.equal(typeof globalThis.window, 'undefined');
  const tone = await import('../src/audio/tone.js');
  for (const name of ['playNote', 'playPhrase', 'stopAll', 'playChime']) {
    assert.equal(typeof tone[name], 'function', name);
  }
  const calls = [];
  const phrase = tone.playPhrase([60, 62, 64], { onNote: (i) => calls.push(i) });
  await phrase.done;
  phrase.stop();
  const note = tone.playNote(60);
  await note.done;
  tone.stopAll();
  assert.deepEqual(calls, []);
});

class FakeParam {
  constructor(value = 0) {
    this.value = value;
    this.events = [];
  }
  setValueAtTime(v, t) {
    this.events.push(['set', v, t]);
  }
  linearRampToValueAtTime(v, t) {
    this.events.push(['ramp', v, t]);
  }
  setTargetAtTime(v, t, tau) {
    this.events.push(['target', v, t, tau]);
  }
}

class FakeNode {
  connect(dest) {
    this.dest = dest;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeContext {
  constructor() {
    this.born = performance.now();
    this.state = 'running';
    this.destination = new FakeNode();
    this.oscillators = [];
    FakeContext.last = this;
  }
  get currentTime() {
    return (performance.now() - this.born) / 1000;
  }
  createGain() {
    const node = new FakeNode();
    node.gain = new FakeParam(1);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeNode();
    node.frequency = new FakeParam(350);
    node.Q = new FakeParam(1);
    return node;
  }
  createOscillator() {
    const ctx = this;
    const osc = new FakeNode();
    osc.frequency = new FakeParam(440);
    osc.onended = null;
    osc.start = (t) => {
      osc.startAt = t;
    };
    osc.stop = (t) => {
      osc.stopAt = t;
      clearTimeout(osc.endTimer);
      osc.endTimer = setTimeout(() => osc.onended && osc.onended(), Math.max(0, (t - ctx.currentTime) * 1000));
    };
    this.oscillators.push(osc);
    return osc;
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = async (promise, ms = 20) =>
  Promise.race([promise.then(() => true), wait(ms).then(() => false)]);

async function withFakeAudio() {
  globalThis.window = { AudioContext: FakeContext };
  const tone = await import('../src/audio/tone.js');
  const { getAudioContext } = await import('../src/audio/context.js');
  return { tone, ctx: getAudioContext() };
}

test('playPhrase schedules notes on the context clock and calls onNote in time', async () => {
  const { tone, ctx } = await withFakeAudio();
  const before = ctx.oscillators.length;
  const calls = [];
  const noteDuration = 0.1;
  const gap = 0.05;
  const midis = [60, 64, 67];
  const handle = tone.playPhrase(midis, {
    noteDuration,
    gap,
    onNote: (i) => calls.push({ i, at: ctx.currentTime }),
  });
  const oscs = ctx.oscillators.slice(before);
  assert.equal(oscs.length, midis.length * 2, 'triangle + octave per note');
  const triangles = oscs.filter((o) => o.type === 'triangle');
  const t0 = triangles[0].startAt;
  triangles.forEach((o, i) => {
    assert.ok(Math.abs(o.startAt - (t0 + i * (noteDuration + gap))) < 1e-9, `note ${i} start`);
    assert.ok(Math.abs(o.frequency.events[0][1] - 440 * 2 ** ((midis[i] - 69) / 12)) < 1e-9);
    assert.ok(o.stopAt > o.startAt + noteDuration, 'release tail after the note');
  });
  assert.equal(await settled(handle.done), false, 'still playing');

  await handle.done;
  assert.deepEqual(calls.map((c) => c.i), [0, 1, 2]);
  calls.forEach(({ i, at }) => {
    const start = triangles[i].startAt;
    assert.ok(at >= start - 0.02 && at <= start + 0.2, `onNote(${i}) at ${at}, note starts ${start}`);
  });
  const lastEnd = Math.max(...oscs.map((o) => o.stopAt));
  assert.ok(ctx.currentTime >= lastEnd - 0.02, 'done after the final release');
});

test('playPhrase stop() resolves done at once and cancels pending onNote calls', async () => {
  const { tone } = await withFakeAudio();
  const calls = [];
  const handle = tone.playPhrase([60, 62, 64, 65], {
    noteDuration: 0.1,
    gap: 0.05,
    onNote: (i) => calls.push(i),
  });
  await wait(90);
  handle.stop();
  assert.equal(await settled(handle.done), true);
  await wait(500);
  assert.deepEqual(calls, [0]);
  handle.stop(); // safe to call twice
});

test('new playback stops the old one; stopAll stops phrases', async () => {
  const { tone, ctx } = await withFakeAudio();
  const phrase = tone.playPhrase([60, 62, 64]);
  const note = tone.playNote(67, { sustain: true });
  assert.equal(await settled(phrase.done), true, 'playNote stopped the phrase');
  assert.equal(await settled(note.done), false);

  const before = ctx.oscillators.length;
  const phrase2 = tone.playPhrase([60, 62]);
  assert.equal(await settled(note.done), true, 'playPhrase stopped the note');
  const phrase2Oscs = ctx.oscillators.slice(before);
  const phrase3 = tone.playPhrase([64, 65]);
  assert.equal(await settled(phrase2.done), true, 'playPhrase stopped the phrase');
  // The stopped phrase's not-yet-started notes are stopped too.
  phrase2Oscs.forEach((o) => assert.ok(o.stopAt < o.startAt + 0.5));

  tone.stopAll();
  assert.equal(await settled(phrase3.done), true, 'stopAll stopped the phrase');

  const empty = tone.playPhrase([]);
  assert.equal(await settled(empty.done), true);
});

test('playNote keeps its sound: envelope and voice unchanged', async () => {
  const { tone, ctx } = await withFakeAudio();
  const before = ctx.oscillators.length;
  const handle = tone.playNote(69, { duration: 1.5 });
  const [tri, octave] = ctx.oscillators.slice(before);
  assert.equal(tri.type, 'triangle');
  assert.equal(octave.type, 'sine');
  assert.equal(tri.frequency.events[0][1], 440);
  assert.equal(octave.frequency.events[0][1], 880);
  const t0 = tri.startAt;
  // The envelope gain feeds the low-pass, which feeds the master gain.
  const env = tri.dest.dest;
  const filter = env.dest;
  assert.equal(filter.type, 'lowpass');
  assert.equal(filter.frequency.value, 440 * 6);
  assert.deepEqual(env.gain.events, [
    ['set', 0, t0],
    ['ramp', 0.3, t0 + 0.03],
    ['target', 0.22, t0 + 0.03, 0.25],
    ['target', 0, t0 + 1.5, 0.08],
  ]);
  assert.ok(Math.abs(tri.stopAt - (t0 + 1.5 + 0.48)) < 1e-9);
  assert.equal(filter.dest.dest, ctx.destination);
  handle.stop();
  assert.equal(await settled(handle.done), true);
});

// playPhrase with per-note durations and rests (song lines).
const near = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} vs ${b}`);
const releaseAt = (tri) => tri.dest.dest.gain.events.find((e) => e[0] === 'target' && e[1] === 0)[2];

test('playPhrase durations: each note gets its own slot, legato 0.04 s gap, rests delay', async () => {
  const { tone, ctx } = await withFakeAudio();
  const before = ctx.oscillators.length;
  const calls = [];
  const durations = [0.15, 0.25, 0.15];
  const handle = tone.playPhrase([60, 62, 64], {
    durations,
    restsBefore: { 1: 0.1 },
    onNote: (i) => calls.push({ i, at: ctx.currentTime }),
  });
  const oscs = ctx.oscillators.slice(before);
  const triangles = oscs.filter((o) => o.type === 'triangle');
  assert.equal(triangles.length, 3);
  const t0 = triangles[0].startAt;
  const starts = [t0, t0 + 0.15 + 0.1, t0 + 0.15 + 0.1 + 0.25];
  triangles.forEach((o, i) => {
    near(o.startAt, starts[i], `note ${i} start`);
    near(releaseAt(o) - o.startAt, durations[i] - 0.04, `note ${i} sounds for its slot minus the gap`);
  });

  await handle.done;
  assert.deepEqual(calls.map((c) => c.i), [0, 1, 2], 'onNote fires once per sung note, in order');
  calls.forEach(({ i, at }) => {
    assert.ok(at >= starts[i] - 0.02 && at <= starts[i] + 0.2, `onNote(${i}) at ${at}, note starts ${starts[i]}`);
  });
  assert.ok(calls[1].at - calls[0].at >= 0.2, 'the rest delays note 1');
  const lastEnd = Math.max(...oscs.map((o) => o.stopAt));
  assert.ok(ctx.currentTime >= lastEnd - 0.02, 'done after the last release');
});

test('playPhrase restsBefore as an array, also without durations and before the first note', async () => {
  const { tone, ctx } = await withFakeAudio();
  const before = ctx.oscillators.length;
  const calls = [];
  const handle = tone.playPhrase([60, 62], {
    noteDuration: 0.1,
    gap: 0.05,
    restsBefore: [0.2, 0.1, 5], // a rest after the last note is not played
    onNote: (i) => calls.push({ i, at: ctx.currentTime }),
  });
  const triangles = ctx.oscillators.slice(before).filter((o) => o.type === 'triangle');
  const lead = triangles[0].startAt - ctx.currentTime;
  assert.ok(lead > 0.2 && lead < 0.3, `first note waits for its rest (${lead})`);
  near(triangles[1].startAt - triangles[0].startAt, 0.1 + 0.05 + 0.1, 'step + rest');
  near(releaseAt(triangles[0]) - triangles[0].startAt, 0.1, 'noteDuration unchanged');
  assert.equal(await settled(handle.done, 150), false, 'not done during the opening rest');
  await handle.done;
  assert.deepEqual(calls.map((c) => c.i), [0, 1]);
  assert.ok(calls[0].at >= triangles[0].startAt - 0.02, 'onNote(0) waits for the rest');
});

test('playPhrase durations: explicit gap, bad entries fall back to noteDuration', async () => {
  const { tone, ctx } = await withFakeAudio();
  const before = ctx.oscillators.length;
  const handle = tone.playPhrase([60, 62, 64], { durations: [0.2, 'x', -1], noteDuration: 0.1, gap: 0 });
  const triangles = ctx.oscillators.slice(before).filter((o) => o.type === 'triangle');
  const [a, b, c] = triangles;
  near(releaseAt(a) - a.startAt, 0.2, 'gap 0: sounds for the whole slot');
  near(b.startAt - a.startAt, 0.2, 'next note starts one slot later');
  near(releaseAt(b) - b.startAt, 0.1, 'bad entry uses noteDuration');
  near(c.startAt - b.startAt, 0.1, 'and its slot is noteDuration + gap');
  handle.stop();
  assert.equal(await settled(handle.done), true);
});
