import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXAMPLE_SONG_TEXT,
  STORAGE_KEY,
  parseSong,
  songToText,
  keyShift,
  parseKey,
  lineWords,
  linePlayback,
  loadSongs,
  saveSong,
  deleteSong,
} from '../src/songs.js';

// Made-up fixture words and notes only (no real song text besides the example).
const midis = (line) => line.notes.map((n) => n.midi);
const syllables = (line) => line.notes.map((n) => n.syllable);
const beats = (line) => line.notes.map((n) => n.beats);

function parseOk(text) {
  const result = parseSong(text);
  assert.deepEqual(result.errors, [], 'no errors');
  assert.ok(result.song, 'song parsed');
  return result;
}

function errorsOf(text) {
  const { song, errors } = parseSong(text);
  assert.equal(song, null, 'song is null when there are errors');
  assert.ok(errors.length > 0, 'has errors');
  return errors;
}

// ---------------------------------------------------------------------------
// The example

test('example song parses: 6 lines of 7 notes in G major', () => {
  const { song, warnings } = parseOk(EXAMPLE_SONG_TEXT);
  assert.deepEqual(warnings, []);
  assert.equal(song.title, 'Twinkle Twinkle Little Star');
  assert.equal(song.fromKey, 'G');
  assert.equal(song.toKey, 'G');
  assert.equal(song.transpose, 0);
  assert.equal(song.tempo, 100);
  assert.equal(song.lines.length, 6);
  song.lines.forEach((line, i) => {
    assert.equal(line.notes.length, 7, `line ${i + 1}`);
    assert.deepEqual(line.rests, []);
    assert.equal(line.notes[6].beats, 2, `line ${i + 1} ends on a long note`);
    assert.deepEqual(beats(line).slice(0, 6), [1, 1, 1, 1, 1, 1]);
  });
  const first = song.lines[0];
  assert.equal(first.notes[0].midi, 67, 'G4 = 67');
  assert.deepEqual(syllables(first).slice(0, 2), ['Twin-', 'kle']);
  assert.equal(lineWords(first), 'Twin-kle twin-kle lit-tle star');
  assert.equal(song.lines[5].notes[6].midi, 67, 'ends on G4');
});

test('example song text is the canonical form', () => {
  const { song } = parseOk(EXAMPLE_SONG_TEXT);
  assert.equal(songToText(song), EXAMPLE_SONG_TEXT);
});

// ---------------------------------------------------------------------------
// Headers and transposition

test('from/to transposes by the shortest move (Gb -> G is +1)', () => {
  const { song } = parseOk('from: Gb\nto: G\n\nGb4 Ab4 Bb4\nLa la la\n');
  assert.equal(song.transpose, 1);
  assert.equal(song.fromKey, 'Gb');
  assert.equal(song.toKey, 'G');
  assert.deepEqual(midis(song.lines[0]), [67, 69, 71]);
});

test('from/to going down, unicode accidentals and case-insensitive keys', () => {
  const { song } = parseOk('From: c\nTO: g\n\nC5 D5 E5\nHel-lo friend\n');
  assert.equal(song.transpose, -5);
  assert.deepEqual(midis(song.lines[0]), [67, 69, 71]);
  const flat = parseOk('from: E♭\nto: f♯\n\nE♭4 F4 G4\nOne two three\n').song;
  assert.equal(flat.fromKey, 'Eb');
  assert.equal(flat.toKey, 'F#');
  assert.equal(flat.transpose, 3);
  assert.deepEqual(midis(flat.lines[0]), [66, 68, 70]);
});

test('only one of from/to: sung as written in that key', () => {
  const { song } = parseOk('to: D\n\nD4 E4\nHel-lo\n');
  assert.equal(song.fromKey, 'D');
  assert.equal(song.toKey, 'D');
  assert.equal(song.transpose, 0);
  assert.deepEqual(midis(song.lines[0]), [62, 64]);
});

test('transpose header is used when from/to are absent', () => {
  const { song } = parseOk('transpose: -2\n\nC5 D5\nLa la\n');
  assert.equal(song.transpose, -2);
  assert.equal(song.fromKey, null);
  assert.equal(song.toKey, null);
  assert.deepEqual(midis(song.lines[0]), [70, 72]);
  assert.equal(parseOk('transpose: +3\n\nC4\nLa\n').song.lines[0].notes[0].midi, 63);
});

