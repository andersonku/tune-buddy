// Note playback: a soft, warm, kid-friendly tone and short reward chimes.
//
// Voice: triangle at the note + a quiet sine an octave up, through a gentle
// low-pass. All level changes go through linearRamp / setTargetAtTime so
// there are no clicks. Two gain stages per note: `env` carries the scheduled
// attack/decay/release, `out` is only used to fade out on an early stop(), so
// stop() never has to cancel or read back scheduled automation.

import { getAudioContext } from './context.js';
import { midiToFreq } from './notes.js';

const PEAK = 0.3; // peak output gain
const SUSTAIN_LEVEL = 0.22; // level the note settles to after the attack
const ATTACK = 0.03; // seconds, linear ramp up
const DECAY_TAU = 0.25; // time constant from peak to sustain level
const RELEASE_TAU = 0.08; // natural end: ~6 tau to silence (~0.5 s)
const STOP_TAU = 0.03; // early stop: fast but click-free fade
const OCTAVE_MIX = 0.15; // sine an octave up, relative to the triangle
const TRI_MIX = 0.87; // keeps triangle + octave peak near PEAK

let currentNote = null;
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
 * Play one note. Starting a new note stops the previous one.
 * `sustain: true` keeps it playing until stop() (headphones mode).
 * `done` resolves when the note has ended, or as soon as stop() is called.
 */
export function playNote(midi, { duration = 1.5, sustain = false } = {}) {
  if (currentNote) currentNote.stop();

  const ctx = tryContext();
  if (!ctx) return silentHandle();

  const freq = midiToFreq(midi);
  const t0 = ctx.currentTime + 0.01;

  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(ctx.destination);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = Math.min(freq * 6, 8000);
  filter.Q.value = 0.5;
  filter.connect(out);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(PEAK, t0 + ATTACK);
  env.gain.setTargetAtTime(SUSTAIN_LEVEL, t0 + ATTACK, DECAY_TAU);
  env.connect(filter);

  const voice = buildVoice(ctx, freq, env, t0);
  const allNodes = [...voice.nodes, env, filter, out];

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
    if (currentNote === handle) currentNote = null;
    resolveDone();
  };

  if (!sustain) {
    const releaseAt = t0 + Math.max(duration, ATTACK + 0.05);
    const endAt = releaseAt + RELEASE_TAU * 6;
    env.gain.setTargetAtTime(0, releaseAt, RELEASE_TAU);
    voice.oscillators.forEach((osc) => safeStop(osc, endAt));
    voice.oscillators[0].onended = () => {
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
      (endAt - ctx.currentTime) * 1000 + 300,
    );
  }

  const handle = {
    stop() {
      if (stopped) return;
      stopped = true;
      const now = ctx.currentTime;
      out.gain.setValueAtTime(1, now);
      out.gain.setTargetAtTime(0, now, STOP_TAU);
      const endAt = now + STOP_TAU * 8;
      voice.oscillators.forEach((osc) => safeStop(osc, endAt));
      if (fallbackTimer) clearTimeout(fallbackTimer);
      setTimeout(cleanup, STOP_TAU * 8 * 1000 + 100);
      finish();
    },
    done,
  };

  currentNote = handle;
  return handle;
}

/** Stop the current note and any chime in flight. */
export function stopAll() {
  if (currentNote) currentNote.stop();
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
