// Pure game state machine for Tune Buddy. No DOM, no audio: runs in node for tests.
//
// Per note: 'ready' -> 'listening' -> 'success' | 'skipped'. After the last note: 'finished'.
// While listening, the app feeds pitch frames with update(frame, cents, nowMs).
// In-tune time adds to the hold; out-of-tune time drains it at half speed; short silent gaps
// (under 250 ms) freeze it, longer gaps drain it at half speed too. Nothing ever hard-resets.

export const TOLERANCE = Object.freeze({ easy: 50, normal: 35, tricky: 20 });

export const GAP_GRACE_MS = 250;
// Cap per-frame time steps so a stalled page (or a replayed note that pauses the mic) cannot
// jump the hold forwards or eat the star timer in one go.
export const MAX_STEP_MS = 100;
export const THREE_STAR_MS = 8000;
export const TWO_STAR_MS = 20000;

export function starsFor(attemptsMs) {
  if (attemptsMs <= THREE_STAR_MS) return 3;
  if (attemptsMs <= TWO_STAR_MS) return 2;
  return 1;
}

export function createGame({ notes, holdMs = 1200, toleranceCents = TOLERANCE.normal } = {}) {
  if (!Array.isArray(notes) || notes.length === 0) {
    throw new TypeError('createGame needs a non-empty notes array');
  }
  const list = notes.slice();
  const results = [];
  let tolerance = toleranceCents;
  let index = 0;
  let phase = 'ready';
  let held = 0; // ms of in-tune hold banked for this note
  let attemptsMs = 0; // ms spent listening on this note
  let gapMs = 0; // ms since the last pitched frame
  let lastTime = null;
  let stars = 0;

  function resetNote() {
    phase = 'ready';
    held = 0;
    attemptsMs = 0;
    gapMs = 0;
    lastTime = null;
    stars = 0;
  }

  function snapshot() {
    return {
      index,
      midi: index < list.length ? list[index] : null,
      phase,
      progress: Math.min(1, held / holdMs),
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
    get results() {
      return results.map((r) => ({ ...r }));
    },
    get totalStars() {
      return results.reduce((sum, r) => sum + r.stars, 0);
    },
    get maxStars() {
      return list.length * 3;
    },
    get length() {
      return list.length;
    },
    get notes() {
      return list.slice();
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

      if (held >= holdMs) {
        held = holdMs;
        phase = 'success';
        stars = starsFor(attemptsMs);
        results.push({ midi: list[index], stars });
      }
      return snapshot();
    },

    skip() {
      if (phase === 'ready' || phase === 'listening') {
        phase = 'skipped';
        stars = 0;
        results.push({ midi: list[index], stars: 0 });
      }
      return snapshot();
    },

    next() {
      if (phase !== 'success' && phase !== 'skipped') return snapshot();
      index += 1;
      if (index >= list.length) {
        phase = 'finished';
        held = 0;
        stars = 0;
        lastTime = null;
      } else {
        resetNote();
      }
      return snapshot();
    },
  };
}