test('transpose header is ignored (with a warning) when from/to are set', () => {
  const { song, warnings } = parseOk('from: C\nto: D\ntranspose: 5\n\nC4\nLa\n');
  assert.equal(song.transpose, 2);
  assert.equal(song.lines[0].notes[0].midi, 62);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].line, 3);
});

test('defaults: no headers at all', () => {
  const { song } = parseOk('C4 D4\nLa la');
  assert.equal(song.title, 'Untitled song');
  assert.equal(song.tempo, 100);
  assert.equal(song.transpose, 0);
  assert.equal(song.fromKey, null);
  assert.equal(song.toKey, null);
});

test('tempo is clamped to 40..200 with a warning', () => {
  const slow = parseOk('tempo: 20\n\nC4\nLa\n');
  assert.equal(slow.song.tempo, 40);
  assert.equal(slow.warnings[0].line, 1);
  assert.equal(parseOk('tempo: 300\n\nC4\nLa\n').song.tempo, 200);
  assert.equal(parseOk('tempo: 72.5\n\nC4\nLa\n').song.tempo, 72.5);
  assert.equal(parseOk('tempo:\n\nC4\nLa\n').song.tempo, 100, 'empty value = default');
});

test('unknown setting is a warning, title keeps colons', () => {
  const { song, warnings } = parseOk('title: Song: the sequel\nartist: Me\n\nC4\nLa\n');
  assert.equal(song.title, 'Song: the sequel');
  assert.deepEqual(warnings.map((w) => w.line), [2]);
  assert.match(warnings[0].message, /artist/);
});

// ---------------------------------------------------------------------------
// Notes and words

test('notes: lowercase letters, accidentals, beats, decimals and fractions', () => {
  const { song } = parseOk('c4 f#4 bb3 B4 e♭5 G♯3:0.5 a4:1/2 D4:8 E4:0.25\nOne two three four five six sev-en eight\n');
  assert.deepEqual(midis(song.lines[0]), [60, 66, 58, 71, 75, 56, 69, 62, 64]);
  assert.deepEqual(beats(song.lines[0]), [1, 1, 1, 1, 1, 0.5, 0.5, 8, 0.25]);
});

test('rests: positions, beats, and no syllables', () => {
  const { song } = parseOk('r C4 D4 r:2 E4 r R:0.5\nLa la la\n');
  const [line] = song.lines;
  assert.deepEqual(midis(line), [60, 62, 64]);
  assert.deepEqual(line.rests, [
    { index: 0, beats: 1 },
    { index: 2, beats: 2 },
    { index: 3, beats: 1 },
    { index: 3, beats: 0.5 },
  ]);
});

test('_ continues the previous syllable and shows as ~', () => {
  const { song } = parseOk('C4 D4 E4 F4\nHel-lo _ friend\n');
  assert.deepEqual(syllables(song.lines[0]), ['Hel-', 'lo', '~', 'friend']);
  assert.equal(lineWords(song.lines[0]), 'Hel-lo _ friend');
});

test('hyphen edge cases stay on the earlier syllable', () => {
  const { song } = parseOk('C4 D4 E4 F4 G4\nSun-- shine- _ -day ok\n');
  assert.deepEqual(syllables(song.lines[0]), ['Sun-', 'shine-', '~', 'day', 'ok']);
});

test('comments, blank lines, tabs, extra spaces and bar lines are fine', () => {
  const text = [
    '// my made-up song',
    'title:   Silly Song  ',
    '',
    '',
    '// first line',
    '\tC4   D4 |  E4\t',
    '// comment between rows',
    '  La   la-la  ',
    '',
    '',
    '',
    'G4 | G4',
    'Bye bye',
    '// the end',
  ].join('\n');
  const { song } = parseOk(text);
  assert.equal(song.title, 'Silly Song');
  assert.equal(song.lines.length, 2);
  assert.deepEqual(syllables(song.lines[0]), ['La', 'la-', 'la']);
  assert.deepEqual(midis(song.lines[1]), [67, 67]);
});

test('Windows line endings and comments keep line numbers right', () => {
  const text = '// hi\r\ntitle: X\r\n\r\nC4 D4\r\nLa\r\n\r\n// note\r\nE4 H4\r\nLa la\r\n';
  const { errors } = parseSong(text);
  assert.deepEqual(
    errors.map((e) => e.line),
    [4, 8],
  );
  assert.match(errors[0].message, /^Line 4 has 2 notes but 1 syllable on line 5/);
  assert.match(errors[1].message, /^Line 8: "H4" is not a note/);
});

