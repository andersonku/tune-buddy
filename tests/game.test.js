import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, starsFor, TOLERANCE, MAX_STEP_MS } from '../src/game.js';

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
