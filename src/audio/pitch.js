// Mic input and pitch detection.
//
// detectPitch is a pure YIN implementation (de Cheveigné & Kawahara 2002):
// difference function, cumulative mean normalised difference (CMND),
// absolute threshold, then parabolic interpolation. It runs in node.
// Nothing here touches window/navigator at module top level.

import { getAudioContext } from './context.js';

/** Frames with RMS below this are treated as silence. Tune for real mics. */
export const RMS_THRESHOLD = 0.01;
/** YIN absolute threshold on the CMND. clarity = 1 - d'(tau). */
export const YIN_THRESHOLD = 0.15;
/** Frames below this clarity report freq: null. Matches 1 - YIN_THRESHOLD. */
export const CLARITY_THRESHOLD = 0.85;
export const MIN_FREQ = 70;
export const MAX_FREQ = 1100;
export const FFT_SIZE = 2048;
/** Median window over the last N valid frequencies. */
export const SMOOTHING_SIZE = 5;
/** Clear the smoothing buffer after this long without a valid frequency. */
export const SILENCE_RESET_MS = 300;
/** Run the detector at most this often (rAF can be 120 Hz on some phones). */
const MIN_FRAME_MS = 1000 / 50;

let scratch = { size: 0, diff: null, cmnd: null };

function buffersFor(size) {
  if (scratch.size !== size) {
    scratch = { size, diff: new Float64Array(size), cmnd: new Float64Array(size) };
  }
  return scratch;
}

/**
 * Detect the fundamental frequency of `samples` with YIN.
 * Returns { freq, clarity }. freq is null when no lag inside 70..1100 Hz
 * gets under the absolute threshold (silence, noise, unclear sound).
 */
export function detectPitch(samples, sampleRate) {
  const n = samples.length;
  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_FREQ));
  // Keep room for the integration window: it must be at least tauMax long.
  const tauMax = Math.min(Math.ceil(sampleRate / MIN_FREQ), Math.floor((n - 2) / 2));
  if (tauMax <= tauMin + 1) return { freq: null, clarity: 0 };

  // Integration window; +1 lag so tauMax has a right neighbour to interpolate.
  const w = n - tauMax - 1;
  const { diff, cmnd } = buffersFor(tauMax + 2);

  // 1. Difference function d(tau) = sum_j (x[j] - x[j + tau])^2.
  diff[0] = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let sum = 0;
    for (let j = 0; j < w; j++) {
      const delta = samples[j] - samples[j + tau];
      sum += delta * delta;
    }
    diff[tau] = sum;
  }

  // 2. Cumulative mean normalised difference d'(tau).
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    running += diff[tau];
    cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  // 3. Absolute threshold: first lag under the threshold, then walk down to
  // the bottom of that dip. Taking the first dip (smallest lag) rather than
  // the global minimum is what avoids sub-octave errors.
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cmnd[t] < YIN_THRESHOLD) {
      while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }

  if (tau === -1) {
    let best = 1;
    for (let t = tauMin; t <= tauMax; t++) if (cmnd[t] < best) best = cmnd[t];
    return { freq: null, clarity: clamp01(1 - best) };
  }

  const clarity = clamp01(1 - cmnd[tau]);

  // 4. Parabolic interpolation around the chosen lag (on the raw difference,
  // which is a cleaner parabola than the normalised curve).
  let refined = tau;
  if (tau > 1 && tau < tauMax + 1) {
    const s0 = diff[tau - 1];
    const s1 = diff[tau];
    const s2 = diff[tau + 1];
    const denom = s0 - 2 * s1 + s2;
    if (denom > 0) {
      const shift = (0.5 * (s0 - s2)) / denom;
      if (Math.abs(shift) <= 1) refined = tau + shift;
    }
  }

  const freq = sampleRate / refined;
  if (!(freq >= MIN_FREQ * 0.97 && freq <= MAX_FREQ * 1.03)) {
    return { freq: null, clarity };
  }
  return { freq, clarity };
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Root mean square of a buffer. */
export function rmsOf(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length || 1));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function micError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

function now() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

// Strong reference to the live graph so Safari can't garbage collect the
// MediaStreamSource / AnalyserNode while we're listening.
let live = null;