test('several song lines without blank lines between them are paired up', () => {
  const { song } = parseOk('C4 D4\nLa la\nE4 F4\nLo lo\n');
  assert.equal(song.lines.length, 2);
  assert.deepEqual(syllables(song.lines[1]), ['Lo', 'lo']);
});

// ---------------------------------------------------------------------------
// Errors

test('error: unknown note, missing octave, bad beats', () => {
  const errors = errorsOf('C4 H4 G G4:x Bb A4:9 F#4:0 C9\nOne two three four five six sev-en eight\n');
  assert.ok(errors.every((e) => e.line === 1));
  const text = errors.map((e) => e.message).join('\n');
  assert.match(text, /"H4" is not a note/);
  assert.match(text, /"G" needs an octave number, like G4/);
  assert.match(text, /"Bb" needs an octave number, like Bb4/);
  assert.match(text, /"G4:x" has odd beats/);
  assert.match(text, /"A4:9" has odd beats/);
  assert.match(text, /"F#4:0" has odd beats/);
  assert.match(text, /"C9" has an odd octave/);
  assert.equal(errors.length, 7);
});

test('error: syllable/note mismatch gives both counts', () => {
  const errors = errorsOf('title: X\n\nC4 D4 E4 r F4\nLa la la\n');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 3);
  assert.match(errors[0].message, /^Line 3 has 4 notes but 3 syllables/);
  assert.match(errorsOf('C4\nLa la\n')[0].message, /1 note but 2 syllables/);
});

test('error: a block with only one row is an error for that block only', () => {
  const { song, errors } = parseSong('C4 D4\nLa la\n\nE4 F4\n\nG4 A4\nLo lo\n\nJust words here\n');
  assert.equal(song, null);
  assert.deepEqual(
    errors.map((e) => e.line),
    [4, 9],
  );
  assert.match(errors[0].message, /^Line 4 has notes but no words under it/);
  assert.match(errors[1].message, /^Line 9 should be a row of notes/);
});

test('error: a row of words where notes should be', () => {
  const errors = errorsOf('La la la\nC4 D4 E4\n');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 1);
  assert.match(errors[0].message, /should be a row of notes/);
});

test('error: unknown key in from/to', () => {
  const errors = errorsOf('from: H\nto: X#\n\nC4\nLa\n');
  assert.deepEqual(
    errors.map((e) => e.line),
    [1, 2],
  );
  assert.match(errors[0].message, /"H" is not a key/);
  assert.match(errors[1].message, /"X#" is not a key/);
});

test('error: bad tempo and transpose values', () => {
  assert.match(errorsOf('tempo: fast\n\nC4\nLa\n')[0].message, /tempo should be a number/);
  assert.match(errorsOf('transpose: 1.5\n\nC4\nLa\n')[0].message, /whole number of semitones/);
  assert.match(errorsOf('transpose: 30\n\nC4\nLa\n')[0].message, /whole number of semitones/);
});

test('error: only rests, a setting in the body, empty text', () => {
  assert.match(errorsOf('r r:2\nLa\n')[0].message, /only rests/);
  const misplaced = errorsOf('C4\nLa\n\ntempo: 90\n');
  assert.equal(misplaced[0].line, 4);
  assert.match(misplaced[0].message, /go at the top/);
  for (const empty of ['', '\n\n', '// nothing\n', 'title: Only a title\n', null, undefined]) {
    const errors = errorsOf(empty);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /Add a song line/);
  }
});

// ---------------------------------------------------------------------------
// Warnings

test('warning: long line over 12 notes', () => {
  const notes = Array.from({ length: 13 }, () => 'C4').join(' ');
  const words = Array.from({ length: 13 }, () => 'la').join(' ');
  const { warnings } = parseOk(`title: Long\n\n${notes}\n${words}\n`);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].line, 3);
  assert.match(warnings[0].message, /long line: think about splitting it/);
  const twelve = parseOk(`${notes.slice(3)}\n${words.slice(3)}\n`);
  assert.deepEqual(twelve.warnings, []);
});

