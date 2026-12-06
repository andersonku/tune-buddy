// Pure game state machine for Tune Buddy. No DOM, no audio: runs in node for tests.
//
// A round is a list of items. In single-note mode each item is one note; in tune mode each item
// is a short tune sung one note at a time.
// Per item: 'ready' -> 'listening' -> 'success' | 'skipped'. After the last item: 'finished'.
// While listening, the app feeds pitch frames with update(frame, cents, nowMs).
// In-tune time adds to the hold; out-of-tune time drains it at half speed; short silent gaps
// (under 250 ms) freeze it, longer gaps drain it at half speed too. Nothing ever hard-resets.
// In tune mode each note needs a shorter hold (noteHoldMs). Passing a note that is not the last
// moves on to the next one: the phase stays 'listening' and update() returns 'note' for that frame.
// current.tune is the tune object the current item came from (tune mode; null otherwise), so extra
// fields the caller put on it (e.g. a song line's syllables) come back with every snapshot.

export const TOLERANCE = Object.freeze({ easy: 50, normal: 35, tricky: 20 });

export const GAP_GRACE_MS = 250;
// Cap per-frame time steps so a stalled page (or a replayed note that pauses the mic) cannot
// jump the hold forwards or eat the star timer in one go.
export const MAX_STEP_MS = 100;
export const THREE_STAR_MS = 8000;
export const TWO_STAR_MS = 20000;
export const NOTE_HOLD_MS = 700;
export const TUNE_THREE_STAR_MS_PER_NOTE = 5000;
export const TUNE_TWO_STAR_MS_PER_NOTE = 12000;

export function starsFor(attemptsMs) {
  if (attemptsMs <= THREE_STAR_MS) return 3;
  if (attemptsMs <= TWO_STAR_MS) return 2;
  return 1;
}

// Stars for a whole tune: judged on the average listening time per note.
export function tuneStarsFor(attemptsMs, noteCount) {
  const perNote = attemptsMs / Math.max(1, noteCount);
  if (perNote <= TUNE_THREE_STAR_MS_PER_NOTE) return 3;
  if (perNote <= TUNE_TWO_STAR_MS_PER_NOTE) return 2;
  return 1;
}

function toItems(notes, tunes) {
  if (tunes != null) {
    if (!Array.isArray(tunes) || tunes.length === 0) {
      throw new TypeError('createGame needs a non-empty tunes array');
    }
    return tunes.map((tune) => {
      if (!tune || !Array.isArray(tune.notes) || tune.notes.length === 0) {
        throw new TypeError('every tune needs a non-empty notes array');
      }
      return tune.notes.slice();
    });
  }
  if (!Array.isArray(notes) || notes.length === 0) {
    throw new TypeError('createGame needs a non-empty notes array');
  }
  return notes.map((midi) => [midi]);
}

