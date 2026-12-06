import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame,
  starsFor,
  tuneStarsFor,
  TOLERANCE,
  MAX_STEP_MS,
  NOTE_HOLD_MS,
} from '../src/game.js';

const NOTES = [60, 62, 64, 65, 67, 69, 67, 65, 64, 62];
const STEP = 20;

// Feed frames every STEP ms from `from` (exclusive) to `to` (inclusive). Returns the end time.
function feed(game, cents, from, to) {
  for (let t = from + STEP; t <= to; t += STEP) game.update({ freq: cents === null ? null : 440 }, cents, t);
  return to;
}

function startListening(game, at = 0) {
  game.listen(at);
  return at;
}

test('holding in tune for holdMs reaches success', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200, toleranceCents: 35 });
  assert.equal(game.current.phase, 'ready');
  let t = startListening(game);
  assert.equal(game.current.phase, 'listening');
  t = feed(game, 10, t, 600);
  assert.equal(game.current.phase, 'listening');
  assert.ok(Math.abs(game.current.progress - 0.5) < 1e-9);
  t = feed(game, -20, t, 1200);
  assert.equal(game.current.phase, 'success');
  assert.equal(game.current.progress, 1);
  assert.equal(game.current.stars, 3);
  assert.deepEqual(game.results, [{ midi: 60, stars: 3 }]);
});

test('frames are ignored until listening starts', () => {
  const game = createGame({ notes: NOTES });
  feed(game, 0, 0, 2000);
  assert.equal(game.current.phase, 'ready');
  assert.equal(game.current.progress, 0);
});

test('short gaps do not reset or drain progress', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200 });
  let t = startListening(game);
  t = feed(game, 0, t, 600);
  const before = game.current.progress;
  t = feed(game, null, t, 800); // 200 ms of silence, under the 250 ms grace
  assert.equal(game.current.progress, before);
  t = feed(game, 0, t, 1400);
  assert.equal(game.current.phase, 'success');
});

test('long gaps drain at half speed after the grace period', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200 });
  let t = startListening(game);
  t = feed(game, 0, t, 800); // held 800
  t = feed(game, null, t, 1460); // 660 ms gap: 250 grace, then 410 draining at half speed = -205
  assert.ok(Math.abs(game.current.progress - 595 / 1200) < 1e-9);
  assert.equal(game.current.phase, 'listening');
});

test('out of tune drains at half speed instead of resetting', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200, toleranceCents: 35 });
  let t = startListening(game);
  t = feed(game, 5, t, 800); // held 800
  t = feed(game, 80, t, 1200); // 400 ms sharp -> -200
  assert.ok(Math.abs(game.current.progress - 600 / 1200) < 1e-9);
  t = feed(game, -80, t, 3000); // long flat stretch drains to zero, never negative
  assert.equal(game.current.progress, 0);
  assert.equal(game.current.phase, 'listening');
});

test('tolerance decides what counts as in tune and can change mid-game', () => {
  const game = createGame({ notes: NOTES, holdMs: 1000, toleranceCents: TOLERANCE.tricky });
  let t = startListening(game);
  t = feed(game, 30, t, 500);
  assert.equal(game.current.progress, 0);
  game.setTolerance(TOLERANCE.easy);
  assert.equal(game.toleranceCents, 50);
  t = feed(game, 30, t, 1500);
  assert.equal(game.current.phase, 'success');
});

test('star thresholds: 3 within 8 s, 2 within 20 s, 1 after', () => {
  assert.equal(starsFor(0), 3);
  assert.equal(starsFor(8000), 3);
  assert.equal(starsFor(8001), 2);
  assert.equal(starsFor(20000), 2);
  assert.equal(starsFor(20001), 1);

  const slow = (wanderMs) => {
    const game = createGame({ notes: NOTES, holdMs: 1200 });
    let t = startListening(game);
    t = feed(game, 300, t, wanderMs);
    feed(game, 0, t, t + 1200);
    return game.current.stars;
  };
  assert.equal(slow(5000), 3); // 6.2 s total
  assert.equal(slow(10000), 2); // 11.2 s
  assert.equal(slow(25000), 1); // 26.2 s
});

