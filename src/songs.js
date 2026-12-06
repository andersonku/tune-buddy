// My songs: the song text format (notes row + words row per song line),
// key shifting, and on-device storage. Pure: runs in node and the browser.
//
// Format (see SPEC.md "Part 3"):
//
//   title: Twinkle Twinkle Little Star
//   from: G          key the notes are written in
//   to: G            key to sing in (notes are shifted by keyShift(from, to))
//   tempo: 100       beats per minute, clamped to 40..200
//   transpose: 0     semitones, used only when from/to are both absent
//
//   G4 G4 D5 D5 E5 E5 D5:2       notes row: <letter><#|b|♯|♭?><octave>[:beats], r[:beats] = rest
//   Twin-kle twin-kle lit-tle star   words row: hyphens split syllables, lone _ = hold the note
//
// Blocks are separated by blank lines; `//` lines are ignored anywhere.

import { noteName } from './audio/notes.js';

export const STORAGE_KEY = 'tuneBuddy.songs.v1';

export const DEFAULT_TEMPO = 100;
export const MIN_TEMPO = 40;
export const MAX_TEMPO = 200;
export const MIN_BEATS = 0.25;
export const MAX_BEATS = 8;
/** Sung notes per line above which a "long line" warning is given. */
export const LONG_LINE = 12;
/** Kid range for warnings, inclusive: G3 (55) to E5 (76). */
export const KID_LOW = 55;
export const KID_HIGH = 76;

/**
 * The one built-in song: "Twinkle Twinkle Little Star", public-domain words
 * (Jane Taylor, 1806) to the traditional melody, in G major.
 */
export const EXAMPLE_SONG_TEXT = `title: Twinkle Twinkle Little Star
from: G
to: G
tempo: 100

G4 G4 D5 D5 E5 E5 D5:2
Twin-kle twin-kle lit-tle star

C5 C5 B4 B4 A4 A4 G4:2
How I won-der what you are

D5 D5 C5 C5 B4 B4 A4:2
Up a-bove the world so high

D5 D5 C5 C5 B4 B4 A4:2
Like a dia-mond in the sky

G4 G4 D5 D5 E5 E5 D5:2
Twin-kle twin-kle lit-tle star

C5 C5 B4 B4 A4 A4 G4:2
How I won-der what you are
`;

const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTAL = { '#': 1, '♯': 1, b: -1, '♭': -1 };
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const KNOWN_HEADERS = new Set(['title', 'from', 'to', 'tempo', 'transpose']);
const CONTINUE = '~'; // display text of a `_` syllable

const mod = (n, m) => ((n % m) + m) % m;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------
// Keys

/**
 * Parse a key name ("G", "f#", "Bb", "E♭", "D major") into
 * { name, pc }: name is normalised to an upper-case letter plus "#" or "b"
 * (the spelling the parent chose is kept), pc is the pitch class 0..11.
 * Returns null when it isn't a key.
 */