test('warning: notes outside G3..E5 after transpose', () => {
  assert.deepEqual(parseOk('G3 E5\nLa la\n').warnings, [], 'edges are fine');
  const low = parseOk('F#3 C4\nLa la\n').warnings;
  assert.equal(low.length, 1);
  assert.match(low[0].message, /down to F#3/);
  const high = parseOk('C4 F5\nLa la\n').warnings;
  assert.match(high[0].message, /up to F5/);
  // In range as written, too high after moving up.
  const moved = parseOk('from: C\nto: D\n\nC4 E5\nLa la\n').warnings;
  assert.equal(moved.length, 1);
  assert.match(moved[0].message, /up to F#5/);
});

// ---------------------------------------------------------------------------
// songToText

test('songToText round-trips notes, beats, rests and syllables', () => {
  const good = [
    'title: Round Trip',
    'tempo: 90',
    '',
    'r:0.5 C4 D#4:1.5 E4 r F4:1/3 r',
    'Hel-lo _ friend',
    '',
    'G4 A4 B4:2',
    'La-la-la',
  ].join('\n');
  const { song } = parseOk(good);
  const out = songToText(song);
  assert.equal(
    out,
    [
      'title: Round Trip',
      'tempo: 90',
      '',
      `r:0.5 C4 D#4:1.5 E4 r F4:${1 / 3} r`,
      'Hel-lo _ friend',
      '',
      'G4 A4 B4:2',
      'La-la-la',
      '',
    ].join('\n'),
  );
  const again = parseOk(out).song;
  assert.deepEqual(again, song);
});

test('songToText writes the sung key so a round trip does not shift twice', () => {
  const { song } = parseOk('title: Up\nfrom: C\nto: Eb\n\nC4 E4 G4\nOne two three\n');
  assert.deepEqual(midis(song.lines[0]), [63, 67, 70]);
  const out = songToText(song);
  assert.match(out, /^title: Up\nfrom: Eb\nto: Eb\ntempo: 100\n\nEb4 G4 Bb4\nOne two three\n$/);
  const again = parseOk(out).song;
  assert.equal(again.transpose, 0);
  assert.deepEqual(again.lines, song.lines);
  assert.equal(again.toKey, 'Eb');

  const sharp = parseOk('from: C\nto: E\n\nC4 C#4\nLa la\n').song;
  assert.match(songToText(sharp), /\nE4 F4\n/);
  const transposed = parseOk('transpose: 1\n\nC4\nLa\n').song;
  const t = songToText(transposed);
  assert.doesNotMatch(t, /transpose|from|to:/);
  assert.equal(parseOk(t).song.lines[0].notes[0].midi, 61);
});

test('songToText keeps a lone trailing hyphen before a held note', () => {
  const { song } = parseOk('C4 D4 E4\nHel- _ lo\n');
  assert.deepEqual(syllables(song.lines[0]), ['Hel-', '~', 'lo']);
  const again = parseOk(songToText(song)).song;
  assert.deepEqual(again.lines, song.lines);
});

// ---------------------------------------------------------------------------
// Keys

test('keyShift: shortest move, tritone always -6', () => {
  const table = [
    ['Gb', 'G', 1],
    ['C', 'G', -5],
    ['G', 'C', 5],
    ['C', 'F#', -6],
    ['F#', 'C', -6],
    ['C', 'Gb', -6],
    ['C', 'C', 0],
    ['C', 'D', 2],
    ['D', 'C', -2],
    ['B', 'C', 1],
    ['C', 'B', -1],
    ['A', 'F', -4],
    ['F', 'A', 4],
    ['Db', 'C#', 0],
    ['e♭', 'G♯', 5],
    ['Bb major', 'D', 4],
  ];
  for (const [from, to, shift] of table) assert.equal(keyShift(from, to), shift, `${from} -> ${to}`);
  for (let a = 0; a < 12; a++) {
    for (let b = 0; b < 12; b++) {
      const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
      const s = keyShift(names[a], names[b]);
      assert.ok(s >= -6 && s <= 5, `${names[a]} -> ${names[b]} = ${s}`);
      assert.equal(((a + s - b) % 12 + 12) % 12, 0);
    }
  }
  assert.ok(Number.isNaN(keyShift('H', 'C')));
  assert.ok(Number.isNaN(keyShift('C', undefined)));
});

test('parseKey normalises spelling', () => {
  assert.deepEqual(parseKey('f♯'), { name: 'F#', pc: 6 });
  assert.deepEqual(parseKey(' bb '), { name: 'Bb', pc: 10 });
  assert.deepEqual(parseKey('Cb'), { name: 'Cb', pc: 11 });
  assert.equal(parseKey('G#4'), null);
  assert.equal(parseKey(''), null);
  assert.equal(parseKey(7), null);
});

// ---------------------------------------------------------------------------
// Playback helper

test('linePlayback turns beats and rests into seconds at the tempo', () => {
  const { song } = parseOk('tempo: 120\n\nr C4 D4:2 r:0.5 E4 r\nOne two three\n');
  const play = linePlayback(song.lines[0], song.tempo);
  assert.deepEqual(play.midis, [60, 62, 64]);
  assert.deepEqual(play.durations, [0.5, 1, 0.5]);
  assert.deepEqual(play.restsBefore, { 0: 0.5, 2: 0.25 });
  assert.equal(play.totalSeconds, 0.5 + 1 + 0.5 + 0.5 + 0.25 + 0.5);
});

// ---------------------------------------------------------------------------
// Storage

class FakeStorage {
  constructor(initial = {}) {
    this.data = { ...initial };
  }
  getItem(key) {
    return Object.hasOwn(this.data, key) ? this.data[key] : null;
  }
  setItem(key, value) {
    this.data[key] = String(value);
  }
  removeItem(key) {
    delete this.data[key];
  }
}

const throwing = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('quota');
  },
};