test('time steps are capped so a stalled page cannot skip the hold', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200 });
  game.listen(0);
  game.update({}, 0, 10);
  game.update({}, 0, 5000); // 4.99 s jump counts as MAX_STEP_MS
  assert.ok(Math.abs(game.current.progress - (10 + MAX_STEP_MS) / 1200) < 1e-9);
  assert.equal(game.current.phase, 'listening');
});

test('skip gives 0 stars and moves on with next()', () => {
  const game = createGame({ notes: NOTES });
  game.listen(0);
  game.skip();
  assert.equal(game.current.phase, 'skipped');
  assert.equal(game.current.stars, 0);
  assert.deepEqual(game.results, [{ midi: 60, stars: 0 }]);
  game.skip(); // second skip is a no-op
  assert.equal(game.results.length, 1);
  game.next();
  assert.equal(game.current.index, 1);
  assert.equal(game.current.midi, 62);
  assert.equal(game.current.phase, 'ready');
  assert.equal(game.current.progress, 0);
});

test('next() does nothing until the note is done', () => {
  const game = createGame({ notes: NOTES });
  game.listen(0);
  game.next();
  assert.equal(game.current.index, 0);
  assert.equal(game.current.phase, 'listening');
});

test('10 notes -> finished, with results and totalStars', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200 });
  for (let i = 0; i < NOTES.length; i += 1) {
    assert.equal(game.current.index, i);
    if (i % 3 === 2) {
      game.skip();
    } else {
      let t = startListening(game, 0);
      feed(game, 0, t, 1200);
      assert.equal(game.current.phase, 'success');
    }
    game.next();
  }
  assert.equal(game.current.phase, 'finished');
  assert.equal(game.phase, 'finished');
  assert.equal(game.current.midi, null);
  const results = game.results;
  assert.equal(results.length, 10);
  assert.deepEqual(results.map((r) => r.midi), NOTES);
  assert.equal(results.filter((r) => r.stars === 0).length, 3);
  assert.equal(game.totalStars, 7 * 3);
  assert.equal(game.maxStars, 30);
  // Updates after the end are ignored.
  game.update({}, 0, 99999);
  assert.equal(game.current.phase, 'finished');
});

test('createGame rejects an empty note list', () => {
  assert.throws(() => createGame({ notes: [] }), TypeError);
});

test('createGame rejects an empty tune list or an empty tune', () => {
  assert.throws(() => createGame({ tunes: [] }), TypeError);
  assert.throws(() => createGame({ tunes: [{ notes: [] }] }), TypeError);
});

// ---------- single mode keeps its shape ----------

test('single mode: current has one-note notes and update never returns "note"', () => {
  const game = createGame({ notes: NOTES, holdMs: 1200 });
  assert.equal(game.mode, 'notes');
  assert.equal(game.holdMs, 1200);
  assert.deepEqual(game.notes, NOTES);
  const cur = game.current;
  assert.deepEqual(cur.notes, [60]);
  assert.equal(cur.noteIndex, 0);
  assert.equal(cur.midi, 60);
  game.listen(0);
  for (let t = STEP; t <= 1200; t += STEP) {
    const out = game.update({}, 0, t);
    assert.equal(typeof out, 'object');
  }
  assert.equal(game.current.phase, 'success');
  assert.deepEqual(game.results, [{ midi: 60, stars: 3 }]);
  game.next();
  assert.deepEqual(game.current.notes, [62]);
  assert.equal(game.current.midi, 62);
});

// ---------- tune mode ----------

