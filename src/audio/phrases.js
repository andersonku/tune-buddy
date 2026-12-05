// Little tunes (phrase mode): major-key scale maths, kid-friendly tune shapes
// and random tune picking. Pure: runs in node and the browser.

import { RANGES } from './notes.js';

export const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
export const SOLFEGE = ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'];

// Usual major-key spellings: flats for the black keys, G♭ for 6.
const KEY_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

const mod = (n, m) => ((n % m) + m) % m;

/** Midi note of a scale degree. 0 = do, 7 = do an octave up, -1 = ti below. */
export function degreeToMidi(tonicMidi, degree) {
  const octave = Math.floor(degree / 7);
  return tonicMidi + 12 * octave + MAJOR_SCALE[mod(degree, 7)];
}

/** Solfège syllable of a scale degree, wrapping by octave (-1 -> 'ti', 7 -> 'do'). */
export function solfegeFor(degree) {
  return SOLFEGE[mod(degree, 7)];
}

/** Display name of the major key on `tonicMidi`, e.g. 63 -> "E♭". */
export function keyName(tonicMidi) {
  return KEY_NAMES[mod(Math.round(tonicMidi), 12)];
}

const pattern = (level, ...degrees) => Object.freeze({ degrees: Object.freeze(degrees), level });

/**
 * Hand-picked tune shapes, as scale degrees (0 = do). Every shape starts on
 * do, mi or sol and no leap is bigger than a fifth.
 * Level 1: 3 notes, steps only.
 * Level 2: 3 or 4 notes with skips of a third (sol-mi-do, the "cuckoo" sol-mi-sol).
 * Level 3: 4 or 5 notes, small skips; ti below / do above used sparingly.
 */
export const PATTERNS = Object.freeze([
  // Level 1
  pattern(1, 0, 1, 0), // do re do
  pattern(1, 2, 1, 0), // mi re do ("Hot cross buns")
  pattern(1, 0, 1, 2), // do re mi
  pattern(1, 2, 1, 2), // mi re mi
  pattern(1, 4, 3, 2), // sol fa mi
  pattern(1, 2, 3, 4), // mi fa sol
  pattern(1, 4, 5, 4), // sol la sol
  // Level 2
  pattern(2, 4, 2, 0), // sol mi do
  pattern(2, 4, 2, 4), // sol mi sol ("cuckoo")
  pattern(2, 0, 2, 1, 0), // do mi re do
  pattern(2, 0, 1, 2, 0), // do re mi do ("Frère Jacques")
  pattern(2, 2, 4, 3, 2), // mi sol fa mi
  pattern(2, 4, 2, 3, 4), // sol mi fa sol
  pattern(2, 4, 5, 4, 2), // sol la sol mi
  // Level 3
  pattern(3, 2, 4, 5, 4, 2), // mi sol la sol mi
  pattern(3, 4, 2, 5, 4, 2), // sol mi la sol mi (playground chant)
  pattern(3, 0, 2, 4, 2, 0), // do mi sol mi do
  pattern(3, 2, 1, 0, 1, 2), // mi re do re mi ("Mary had a little lamb")
  pattern(3, 4, 3, 2, 1, 0), // sol fa mi re do
  pattern(3, 2, 0, -1, 0), // mi do ti do (ti below)
  pattern(3, 4, 5, 7, 4), // sol la do sol (do above)
]);

function pick(list, rng) {
  const i = Math.floor(rng() * list.length);
  return list[Math.min(Math.max(i, 0), list.length - 1)];
}

/** Level for tune `i` of `count`: first third level 1, middle third 2, last third 3. */
function levelFor(i, count) {
  return 1 + Math.min(2, Math.floor((i * 3) / count));
}

function fits(p, tonic, lo, hi) {
  return p.degrees.every((d) => {
    const m = degreeToMidi(tonic, d);
    return m >= lo && m <= hi;
  });
}

/**
 * Random little tunes for one round, all in one major key.
 * Returns [{ keyName, tonic, notes, degrees, level }]. The key is chosen so
 * every tune fits in `range` (inclusive midi). Levels ramp in thirds (6 tunes:
 * 1, 1, 2, 2, 3, 3). No two consecutive tunes are the same, and a round avoids
 * repeating a shape when the key allows it. Patterns that fit no key in the
 * range are skipped; if nothing fits at all the result is []. Deterministic
 * for a given rng.
 */
export function pickTunes(count = 6, { range = RANGES.kid, rng = Math.random } = {}) {
  const [lo, hi] = range[0] <= range[1] ? range : [range[1], range[0]];
  const levels = Array.from({ length: Math.max(0, Math.floor(count)) }, (_, i) =>
    levelFor(i, count),
  );
  if (levels.length === 0) return [];

  // For each candidate tonic, the patterns of each level that fit the range.
  // Tonics can sit up to an octave below the range (tunes on sol/la/do above).
  const candidates = [];
  for (let tonic = Math.ceil(lo) - 12; tonic <= Math.floor(hi) + 1; tonic++) {
    const byLevel = { 1: [], 2: [], 3: [] };
    for (const p of PATTERNS) if (fits(p, tonic, lo, hi)) byLevel[p.level].push(p);
    candidates.push({ tonic, byLevel });
  }

  // How many tunes of each level the round needs.
  const need = { 1: 0, 2: 0, 3: 0 };
  levels.forEach((l) => need[l]++);

  // Prefer keys with a choice at every needed level (so no forced repeats),
  // then keys with at least one shape per needed level, then any key with a
  // shape at all (levels borrow from the nearest level that has one).
  const enough = (c, min) => [1, 2, 3].every((l) => need[l] === 0 || c.byLevel[l].length >= min(l));
  const tiers = [
    candidates.filter((c) => enough(c, (l) => Math.min(need[l], 2))),
    candidates.filter((c) => enough(c, () => 1)),
    candidates.filter((c) => c.byLevel[1].length + c.byLevel[2].length + c.byLevel[3].length > 0),
  ];
  const pool = tiers.find((t) => t.length > 0);
  if (!pool) return [];
  const { tonic, byLevel } = pick(pool, rng);
  const name = keyName(tonic);

  const used = new Set();
  const tunes = [];
  let prev = null;
  for (const level of levels) {
    // Wanted level first, then the nearest level (easier on a tie) that has a
    // shape other than the previous tune. Within a level, unused shapes first.
    // Only when a single shape fits at all does a tune repeat.
    const order = [level, level - 1, level + 1, level - 2, level + 2].filter((l) => l >= 1 && l <= 3);
    let options = [prev];
    for (const l of order) {
      const notPrev = byLevel[l].filter((p) => p !== prev);
      if (notPrev.length > 0) {
        const fresh = notPrev.filter((p) => !used.has(p));
        options = fresh.length > 0 ? fresh : notPrev;
        break;
      }
    }
    const p = pick(options, rng);
    used.add(p);
    prev = p;
    tunes.push({
      keyName: name,
      tonic,
      notes: p.degrees.map((d) => degreeToMidi(tonic, d)),
      degrees: [...p.degrees],
      level: p.level,
    });
  }
  return tunes;
}
