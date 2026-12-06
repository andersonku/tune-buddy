// Note playback: a soft, warm, kid-friendly tone and short reward chimes.
//
// Voice: triangle at the note + a quiet sine an octave up, through a gentle
// low-pass. All level changes go through linearRamp / setTargetAtTime so
// there are no clicks. Two gain stages: `env` (one per note) carries the
// scheduled attack/decay/release, `out` (one per playNote / playPhrase) is
// only used to fade out on an early stop(), so stop() never has to cancel or
// read back scheduled automation.

import { getAudioContext } from './context.js';
import { midiToFreq } from './notes.js';

const PEAK = 0.3; // peak output gain
const SUSTAIN_LEVEL = 0.22; // level the note settles to after the attack
const ATTACK = 0.03; // seconds, linear ramp up
const DECAY_TAU = 0.25; // time constant from peak to sustain level
const RELEASE_TAU = 0.08; // natural end: ~6 tau to silence (~0.5 s)
const STOP_TAU = 0.03; // early stop: fast but click-free fade
const PHRASE_GAP = 0.08; // playPhrase silence between notes (little tunes)
const SONG_GAP = 0.04; // playPhrase gap inside each note's slot when durations are given
const OCTAVE_MIX = 0.15; // sine an octave up, relative to the triangle
const TRI_MIX = 0.87; // keeps triangle + octave peak near PEAK

let currentPlayback = null; // the playNote or playPhrase handle in flight
const activeChimes = new Set();

function silentHandle() {
  return { stop() {}, done: Promise.resolve() };
}

function tryContext() {
  try {
    const ctx = getAudioContext();
    if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  } catch {
    return null;
  }
}

function safeStop(node, when) {
  try {
    node.stop(when);
  } catch {
    /* already stopped (older Safari throws on a second stop) */
  }
}

function safeDisconnect(node) {
  try {
    node.disconnect();
  } catch {
    /* already disconnected */
  }
}

/** Build triangle + octave sine into `dest`. Returns the oscillators. */
function buildVoice(ctx, freq, dest, startAt) {
  const tri = ctx.createOscillator();
  tri.type = 'triangle';
  tri.frequency.setValueAtTime(freq, startAt);
  const triGain = ctx.createGain();
  triGain.gain.value = TRI_MIX;
  tri.connect(triGain);
  triGain.connect(dest);

  const octave = ctx.createOscillator();
  octave.type = 'sine';
  octave.frequency.setValueAtTime(freq * 2, startAt);
  const octaveGain = ctx.createGain();
  octaveGain.gain.value = OCTAVE_MIX;
  octave.connect(octaveGain);
  octaveGain.connect(dest);

  tri.start(startAt);
  octave.start(startAt);
  return { oscillators: [tri, octave], nodes: [tri, triGain, octave, octaveGain] };
}

/**
 * Schedule one note of the shared voice into `dest`: triangle + octave sine
 * through a gentle low-pass, with a short attack settling to the sustain
 * level. With `holdFor` (seconds) the note releases after that long and the
 * oscillators stop on their own; with `holdFor = null` it sustains until
 * stopped. Returns { oscillators, nodes, endAt } (endAt null when sustained).
 */
function scheduleNote(ctx, freq, dest, startAt, holdFor) {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = Math.min(freq * 6, 8000);
  filter.Q.value = 0.5;
  filter.connect(dest);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0, startAt);
  env.gain.linearRampToValueAtTime(PEAK, startAt + ATTACK);
  env.gain.setTargetAtTime(SUSTAIN_LEVEL, startAt + ATTACK, DECAY_TAU);
  env.connect(filter);

  const voice = buildVoice(ctx, freq, env, startAt);

  let endAt = null;
  if (holdFor !== null) {
    const releaseAt = startAt + Math.max(holdFor, ATTACK + 0.05);
    endAt = releaseAt + RELEASE_TAU * 6;
    env.gain.setTargetAtTime(0, releaseAt, RELEASE_TAU);
    voice.oscillators.forEach((osc) => safeStop(osc, endAt));
  }
  return { oscillators: voice.oscillators, nodes: [...voice.nodes, env, filter], endAt };
}