const TUNES = [
  { keyName: 'C', tonic: 60, notes: [60, 62, 60], degrees: [0, 1, 0] },
  { keyName: 'C', tonic: 60, notes: [64, 62, 60], degrees: [2, 1, 0] },
  { keyName: 'C', tonic: 60, notes: [60, 64, 67, 64], degrees: [0, 2, 4, 2] },
  { keyName: 'C', tonic: 60, notes: [67, 64, 60], degrees: [4, 2, 0] },
  { keyName: 'C', tonic: 60, notes: [64, 67, 69, 67, 64], degrees: [2, 4, 5, 4, 2] },
  { keyName: 'C', tonic: 60, notes: [67, 69, 67, 64], degrees: [4, 5, 4, 2] },
];

// Feed in-tune frames until update() returns 'note' or the tune succeeds. Returns { t, out }.
function singNote(game, from) {
  let t = from;
  for (let i = 0; i < 1000; i += 1) {
    t += STEP;
    const out = game.update({}, 0, t);
    if (out === 'note' || out.phase !== 'listening') return { t, out };
  }
  throw new Error('note never passed');
}

test('tune mode: noteHoldMs defaults to 700 and current describes the tune', () => {
  const game = createGame({ tunes: TUNES });
  assert.equal(NOTE_HOLD_MS, 700);
  assert.equal(game.mode, 'tunes');
  assert.equal(game.holdMs, 700);
  assert.equal(game.length, 6);
  assert.equal(game.maxStars, 18);
  const cur = game.current;
  assert.deepEqual(cur.notes, [60, 62, 60]);
  assert.equal(cur.noteIndex, 0);
  assert.equal(cur.midi, 60);
  assert.equal(cur.phase, 'ready');
});

test('tune mode: passing a note returns "note", advances noteIndex and keeps listening', () => {
  const game = createGame({ tunes: TUNES, holdMs: 5000 }); // holdMs is single mode only
  game.listen(0);
  let t = feed(game, 0, 0, 680);
  assert.equal(game.current.noteIndex, 0);
  assert.ok(Math.abs(game.current.progress - 680 / 700) < 1e-9);
  const out = game.update({}, 0, 700);
  t = 700;
  assert.equal(out, 'note');
  const cur = game.current;
  assert.equal(cur.phase, 'listening');
  assert.equal(cur.noteIndex, 1);
  assert.equal(cur.midi, 62);
  assert.equal(cur.progress, 0); // the hold starts again for the new note
  assert.deepEqual(game.results, []);
  // The next frame is an ordinary snapshot again.
  const after = game.update({}, 0, t + STEP);
  assert.equal(typeof after, 'object');
  assert.equal(after.noteIndex, 1);
});

test('tune mode: out-of-tune frames on one note do not touch the others', () => {
  const game = createGame({ tunes: TUNES });
  game.listen(0);
  let { t, out } = singNote(game, 0);
  assert.equal(out, 'note');
  t = feed(game, 90, t, t + 1000); // way off for the second note
  assert.equal(game.current.noteIndex, 1);
  assert.equal(game.current.progress, 0);
  assert.equal(game.current.phase, 'listening');
});

test('tune mode: success comes after the last note, not before', () => {
  const game = createGame({ tunes: TUNES });
  game.listen(0);
  let t = 0;
  const outs = [];
  for (let i = 0; i < 3; i += 1) {
    const step = singNote(game, t);
    t = step.t;
    outs.push(step.out === 'note' ? 'note' : step.out.phase);
  }
  assert.deepEqual(outs, ['note', 'note', 'success']);
  const cur = game.current;
  assert.equal(cur.phase, 'success');
  assert.equal(cur.noteIndex, 2);
  assert.equal(cur.progress, 1);
  assert.equal(cur.stars, 3);
  assert.deepEqual(game.results, [{ notes: [60, 62, 60], stars: 3 }]);
  // Frames after success are ignored.
  assert.equal(game.update({}, 0, t + STEP).phase, 'success');
  game.next();
  assert.equal(game.current.index, 1);
  assert.equal(game.current.noteIndex, 0);
  assert.equal(game.current.midi, 64);
  assert.equal(game.current.phase, 'ready');
});

