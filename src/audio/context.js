// Shared AudioContext plus the iOS Safari unlock dance.
// Every browser global is guarded so this module imports cleanly in node.

let ctx = null;

function audioContextCtor() {
  if (typeof window === 'undefined') return undefined;
  return window.AudioContext || window.webkitAudioContext;
}

/** Lazily create (once) and return the shared AudioContext. */
export function getAudioContext() {
  if (ctx) return ctx;
  const Ctor = audioContextCtor();
  if (!Ctor) {
    const err = new Error('Web Audio is not supported in this browser');
    err.code = 'unsupported';
    throw err;
  }
  try {
    ctx = new Ctor({ latencyHint: 'interactive' });
  } catch {
    // Old webkitAudioContext takes no options.
    ctx = new Ctor();
  }
  return ctx;
}

/**
 * Call from inside a user gesture (tap). Resumes the context and plays a
 * one-sample silent buffer, which is what iOS Safari needs before it lets
 * the page make sound. Safe to call repeatedly.
 */
export async function unlockAudio() {
  const c = getAudioContext();

  // Both calls happen synchronously, before any await, so they still count
  // as part of the user gesture on iOS.
  let resumed = null;
  if (c.state !== 'running' && typeof c.resume === 'function') {
    try {
      resumed = c.resume();
    } catch {
      resumed = null;
    }
  }

  try {
    const buffer = c.createBuffer(1, 1, c.sampleRate || 44100);
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(c.destination);
    if (typeof src.start === 'function') src.start(0);
    else if (typeof src.noteOn === 'function') src.noteOn(0);
    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        /* already disconnected */
      }
    };
  } catch {
    /* unlock is best effort */
  }

  if (resumed && typeof resumed.then === 'function') {
    // resume() can hang on some iOS versions when not in a gesture; never
    // let that block the UI.
    await Promise.race([
      resumed.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
  }
}