/** Master gain for one playback; only used to fade out on an early stop(). */
function createOut(ctx) {
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(ctx.destination);
  return out;
}

/** Click-free fast fade of `out`, then stop the oscillators. */
function fadeOut(ctx, out, oscillators) {
  const now = ctx.currentTime;
  out.gain.setValueAtTime(1, now);
  out.gain.setTargetAtTime(0, now, STOP_TAU);
  const endAt = now + STOP_TAU * 8;
  oscillators.forEach((osc) => safeStop(osc, endAt));
}

/**
 * Play one note. Starting a new note (or phrase) stops the previous one.
 * `sustain: true` keeps it playing until stop() (headphones mode).
 * `done` resolves when the note has ended, or as soon as stop() is called.
 */
export function playNote(midi, { duration = 1.5, sustain = false } = {}) {
  if (currentPlayback) currentPlayback.stop();

  const ctx = tryContext();
  if (!ctx) return silentHandle();

  const freq = midiToFreq(midi);
  const t0 = ctx.currentTime + 0.01;

  const out = createOut(ctx);
  const note = scheduleNote(ctx, freq, out, t0, sustain ? null : duration);
  const allNodes = [...note.nodes, out];

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  let stopped = false;
  let cleaned = false;
  let fallbackTimer = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    allNodes.forEach(safeDisconnect);
  };

  const finish = () => {
    if (currentPlayback === handle) currentPlayback = null;
    resolveDone();
  };

  if (!sustain) {
    note.oscillators[0].onended = () => {
      stopped = true;
      cleanup();
      finish();
    };
    // onended never fires if the context stays suspended; don't hang the UI.
    fallbackTimer = setTimeout(
      () => {
        stopped = true;
        cleanup();
        finish();
      },
      (note.endAt - ctx.currentTime) * 1000 + 300,
    );
  }

  const handle = {
    stop() {
      if (stopped) return;
      stopped = true;
      fadeOut(ctx, out, note.oscillators);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      setTimeout(cleanup, STOP_TAU * 8 * 1000 + 100);
      finish();
    },
    done,
  };

  currentPlayback = handle;
  return handle;
}

/**
 * Play `midis` in sequence with the same soft voice as playNote. Notes are
 * scheduled on the AudioContext clock: each lasts `noteDuration` seconds
 * (plus its release tail) and the next starts `gap` seconds after that.
 *
 * Songs: `durations` (seconds per note, same order as midis) gives each note
 * its own time slot, so a song keeps its tempo: note i starts, sounds for
 * durations[i] - gap (gap defaults to 0.04 s here, for a legato line) and
 * the next note starts durations[i] after it. A missing or bad entry falls
 * back to noteDuration. `restsBefore` (seconds of silence before note i, an
 * array or a sparse object like { 3: 0.6 }) delays note i and everything
 * after it. Rests after the last note are not played. With neither option
 * the timing is exactly as before.
 *
 * `onNote(index)` is called (from a timer aligned to the context clock) as
 * each note starts, so the UI can light up chips. Starting any new playback
 * (playNote / playPhrase) stops this one. `done` resolves after the last
 * note's release, or as soon as stop() is called.
 */
