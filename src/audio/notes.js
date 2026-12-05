// Note maths and random note picking. Pure: runs in node and the browser.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Inclusive midi ranges. `kid` (C4 to A4) is the default. */
export const RANGES = { low: [55, 64], kid: [60, 69], high: [64, 72] };

const NATURAL_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11]);
const MAX_LEAP = 7;

/** A4 = midi 69 = 440 Hz. */
export function midiToFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Fractional midi number for a frequency in Hz. */
export function freqToMidi(freq) {
  return 69 + 12 * Math.log2(freq / 440);
}

/** 60 -> "C4", 61 -> "C#4". Fractional input is rounded to the nearest note. */
export function noteName(midi) {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const octave = Math.floor(m / 12) - 1;
  return `${NOTE_NAMES[pc]}${octave}`;
}

/**
 * Cents of `freq` relative to `targetMidi`. Positive = sharp (too high).
 * With `octaveFold`, whole octaves are removed first so the result is in
 * [-600, 600): an adult singing an octave lower still counts.
 */
export function centsOff(freq, targetMidi, { octaveFold = true } = {}) {
  const cents = (freqToMidi(freq) - targetMidi) * 100;
  if (!octaveFold) return cents;
  return ((((cents + 600) % 1200) + 1200) % 1200) - 600;
}

function isNatural(midi) {
  return NATURAL_PITCH_CLASSES.has(((midi % 12) + 12) % 12);
}

function pick(list, rng) {
  const i = Math.floor(rng() * list.length);
  return list[Math.min(Math.max(i, 0), list.length - 1)];
}

/**
 * Random midi notes in `range` (inclusive). naturalsOnly = white keys only.
 * No two consecutive notes are equal, and consecutive leaps are at most
 * 7 semitones whenever the range allows it. Deterministic for a given rng.
 */
export function pickNotes(
  count = 10,
  { range = RANGES.kid, naturalsOnly = true, rng = Math.random } = {},
) {
  const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]];
  let pool = [];
  for (let m = Math.ceil(lo); m <= Math.floor(hi); m++) {
    if (!naturalsOnly || isNatural(m)) pool.push(m);
  }
  // A range with no white keys (e.g. [61, 61]) falls back to every note.
  if (pool.length === 0) {
    for (let m = Math.ceil(lo); m <= Math.floor(hi); m++) pool.push(m);
  }
  if (pool.length === 0) return [];

  const notes = [];
  let prev = null;
  for (let i = 0; i < count; i++) {
    let options = pool;
    if (prev !== null) {
      const different = pool.filter((m) => m !== prev);
      if (different.length > 0) {
        const near = different.filter((m) => Math.abs(m - prev) <= MAX_LEAP);
        options = near.length > 0 ? near : different;
      }
    }
    prev = pick(options, rng);
    notes.push(prev);
  }
  return notes;
}