test('tune stars: 3 within 5 s per note on average, 2 within 12 s, else 1', () => {
  assert.equal(tuneStarsFor(15000, 3), 3);
  assert.equal(tuneStarsFor(15001, 3), 2);
  assert.equal(tuneStarsFor(36000, 3), 2);
  assert.equal(tuneStarsFor(36001, 3), 1);
  assert.equal(tuneStarsFor(20000, 4), 3);
  // Single-note thresholds are unchanged.
  assert.equal(starsFor(8000), 3);
  assert.equal(starsFor(20000), 2);

  const slow = (wanderMs) => {
    const game = createGame({ tunes: TUNES });
    game.listen(0);
    let t = feed(game, 300, 0, wanderMs); // way off for a while on note 1
    for (let i = 0; i < 3; i += 1) t = singNote(game, t).t;
    assert.equal(game.current.phase, 'success');
    return game.current.stars;
  };
  assert.equal(slow(10000), 3); // 12.1 s for 3 notes = 4.03 s each
  assert.equal(slow(20000), 2); // 22.1 s = 7.4 s each
  assert.equal(slow(40000), 1); // 42.1 s = 14 s each
});

test('tune mode: skip gives the whole tune 0 stars, even mid-tune', () => {
  const game = createGame({ tunes: TUNES });
  game.listen(0);
  assert.equal(singNote(game, 0).out, 'note');
  game.skip();
  assert.equal(game.current.phase, 'skipped');
  assert.equal(game.current.stars, 0);
  assert.deepEqual(game.results, [{ notes: [60, 62, 60], stars: 0 }]);
  game.skip();
  assert.equal(game.results.length, 1);
  game.next();
  assert.equal(game.current.index, 1);
  assert.equal(game.current.noteIndex, 0);
  assert.equal(game.current.progress, 0);
  assert.deepEqual(game.current.notes, [64, 62, 60]);
});

test('6 tunes -> finished, with results and stars out of 18', () => {
  const game = createGame({ tunes: TUNES });
  for (let i = 0; i < TUNES.length; i += 1) {
    assert.equal(game.current.index, i);
    if (i === 3) {
      game.skip();
    } else {
      game.listen(0);
      let t = 0;
      for (let n = 0; n < TUNES[i].notes.length; n += 1) t = singNote(game, t).t;
      assert.equal(game.current.phase, 'success');
    }
    game.next();
  }
  assert.equal(game.phase, 'finished');
  const cur = game.current;
  assert.equal(cur.midi, null);
  assert.deepEqual(cur.notes, []);
  const results = game.results;
  assert.equal(results.length, 6);
  assert.deepEqual(results.map((r) => r.notes), TUNES.map((tune) => tune.notes));
  assert.deepEqual(results.map((r) => r.stars), [3, 3, 3, 0, 3, 3]);
  assert.equal(game.totalStars, 15);
  assert.equal(game.maxStars, 18);
  assert.equal(game.update({}, 0, 99999).phase, 'finished');
});

test('tune mode: results are copies', () => {
  const game = createGame({ tunes: TUNES });
  game.skip();
  game.results[0].notes.push(99);
  assert.deepEqual(game.results[0].notes, [60, 62, 60]);
});

test('tune mode: current.tune passes the caller\'s tune object through (null in single mode)', () => {
  const lines = [
    { notes: [67, 67, 74], syllables: ['Hel-', 'lo', 'friend'] },
    { notes: [72, 71], syllables: ['bye', 'now'] },
  ];
  const game = createGame({ tunes: lines, noteHoldMs: 600 });
  assert.equal(game.holdMs, 600);
  assert.equal(game.current.tune, lines[0]);
  assert.deepEqual(game.current.tune.syllables, ['Hel-', 'lo', 'friend']);
  game.listen(0);
  const { out } = singNote(game, 0);
  assert.equal(out, 'note');
  assert.equal(game.current.tune, lines[0]); // same line while its notes are sung
  game.skip();
  game.next();
  assert.equal(game.current.tune, lines[1]);
  game.skip();
  game.next();
  assert.equal(game.phase, 'finished');
  assert.equal(game.current.tune, null);
  assert.equal(createGame({ notes: NOTES }).current.tune, null);
});