export function playPhrase(midis, { noteDuration = 0.6, gap, onNote, durations, restsBefore } = {}) {
  if (currentPlayback) currentPlayback.stop();

  const list = Array.isArray(midis) ? midis : [];
  const ctx = list.length > 0 ? tryContext() : null;
  if (!ctx) return silentHandle();

  const t0 = ctx.currentTime + 0.05;
  const minHold = ATTACK + 0.05;
  const perNote = durations != null && typeof durations === 'object';
  const space = Math.max(Number(gap ?? (perNote ? SONG_GAP : PHRASE_GAP)) || 0, 0);
  const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  // { hold, step } for note i: how long it sounds, and when the next one starts.
  const timing = (i) => {
    if (!perNote) {
      const hold = Math.max(noteDuration, minHold);
      return { hold: noteDuration, step: hold + space };
    }
    const slot = positive(durations[i]) || Math.max(noteDuration, minHold) + space;
    const hold = Math.max(slot - space, minHold);
    return { hold, step: Math.max(slot, hold + space) };
  };

  const out = createOut(ctx);
  const allNodes = [out];
  const oscillators = [];
  const starts = [];
  let endAt = t0;
  let lastNote = null;
  let cursor = t0;
  list.forEach((midi, i) => {
    const startAt = cursor + (restsBefore ? positive(restsBefore[i]) : 0);
    const { hold, step } = timing(i);
    cursor = startAt + step;
    lastNote = scheduleNote(ctx, midiToFreq(midi), out, startAt, hold);
    starts.push(startAt);
    oscillators.push(...lastNote.oscillators);
    allNodes.push(...lastNote.nodes);
    endAt = lastNote.endAt;
  });

  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  let stopped = false;
  let cleaned = false;
  const timers = new Set();
  const later = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, Math.max(0, ms));
    timers.add(id);
  };
  const clearTimers = () => {
    timers.forEach((id) => clearTimeout(id));
    timers.clear();
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    allNodes.forEach(safeDisconnect);
  };

  const finish = () => {
    if (currentPlayback === handle) currentPlayback = null;
    resolveDone();
  };

  const end = () => {
    if (stopped) return;
    stopped = true;
    clearTimers();
    cleanup();
    finish();
  };

  if (typeof onNote === 'function') {
    starts.forEach((startAt, i) => {
      later(() => {
        try {
          onNote(i);
        } catch (e) {
          console.error(e);
        }
      }, (startAt - ctx.currentTime) * 1000);
    });
  }

  lastNote.oscillators[0].onended = end;
  // onended never fires if the context stays suspended; don't hang the UI.
  later(end, (endAt - ctx.currentTime) * 1000 + 300);

  const handle = {
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimers();
      fadeOut(ctx, out, oscillators);
      setTimeout(cleanup, STOP_TAU * 8 * 1000 + 100);
      finish();
    },
    done,
  };

  currentPlayback = handle;
  return handle;
}

/** Stop the current note or phrase and any chime in flight. */
export function stopAll() {
  if (currentPlayback) currentPlayback.stop();
  for (const chime of [...activeChimes]) chime.stop();
}

const CHIMES = {
  // midi notes, gap between onsets (s), ring time per note (s), last note ring
  success: { notes: [72, 76, 79, 84], gap: 0.09, ring: 0.5, lastRing: 0.8 },
  finish: { notes: [67, 72, 76, 79, 84, 88], gap: 0.12, ring: 0.6, lastRing: 1.4 },
};

/** Short happy arpeggio for rewards. Plays alongside (does not stop) a note. */
export function playChime(kind) {
  const spec = CHIMES[kind] || CHIMES.success;
  const ctx = tryContext();
  if (!ctx) return;

  const t0 = ctx.currentTime + 0.02;
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(ctx.destination);

  const nodes = [out];
  const oscillators = [];
  let lastEnd = t0;

  spec.notes.forEach((midi, i) => {
    const start = t0 + i * spec.gap;
    const isLast = i === spec.notes.length - 1;
    const ring = isLast ? spec.lastRing : spec.ring;
    const end = start + ring + 0.3;
    lastEnd = Math.max(lastEnd, end);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(0.16, start + 0.012);
    env.gain.setTargetAtTime(0, start + 0.012, ring / 4);
    env.connect(out);

    const voice = buildVoice(ctx, midiToFreq(midi), env, start);
    voice.oscillators.forEach((osc) => safeStop(osc, end));
    oscillators.push(...voice.oscillators);
    nodes.push(env, ...voice.nodes);
  });

  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    activeChimes.delete(chime);
    nodes.forEach(safeDisconnect);
  };
  const timer = setTimeout(cleanup, (lastEnd - ctx.currentTime) * 1000 + 200);

  const chime = {
    stop() {
      if (done) return;
      const now = ctx.currentTime;
      out.gain.setValueAtTime(1, now);
      out.gain.setTargetAtTime(0, now, STOP_TAU);
      oscillators.forEach((osc) => safeStop(osc, now + STOP_TAU * 8));
      clearTimeout(timer);
      setTimeout(cleanup, STOP_TAU * 8 * 1000 + 100);
      activeChimes.delete(chime);
    },
  };
  activeChimes.add(chime);
}