export function createGame({
  notes,
  tunes,
  holdMs = 1200,
  noteHoldMs = NOTE_HOLD_MS,
  toleranceCents = TOLERANCE.normal,
} = {}) {
  const tuneMode = tunes != null;
  const items = toItems(notes, tunes); // each item is an array of midi notes
  // Tune mode: the caller's tune objects, passed through untouched as current.tune so the UI can
  // read per-item metadata (key name, a song line's syllables) from the same snapshot.
  const sources = tuneMode ? tunes.slice() : null;
  const needMs = tuneMode ? noteHoldMs : holdMs; // hold needed per note
  const results = [];
  let tolerance = toleranceCents;
  let index = 0;
  let noteIndex = 0;
  let phase = 'ready';
  let held = 0; // ms of in-tune hold banked for this note
  let attemptsMs = 0; // ms spent listening on this item (the whole tune in tune mode)
  let gapMs = 0; // ms since the last pitched frame
  let lastTime = null;
  let stars = 0;

  function resetItem() {
    phase = 'ready';
    noteIndex = 0;
    held = 0;
    attemptsMs = 0;
    gapMs = 0;
    lastTime = null;
    stars = 0;
  }

  function record(earned) {
    const item = items[index];
    results.push(tuneMode ? { notes: item.slice(), stars: earned } : { midi: item[0], stars: earned });
  }

  function snapshot() {
    const item = index < items.length ? items[index] : null;
    return {
      index,
      midi: item ? item[noteIndex] : null,
      notes: item ? item.slice() : [],
      tune: item && sources ? sources[index] : null,
      noteIndex,
      phase,
      progress: Math.min(1, held / needMs),
      stars,
      attemptsMs,
    };
  }

  return {
    get current() {
      return snapshot();
    },
    get phase() {
      return phase;
    },
    get mode() {
      return tuneMode ? 'tunes' : 'notes';
    },
    // Single mode: { midi, stars } per note. Tune mode: { notes, stars } per tune.
    get results() {
      return results.map((r) => (r.notes ? { ...r, notes: r.notes.slice() } : { ...r }));
    },
    get totalStars() {
      return results.reduce((sum, r) => sum + r.stars, 0);
    },
    get maxStars() {
      return items.length * 3;
    },
    get length() {
      return items.length;
    },
    // Single mode: the midi notes. Tune mode: one array of midi notes per tune.
    get notes() {
      return tuneMode ? items.map((item) => item.slice()) : items.map((item) => item[0]);
    },
    get holdMs() {
      return needMs;
    },
    get toleranceCents() {
      return tolerance;
    },

    setTolerance(cents) {
      if (Number.isFinite(cents) && cents > 0) tolerance = cents;
    },

    // Start listening (ready -> listening). Called again while listening, it re-syncs the clock
    // without touching progress, e.g. after the mic was paused for a replayed note.
    listen(nowMs) {
      if (phase === 'ready') phase = 'listening';
      if (phase === 'listening') lastTime = nowMs;
      return snapshot();
    },

    // frame is the raw pitch frame (kept for the contract; logic only needs cents).
    // cents is null/undefined when no clear pitch was heard.
    // Returns the snapshot, or 'note' (tune mode) on the frame a note before the last is passed.
    update(frame, cents, nowMs) {
      if (phase !== 'listening') return snapshot();
      if (lastTime === null) {
        lastTime = nowMs;
        return snapshot();
      }
      let dt = nowMs - lastTime;
      lastTime = nowMs;
      if (!(dt > 0)) return snapshot();
      dt = Math.min(dt, MAX_STEP_MS);
      attemptsMs += dt;

      const pitched = typeof cents === 'number' && Number.isFinite(cents);
      if (!pitched) {
        const before = gapMs;
        gapMs += dt;
        const overGrace = Math.max(0, gapMs - Math.max(before, GAP_GRACE_MS));
        held = Math.max(0, held - overGrace / 2);
      } else {
        gapMs = 0;
        if (Math.abs(cents) <= tolerance) held += dt;
        else held = Math.max(0, held - dt / 2);
      }

      if (held >= needMs) {
        const item = items[index];
        if (noteIndex < item.length - 1) {
          noteIndex += 1;
          held = 0;
          gapMs = 0;
          return 'note';
        }
        held = needMs;
        phase = 'success';
        stars = tuneMode ? tuneStarsFor(attemptsMs, item.length) : starsFor(attemptsMs);
        record(stars);
      }
      return snapshot();
    },

    skip() {
      if (phase === 'ready' || phase === 'listening') {
        phase = 'skipped';
        stars = 0;
        record(0);
      }
      return snapshot();
    },

    next() {
      if (phase !== 'success' && phase !== 'skipped') return snapshot();
      index += 1;
      if (index >= items.length) {
        phase = 'finished';
        noteIndex = 0;
        held = 0;
        stars = 0;
        lastTime = null;
      } else {
        resetItem();
      }
      return snapshot();
    },
  };
}