test('storage: save, load, update and delete', () => {
  const storage = new FakeStorage();
  assert.deepEqual(loadSongs(storage), []);

  const id = saveSong({ text: 'C4\nLa\n' }, storage);
  assert.equal(typeof id, 'string');
  assert.ok(id.length >= 6);
  const second = saveSong({ text: 'D4\nLo\n' }, storage);
  assert.notEqual(second, id);

  let songs = loadSongs(storage);
  assert.deepEqual(
    songs.map((s) => [s.id, s.text]),
    [
      [id, 'C4\nLa\n'],
      [second, 'D4\nLo\n'],
    ],
  );
  assert.ok(songs.every((s) => typeof s.updatedAt === 'number' && s.updatedAt > 0));
  assert.ok(JSON.parse(storage.getItem(STORAGE_KEY)).length === 2);
  assert.equal(STORAGE_KEY, 'tuneBuddy.songs.v1');

  // Update keeps the id and position, and the text exactly as typed.
  const typed = '  title: x \r\n\r\nC4\r\nLa  ';
  assert.equal(saveSong({ id, text: typed }, storage), id);
  songs = loadSongs(storage);
  assert.equal(songs.length, 2);
  assert.equal(songs[0].id, id);
  assert.equal(songs[0].text, typed);

  // An unknown id is added with that id.
  assert.equal(saveSong({ id: 'mine', text: 'E4\nLi\n' }, storage), 'mine');
  assert.equal(loadSongs(storage).length, 3);

  assert.equal(deleteSong(second, storage), true);
  assert.deepEqual(
    loadSongs(storage).map((s) => s.id),
    [id, 'mine'],
  );
  assert.equal(deleteSong('nope', storage), false);
  assert.equal(loadSongs(storage).length, 2);
});

test('storage: corrupt or odd data loads as []', () => {
  for (const raw of ['{not json', '"text"', '{"a":1}', '42', 'null']) {
    assert.deepEqual(loadSongs(new FakeStorage({ [STORAGE_KEY]: raw })), [], raw);
  }
  const mixed = JSON.stringify([{ id: 'a', text: 'C4\nLa', updatedAt: 5 }, null, { id: 3, text: 'x' }, { id: 'b' }]);
  assert.deepEqual(loadSongs(new FakeStorage({ [STORAGE_KEY]: mixed })), [{ id: 'a', text: 'C4\nLa', updatedAt: 5 }]);
  // Saving over corrupt data starts a fresh list.
  const storage = new FakeStorage({ [STORAGE_KEY]: '{not json' });
  const id = saveSong({ text: 'C4\nLa' }, storage);
  assert.deepEqual(
    loadSongs(storage).map((s) => s.id),
    [id],
  );
});

test('storage: a throwing or missing storage never throws', () => {
  assert.deepEqual(loadSongs(throwing), []);
  const id = saveSong({ text: 'C4\nLa' }, throwing);
  assert.equal(typeof id, 'string');
  assert.equal(deleteSong(id, throwing), false);

  assert.deepEqual(loadSongs(null), []);
  assert.equal(typeof saveSong({ text: 'x' }, null), 'string');
  assert.equal(deleteSong('x', null), false);

  // Default storage in node: globalThis.localStorage may be missing or throw.
  assert.doesNotThrow(() => loadSongs());
  assert.doesNotThrow(() => deleteSong('missing-id'));
});

test('storage: the example song is never stored', () => {
  const storage = new FakeStorage();
  loadSongs(storage);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});