export function parseKey(text) {
  if (typeof text !== 'string') return null;
  const m = /^([A-Ga-g])([#b♯♭]?)$/u.exec(text.trim().replace(/\s*maj(or)?$/i, ''));
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const acc = m[2];
  const shift = acc ? ACCIDENTAL[acc] : 0;
  const name = letter + (shift === 1 ? '#' : shift === -1 ? 'b' : '');
  return { name, pc: mod(LETTER_PC[letter] + shift, 12) };
}

/**
 * Semitones to move notes written in `fromKey` so they are sung in `toKey`:
 * the shortest move, in -6..+5. A tritone (6 semitones either way) always
 * goes down, -6, so the result is predictable. Gb -> G = +1, C -> G = -5,
 * G -> C = +5, C -> F# = -6. Returns NaN if either key isn't a key.
 */
export function keyShift(fromKey, toKey) {
  const from = parseKey(fromKey);
  const to = parseKey(toKey);
  if (!from || !to) return NaN;
  const up = mod(to.pc - from.pc, 12);
  return up >= 6 ? up - 12 : up;
}

// ---------------------------------------------------------------------------
// Parsing

function parseBeats(text) {
  const s = text.trim();
  if (/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return Number(s);
  const frac = /^(\d+)\/(\d+)$/.exec(s);
  if (frac && Number(frac[2]) > 0) return Number(frac[1]) / Number(frac[2]);
  return NaN;
}

/**
 * Parse one token of a notes row.
 * Returns { rest: true, beats } | { midi, beats } | { error }.
 */
function parseNoteToken(token) {
  const colon = token.indexOf(':');
  const head = colon === -1 ? token : token.slice(0, colon);
  let beats = 1;
  if (colon !== -1) {
    beats = parseBeats(token.slice(colon + 1));
    if (!Number.isFinite(beats) || beats < MIN_BEATS || beats > MAX_BEATS) {
      return {
        error: `"${token}" has odd beats. After the colon put a number from ${MIN_BEATS} to ${MAX_BEATS}, like ${head || 'G4'}:2 or ${head || 'G4'}:0.5`,
      };
    }
  }
  if (/^r$/i.test(head)) return { rest: true, beats };

  const m = /^([A-Ga-g])([#b♯♭]?)(\d+)$/u.exec(head);
  if (m) {
    const octave = Number(m[3]);
    if (octave > 8) {
      return { error: `"${token}" has an odd octave number. Use 0 to 8; middle C is C4` };
    }
    const pc = LETTER_PC[m[1].toUpperCase()] + (m[2] ? ACCIDENTAL[m[2]] : 0);
    return { midi: (octave + 1) * 12 + pc, beats };
  }
  if (/^[A-Ga-g][#b♯♭]?$/u.test(head)) {
    return { error: `"${token}" needs an octave number, like ${head}4 (C4 is middle C)` };
  }
  return {
    error: `"${token}" is not a note. Use A to G with an octave number, like G4, F#4 or Bb3 (r is a rest)`,
  };
}

/** Split a words row into display syllables. `_` becomes "~". */
function splitSyllables(text) {
  const syllables = [];
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (word === '_') {
      syllables.push(CONTINUE);
      continue;
    }
    const parts = word.split('-');
    parts.forEach((part, i) => {
      if (!part) return;
      // The hyphen stays on the earlier syllable: "Twin-", "kle".
      const hyphen = i < parts.length - 1 ? '-' : '';
      syllables.push(part + hyphen);
    });
  }
  return syllables;
}

function headerMatch(text) {
  const m = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(text);
  if (!m) return null;
  const key = m[1].toLowerCase();
  if (KNOWN_HEADERS.has(key)) return { key, value: m[2].trim(), known: true };
  // Unknown settings need 3+ letters so "r:2" or "Gb:2" aren't taken for one.
  if (key.length >= 3) return { key, value: m[2].trim(), known: false };
  return null;
}

/**
 * Parse the song text format.
 * Returns { song, errors, warnings }. errors / warnings are arrays of
 * { line, message } with 1-based line numbers; `song` is null when there are
 * errors. song = { title, fromKey, toKey, transpose, tempo, lines } where
 * lines[] = { notes: [{ midi, beats, syllable }], rests: [{ index, beats }] },
 * midi is already transposed, and a rest's index is the sung note it comes
 * before (notes.length for a rest at the end of the line).
 * fromKey / toKey are normalised names ("G", "F#", "Bb") or null when absent.
 */
export function parseSong(text) {
  const errors = [];
  const warnings = [];
  const error = (line, message) => errors.push({ line, message });
  const warn = (line, message) => warnings.push({ line, message });

  const source = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
  const rows = source.split(/\r\n|\r|\n/).map((raw, i) => {
    const t = raw.replace(/\t/g, ' ').trim();
    return { line: i + 1, text: t, blank: t === '', comment: t.startsWith('//') };
  });

  // Header: `key: value` lines before the first notes row.
  const header = {};
  let i = 0;
  for (; i < rows.length; i++) {
    const row = rows[i];
    if (row.blank || row.comment) continue;
    const h = headerMatch(row.text);
    if (!h) break;
    if (h.known) header[h.key] = { value: h.value, line: row.line };
    else warn(row.line, `Line ${row.line}: "${h.key}:" is not a setting Tune Buddy knows, so it was skipped`);
  }

  const title = header.title?.value || 'Untitled song';

  let tempo = DEFAULT_TEMPO;
  if (header.tempo && header.tempo.value !== '') {
    const { value, line } = header.tempo;
    const n = Number(value);
    if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n)) {
      error(line, `Line ${line}: tempo should be a number of beats per minute, like 100`);
    } else if (n < MIN_TEMPO || n > MAX_TEMPO) {
      tempo = Math.min(MAX_TEMPO, Math.max(MIN_TEMPO, n));
      warn(line, `Line ${line}: tempo ${value} is outside ${MIN_TEMPO} to ${MAX_TEMPO}, so ${tempo} is used`);
    } else {
      tempo = n;
    }
  }

  const readKey = (key) => {
    const h = header[key];
    if (!h || h.value === '') return null;
    const parsed = parseKey(h.value);
    if (!parsed) {
      error(
        h.line,
        `Line ${h.line}: "${h.value}" is not a key. Use a letter from A to G, with # or b if needed, like G, F# or Bb`,
      );
    }
    return parsed;
  };
  const from = readKey('from');
  const to = readKey('to');

  let transpose = 0;
  let fromKey = null;
  let toKey = null;
  if (from || to) {
    // With only one of them, notes are sung as written in that key.
    fromKey = (from || to).name;
    toKey = (to || from).name;
    transpose = keyShift(fromKey, toKey);
    if (header.transpose && header.transpose.value !== '') {
      const { line } = header.transpose;
      warn(line, `Line ${line}: transpose is ignored because from: and to: set the key`);
    }
  } else if (header.transpose && header.transpose.value !== '') {
    const { value, line } = header.transpose;
    if (!/^[+-]?\d+$/.test(value) || Math.abs(Number(value)) > 24) {
      error(line, `Line ${line}: transpose should be a whole number of semitones, like 2 or -3`);
    } else {
      transpose = Number(value);
    }
  }

  // Body: blocks of non-blank rows; comments don't break a block.
  const blocks = [];
  let block = null;
  for (; i < rows.length; i++) {
    const row = rows[i];
    if (row.comment) continue;
    if (row.blank) {
      block = null;
      continue;
    }
    if (!block) {
      block = [];
      blocks.push(block);
    }
    block.push(row);
  }

  const lines = [];
  for (const blockRows of blocks) {
    // Each song line is a notes row then a words row. Several pairs without a
    // blank line between them are accepted too.
    let r = 0;
    while (r < blockRows.length) {
      const notesRow = blockRows[r];
      const h = headerMatch(notesRow.text);
      if (h && h.known) {
        error(notesRow.line, `Line ${notesRow.line}: settings like "${h.key}:" go at the top, before the first notes`);
        r += 1;
        continue;
      }
      const wordsRow = blockRows[r + 1] || null;
      r += 2;
      const parsed = parseLine(notesRow, wordsRow, transpose, error, warn);
      if (parsed) lines.push(parsed);
    }
  }

  if (lines.length === 0 && errors.length === 0) {
    error(
      rows.length ? rows[rows.length - 1].line : 1,
      'Add a song line: a row of notes (like G4 A4 B4:2), then a row of words under it',
    );
  }

  const song = errors.length ? null : { title, fromKey, toKey, transpose, tempo, lines };
  return { song, errors, warnings };
}

function parseLine(notesRow, wordsRow, transpose, error, warn) {
  const at = notesRow.line;
  const tokens = notesRow.text.split(/\s+/).filter((t) => t && !/^\|+$/.test(t)); // `|` bar lines are ignored
  const results = tokens.map((token) => ({ token, ...parseNoteToken(token) }));
  const bad = results.filter((t) => t.error);

  if (bad.length && bad.length === results.length) {
    error(
      at,
      `Line ${at} should be a row of notes, like "G4 A4 B4:2", with the words on the line under it`,
    );
    return null;
  }
  let ok = true;
  for (const t of bad) {
    error(at, `Line ${at}: ${t.error}`);
    ok = false;
  }
  if (!wordsRow) {
    error(at, `Line ${at} has notes but no words under it. Put the words on the next line`);
    return null;
  }
  if (!ok) return null;

  const notes = [];
  const rests = [];
  for (const t of results) {
    if (t.rest) rests.push({ index: notes.length, beats: t.beats });
    else notes.push({ midi: t.midi + transpose, beats: t.beats, syllable: '' });
  }
  if (notes.length === 0) {
    error(at, `Line ${at} has only rests. Add at least one note to sing`);
    return null;
  }

  const syllables = splitSyllables(wordsRow.text);
  if (syllables.length !== notes.length) {
    error(
      at,
      `Line ${at} has ${plural(notes.length, 'note')} but ${plural(syllables.length, 'syllable')} on line ${wordsRow.line}. ` +
        'Split words with hyphens (sun-shine), or use _ to hold a note longer',
    );
    return null;
  }
  notes.forEach((n, k) => {
    n.syllable = syllables[k];
  });

  if (notes.length > LONG_LINE) {
    warn(at, `Line ${at} has ${notes.length} notes. That is a long line: think about splitting it`);
  }
  const midis = notes.map((n) => n.midi);
  const low = Math.min(...midis);
  const high = Math.max(...midis);
  if (low < KID_LOW) {
    warn(at, `Line ${at} goes down to ${noteName(low)}, which is very low for kids. Try a higher "to:" key`);
  }
  if (high > KID_HIGH) {
    warn(at, `Line ${at} goes up to ${noteName(high)}, which is very high for kids. Try a lower "to:" key`);
  }
  return { notes, rests };
}

// ---------------------------------------------------------------------------
// Writing text back

function spellNote(midi, flats) {
  if (!flats) return noteName(midi);
  const m = Math.round(midi);
  return `${FLAT_NAMES[mod(m, 12)]}${Math.floor(m / 12) - 1}`;
}

const withBeats = (name, beats) => (beats === 1 || beats == null ? name : `${name}:${beats}`);

/** The words of a parsed line as typed: syllables re-joined, "~" written as "_". */
export function lineWords(line) {
  let out = '';
  let prev = null;
  for (const note of line?.notes || []) {
    const syl = note.syllable === CONTINUE ? '_' : String(note.syllable ?? '');
    // "Twin-" + "kle" -> "Twin-kle"; anything else is a new word.
    const glue = prev === null || (prev.endsWith('-') && syl !== '_');
    out += glue ? syl : ` ${syl}`;
    prev = syl;
  }
  return out;
}

/**
 * Canonical text for a parsed song. Notes are written in the key they are
 * sung in (already transposed), so from: and to: are both set to the sung
 * key (or left out, with no transpose line, when the song has no key):
 * parsing the result never shifts the notes a second time.
 */
export function songToText(song) {
  const out = [];
  const title = String(song?.title ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (title) out.push(`title: ${title}`);
  const key = parseKey(song?.toKey ?? '') || parseKey(song?.fromKey ?? '');
  if (key) out.push(`from: ${key.name}`, `to: ${key.name}`);
  out.push(`tempo: ${song?.tempo ?? DEFAULT_TEMPO}`);
  const flats = key ? key.name.endsWith('b') || key.name === 'F' : false;

  for (const line of song?.lines || []) {
    const notes = line.notes || [];
    const rests = line.rests || [];
    const tokens = [];
    const restsAt = (index) => {
      for (const rest of rests) if (rest.index === index) tokens.push(withBeats('r', rest.beats));
    };
    notes.forEach((note, k) => {
      restsAt(k);
      tokens.push(withBeats(spellNote(note.midi, flats), note.beats));
    });
    restsAt(notes.length);
    out.push('', tokens.join(' '), lineWords(line));
  }
  return `${out.join('\n')}\n`;
}

/**
 * Playback numbers for one parsed line at `tempo`, ready for playPhrase:
 * { midis, durations, restsBefore, totalSeconds } where a note or rest of
 * `beats` lasts beats * 60 / tempo seconds. restsBefore is a sparse object
 * keyed by sung-note index; rests at the very end are left out of playback
 * but counted in totalSeconds.
 */
export function linePlayback(line, tempo = DEFAULT_TEMPO) {
  const beat = 60 / (tempo || DEFAULT_TEMPO);
  const notes = line?.notes || [];
  const midis = notes.map((n) => n.midi);
  const durations = notes.map((n) => (n.beats ?? 1) * beat);
  const restsBefore = {};
  let total = durations.reduce((a, b) => a + b, 0);
  for (const rest of line?.rests || []) {
    const s = (rest.beats ?? 1) * beat;
    total += s;
    if (rest.index < notes.length) restsBefore[rest.index] = (restsBefore[rest.index] || 0) + s;
  }
  return { midis, durations, restsBefore, totalSeconds: total };
}

// ---------------------------------------------------------------------------
// Storage (device only). Every access is guarded; these never throw.

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function writeAll(store, songs) {
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(songs));
    return true;
  } catch {
    return false;
  }
}

function newId() {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Saved songs, in the order they were first saved. [] when none or unreadable. */
export function loadSongs(storage) {
  const store = resolveStorage(storage);
  try {
    const raw = store?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list
      .filter((s) => s && typeof s.id === 'string' && typeof s.text === 'string')
      .map((s) => ({ id: s.id, text: s.text, updatedAt: Number(s.updatedAt) || 0 }));
  } catch {
    return [];
  }
}

/**
 * Save a song's text exactly as typed. Updates the song with `id` when it
 * exists, else adds a new one (with a new id when `id` is missing).
 * Returns the id, even if the storage refused the write.
 */
export function saveSong({ id, text } = {}, storage) {
  const store = resolveStorage(storage);
  const songs = loadSongs(store);
  const songId = typeof id === 'string' && id ? id : newId();
  const entry = { id: songId, text: typeof text === 'string' ? text : String(text ?? ''), updatedAt: Date.now() };
  const at = songs.findIndex((s) => s.id === songId);
  if (at === -1) songs.push(entry);
  else songs[at] = entry;
  if (store) writeAll(store, songs);
  return songId;
}

/** Remove the song with `id`. Returns true if one was removed and written. */
export function deleteSong(id, storage) {
  const store = resolveStorage(storage);
  const songs = loadSongs(store);
  const rest = songs.filter((s) => s.id !== id);
  if (rest.length === songs.length || !store) return false;
  return writeAll(store, rest);
}