/**
 * Ask for the mic and call onFrame({ freq, rawFreq, clarity, rms, time })
 * about 30 to 50 times a second. `rawFreq` is this frame's own detection,
 * before smoothing; `freq` is the median of the last SMOOTHING_SIZE valid
 * detections. Both are null when the frame is gated (rms below RMS_THRESHOLD
 * or clarity below CLARITY_THRESHOLD).
 * Resolves to { stop() }. Throws an Error with .code = 'unsupported' (no
 * getUserMedia / Web Audio), 'denied' (user or policy blocked the mic) or
 * 'error' (anything else, e.g. no mic found).
 */
export async function startListening(onFrame) {
  const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw micError('unsupported', 'Microphone access is not supported here (needs HTTPS)');
  }

  const ctx = getAudioContext(); // throws .code = 'unsupported' without Web Audio

  // Only one listener at a time.
  if (live) live.stop();

  let stream;
  try {
    stream = await mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
  } catch (e) {
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      throw micError('denied', 'Microphone permission was denied', e);
    }
    throw micError('error', `Could not start the microphone${name ? ` (${name})` : ''}`, e);
  }

  // iOS can suspend the context when the audio session switches to record.
  if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
    try {
      await ctx.resume();
    } catch {
      /* frames will just be silent until the next unlockAudio() */
    }
  }

  let source;
  let analyser;
  let mute;
  try {
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    // Older WebKit only pulls audio through nodes that reach the destination.
    // Route the analyser through a zero-gain node: silent, so no feedback.
    mute = ctx.createGain();
    mute.gain.value = 0;
    analyser.connect(mute);
    mute.connect(ctx.destination);
  } catch (e) {
    stream.getTracks().forEach((track) => track.stop());
    throw micError('error', 'Could not connect the microphone', e);
  }

  const buffer = new Float32Array(analyser.fftSize);
  const byteBuffer = typeof analyser.getFloatTimeDomainData === 'function'
    ? null
    : new Uint8Array(analyser.fftSize);
  const recent = [];
  let lastValidAt = -Infinity;
  let lastRunAt = -Infinity;
  let rafId = null;
  let timerId = null;
  let stopped = false;

  const hasRaf = typeof requestAnimationFrame === 'function';
  const schedule = () => {
    if (stopped) return;
    if (hasRaf) rafId = requestAnimationFrame(tick);
    else timerId = setTimeout(() => tick(now()), MIN_FRAME_MS);
  };

  function readSamples() {
    if (!byteBuffer) {
      analyser.getFloatTimeDomainData(buffer);
    } else {
      analyser.getByteTimeDomainData(byteBuffer);
      for (let i = 0; i < byteBuffer.length; i++) buffer[i] = (byteBuffer[i] - 128) / 128;
    }
  }

  function tick() {
    if (stopped) return;
    const time = now();
    if (time - lastRunAt >= MIN_FRAME_MS - 1) {
      lastRunAt = time;
      readSamples();
      const rms = rmsOf(buffer);
      let rawFreq = null;
      let clarity = 0;
      if (rms >= RMS_THRESHOLD) {
        const result = detectPitch(buffer, ctx.sampleRate);
        clarity = result.clarity;
        if (result.freq !== null && clarity >= CLARITY_THRESHOLD) rawFreq = result.freq;
      }

      let freq = null;
      if (rawFreq !== null) {
        recent.push(rawFreq);
        if (recent.length > SMOOTHING_SIZE) recent.shift();
        lastValidAt = time;
        freq = median(recent);
      } else if (time - lastValidAt >= SILENCE_RESET_MS) {
        recent.length = 0;
      }

      try {
        onFrame({ freq, rawFreq, clarity, rms, time });
      } catch (e) {
        // A UI bug must not kill the mic loop.
        console.error(e);
      }
    }
    schedule();
  }

  const handle = {
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (timerId !== null) clearTimeout(timerId);
      stream.getTracks().forEach((track) => track.stop());
      for (const node of [source, analyser, mute]) {
        try {
          node.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      if (live && live.handle === handle) live = null;
    },
  };

  live = { handle, stop: handle.stop, stream, source, analyser, mute };
  schedule();
  return handle;
}
