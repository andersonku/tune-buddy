import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTE_NAMES,
  RANGES,
  midiToFreq,
  freqToMidi,
  noteName,
  centsOff,
  pickNotes,
} from '../src/audio/notes.js';

// Small deterministic PRNG so pickNotes tests are reproducible.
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

const close = (actual, expected, eps, msg) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${msg ?? ''} expected ${expected} got ${actual}`);

const isNatural = (m) => [0, 2, 4, 5, 7, 9, 11].includes(((m % 12) + 12) % 12);

test('NOTE_NAMES and RANGES match the spec', () => {
  assert.deepEqual(NOTE_NAMES, ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);
  assert.deepEqual(RANGES, { low: [55, 64], kid: [60, 69], high: [64, 72] });
});

test('midiToFreq / freqToMidi', () => {
  assert.equal(midiToFreq(69), 440);
  close(midiToFreq(60), 261.6256, 1e-3);
  close(midiToFreq(81), 880, 1e-9);
  close(midiToFreq(57), 220, 1e-9);
  assert.equal(freqToMidi(440), 69);
  close(freqToMidi(261.6256), 60, 1e-4);
  for (let m = 40; m <= 90; m++) close(freqToMidi(midiToFreq(m)), m, 1e-9, `round trip ${m}`);
});

test('noteName', () => {
  assert.equal(noteName(60), 'C4');
  assert.equal(noteName(61), 'C#4');
  assert.equal(noteName(69), 'A4');
  assert.equal(noteName(59), 'B3');
  assert.equal(noteName(72), 'C5');
  assert.equal(noteName(21), 'A0');
  assert.equal(noteName(60.4), 'C4');
});

test('centsOff sharp and flat', () => {
  close(centsOff(440, 69), 0, 1e-9);
  close(centsOff(440 * 2 ** (25 / 1200), 69), 25, 1e-9, 'sharp');
  close(centsOff(440 * 2 ** (-40 / 1200), 69), -40, 1e-9, 'flat');
  close(centsOff(midiToFreq(70), 69), 100, 1e-9, 'semitone sharp');
});

test('centsOff octave fold', () => {
  // An octave below / above folds to 0.
  close(centsOff(220, 69), 0, 1e-9);
  close(centsOff(880, 69), 0, 1e-9);
  close(centsOff(110 * 2 ** (10 / 1200), 69), 10, 1e-9);
  // Without folding the octave shows up.
  close(centsOff(220, 69, { octaveFold: false }), -1200, 1e-9);
  close(centsOff(880, 69, { octaveFold: false }), 1200, 1e-9);
  // Range is [-600, 600).
  close(centsOff(midiToFreq(75), 69), -600, 1e-9, 'tritone up folds to -600');
  close(centsOff(midiToFreq(63), 69), -600, 1e-9, 'tritone down is -600');
  close(centsOff(midiToFreq(74.99), 69), 599, 1e-6);
  for (let c = -3000; c <= 3000; c += 7.3) {
    const v = centsOff(440 * 2 ** (c / 1200), 69);
    assert.ok(v >= -600 && v < 600, `fold ${c} -> ${v}`);
  }
});

test('pickNotes: count, range, naturals, no repeats, leaps', () => {
  for (const [name, range] of Object.entries(RANGES)) {
    for (let seed = 1; seed <= 50; seed++) {
      const notes = pickNotes(10, { range, rng: mulberry32(seed) });
      assert.equal(notes.length, 10, name);
      notes.forEach((m, i) => {
        assert.ok(Number.isInteger(m));
        assert.ok(m >= range[0] && m <= range[1], `${name} out of range ${m}`);
        assert.ok(isNatural(m), `${name} not natural ${m}`);
        if (i > 0) {
          assert.notEqual(m, notes[i - 1], `${name} repeat at ${i}`);
          assert.ok(Math.abs(m - notes[i - 1]) <= 7, `${name} leap ${notes[i - 1]} -> ${m}`);
        }
      });
    }
  }
});

test('pickNotes: defaults to kid range and 10 notes', () => {
  const notes = pickNotes(undefined, { rng: mulberry32(7) });
  assert.equal(notes.length, 10);
  notes.forEach((m) => assert.ok(m >= 60 && m <= 69));
  assert.equal(pickNotes().length, 10);
});

test('pickNotes: naturalsOnly false allows sharps', () => {
  const notes = pickNotes(200, { naturalsOnly: false, rng: mulberry32(3) });
  assert.ok(notes.some((m) => !isNatural(m)), 'expected at least one sharp');
  notes.forEach((m, i) => {
    assert.ok(m >= 60 && m <= 69);
    if (i > 0) assert.notEqual(m, notes[i - 1]);
  });
});

test('pickNotes: deterministic with injected rng', () => {
  assert.deepEqual(
    pickNotes(10, { rng: mulberry32(42) }),
    pickNotes(10, { rng: mulberry32(42) }),
  );
  assert.notDeepEqual(
    pickNotes(10, { rng: mulberry32(42) }),
    pickNotes(10, { rng: mulberry32(43) }),
  );
});

test('pickNotes: wide range keeps leaps <= 7, rng edge values are safe', () => {
  const notes = pickNotes(100, { range: [48, 84], rng: mulberry32(9) });
  for (let i = 1; i < notes.length; i++) assert.ok(Math.abs(notes[i] - notes[i - 1]) <= 7);
  // rng returning 0 or values near 1 must stay in range.
  const zeros = pickNotes(10, { rng: () => 0 });
  const ones = pickNotes(10, { rng: () => 0.999999999 });
  for (const list of [zeros, ones]) {
    list.forEach((m, i) => {
      assert.ok(m >= 60 && m <= 69);
      if (i > 0) assert.notEqual(m, list[i - 1]);
    });
  }
});

test('pickNotes: tiny ranges degrade gracefully', () => {
  // One possible note: repeats are unavoidable, but it must not throw or loop.
  assert.deepEqual(pickNotes(3, { range: [60, 60], rng: mulberry32(1) }), [60, 60, 60]);
  // Two possible notes: must alternate.
  const twoNotes = pickNotes(6, { range: [60, 61], naturalsOnly: false, rng: mulberry32(1) });
  assert.deepEqual(new Set(twoNotes), new Set([60, 61]));
  for (let i = 1; i < twoNotes.length; i++) assert.notEqual(twoNotes[i], twoNotes[i - 1]);
});
