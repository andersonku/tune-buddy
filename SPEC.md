# Tune Buddy: spec and module contract

A home-screen web app (PWA) that teaches young kids (about 4 to 9) to sing in tune.
Each session picks 10 random notes. For each note the app plays it, listens through
the mic, shows how close the child's pitch is, and coaches them up or down until
they hold it in tune.

Plain HTML, CSS and ES modules. No framework, no build step, no runtime dependencies.
It must run from any static host over HTTPS (mic needs a secure context) and from
`http://localhost`.

## File layout

```
index.html              app shell, all screens as <section>s, loads src/app.js as a module
styles.css              all styling
manifest.webmanifest    PWA manifest
sw.js                   service worker, offline cache of the app shell
icons/                  icon.svg, icon-180.png (apple-touch-icon), icon-192.png, icon-512.png, icon-maskable-512.png
src/app.js              screens, game flow, rendering (UI owner)
src/game.js             pure game state machine, no DOM, no audio (UI owner)
src/audio/context.js    shared AudioContext + iOS unlock (audio owner)
src/audio/notes.js      note maths and random note picking (audio owner)
src/audio/tone.js       note playback (audio owner)
src/audio/pitch.js      mic + pitch detection (audio owner)
tests/*.test.js         node --test unit tests (node 24, no deps)
package.json            {"type":"module"} plus scripts: "test": "node --test tests/", "start": "npx --yes serve -l 5173 ."
```

## Audio module API (exact signatures; UI codes against these)

### src/audio/context.js
- `getAudioContext(): AudioContext` lazily creates one shared context (`webkitAudioContext` fallback).
- `unlockAudio(): Promise<void>` call from inside a user gesture (tap). Resumes the context and plays
  a silent buffer so iOS Safari allows sound. Safe to call repeatedly.

### src/audio/notes.js (pure, runs in node)
- `NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']`
- `midiToFreq(midi: number): number` A4 = midi 69 = 440 Hz.
- `freqToMidi(freq: number): number` fractional midi.
- `noteName(midi: number): string` e.g. 60 -> "C4", 61 -> "C#4".
- `centsOff(freq: number, targetMidi: number, { octaveFold = true } = {}): number`
  cents of `freq` relative to `targetMidi`. With `octaveFold`, shift by whole octaves first so the
  result is in [-600, 600) (an adult singing an octave lower still counts). Positive = sharp/too high.
- `RANGES = { low: [55, 64], kid: [60, 69], high: [64, 72] }` inclusive midi ranges.
  `kid` (C4 to A4) is the default.
- `pickNotes(count = 10, { range = RANGES.kid, naturalsOnly = true, rng = Math.random } = {}): number[]`
  random midi notes in range. naturalsOnly = white keys only. No two consecutive notes equal.
  Consecutive leaps at most 7 semitones when possible (easier for kids).

### src/audio/tone.js
- `playNote(midi: number, { duration = 1.5, sustain = false } = {}): { stop(): void, done: Promise<void> }`
  Soft, warm, kid-friendly tone (e.g. triangle + quiet sine octave, short attack, smooth release),
  no clicks. `sustain: true` keeps playing until `stop()` (headphones mode). Only one note at a time:
  starting a new note stops the old one. Output level gentle (peak gain about 0.3).
- `stopAll(): void`
- `playChime(kind: 'success' | 'finish'): void` short happy arpeggio for rewards.

### src/audio/pitch.js
- `startListening(onFrame: (frame) => void): Promise<{ stop(): void }>`
  Asks for mic (`echoCancellation:false, noiseSuppression:false, autoGainControl:false`), runs a
  detector about 30 to 60 times a second (requestAnimationFrame or setInterval), and calls
  `onFrame({ freq: number|null, clarity: number, rms: number, time: number })`.
  `freq` is null when silent (rms below threshold) or unclear (clarity < 0.85).
  Detector: YIN or McLeod (MPM), window 2048 at the context sample rate, search range 70 to 1100 Hz.
  Light smoothing: median of last 5 valid freqs. Throws an Error with `.code = 'denied'` if the
  user blocks the mic, `.code = 'unsupported'` if getUserMedia is missing.
- `detectPitch(samples: Float32Array, sampleRate: number): { freq: number|null, clarity: number }`
  exported pure function (unit tested in node with synthetic sines and harmonic-rich waves).

## Game rules (src/game.js, pure)

- `createGame({ notes: number[], holdMs = 1200, toleranceCents = 35 })` returns a state object.
- Phases per note: `ready` -> `listening` -> `success` (or `skipped`). After 10 notes: `finished`.
- While listening, feed frames: `game.update(frame, centsOrNull, nowMs)`. Time accumulates only
  while |cents| <= tolerance. Small gaps (under 250 ms) do not reset progress; leaving tolerance
  drains progress at half speed instead of resetting (forgiving for kids).
  Progress = accumulated / holdMs, 0..1. At 1 -> `success`.
- Stars per note: 3 if passed within 8 s of listening start, 2 within 20 s, 1 otherwise, 0 if skipped.
- `game.skip()`, `game.next()`, `game.current` (`{ index, midi, phase, progress, stars, attemptsMs }`),
  `game.results` (array of `{ midi, stars }`), `game.totalStars`.
- Tolerance setting: "easy" 50 cents, "normal" 35, "tricky" 20.

## UI and feel (src/app.js, index.html, styles.css)

Original look, not a copy of any existing app. Warm cream background, soft pastel blobs,
big rounded tap targets (min 56 px), large friendly type, works one-handed on a phone.
Respect safe-area insets (`env(safe-area-inset-*)`) and `prefers-reduced-motion`.

Screens:
1. **Welcome**: app name, a friendly character (inline SVG blob face), "Let's sing!" button,
   range picker (low / kid / high, labelled "Deep voice", "Kid voice", "High voice"),
   difficulty picker (easy / normal / tricky). Tapping start calls `unlockAudio()` then asks for mic.
   If mic is denied, show a friendly how-to-fix message.
2. **Sing**: top bar with close (X), settings gear, 10-step progress dots, "3/10", star count.
   Big round play button (replays the note). Prompt text "Sing C" with a small solfège hint
   ("do"). Centre: a character face blob that reacts live:
   - silent: sleepy/waiting face, text "Your turn! Sing 'la'"
   - too low (cents < -tol): blob sits lower, arrow up, "A little higher!"
   - too high: blob sits higher, arrow down, "A little lower!"
   - in tune: blob grows and glows green, smiles, a ring fills with hold progress.
   Below: a horizontal cents meter from -100 to +100 with a moving marker and a highlighted
   in-tune zone matching the tolerance. Also a vertical mini pitch lane is optional.
   Buttons: "Skip", "Hear it again". Toggle: "Wearing headphones? Keep the note playing".
   Without headphones, ignore mic frames while the tone plays plus 150 ms after, so the app
   does not hear itself. Flow per note: auto-play the note once, then listen.
3. **Success** (overlay, about 1.2 s): stars pop, chime, auto-advance to the next note.
4. **Finished**: total stars out of 30, per-note row (note name + stars), cheerful message,
   "Play again" (new random 10) and "Home".

## PWA

- `manifest.webmanifest`: name "Tune Buddy", short_name "Tune Buddy", display "standalone",
  start_url "./", scope "./", background_color and theme_color match the cream theme,
  icons 192, 512, maskable 512.
- `index.html` head: `apple-mobile-web-app-capable`, `mobile-web-app-capable`,
  `apple-mobile-web-app-status-bar-style` = `default`, `apple-mobile-web-app-title`,
  `apple-touch-icon` = icons/icon-180.png, `theme-color`, viewport with `viewport-fit=cover`.
- `sw.js`: cache-first for the app shell (versioned cache name, list every file), clean old caches
  on activate. Registered from app.js only when `'serviceWorker' in navigator` and not on localhost
  with `?nosw`.
- All paths relative so it works from a GitHub Pages subpath.

## Part 2: little tunes (phrase mode) and grown-up details

A second mode where the child sings a short tune (3 to 5 notes) in a major key, one note
at a time. Single-note mode stays exactly as it is and remains the default.

### src/audio/phrases.js (pure, runs in node; audio owner)
- `MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]`
- `SOLFEGE = ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti']`
- `degreeToMidi(tonicMidi, degree): number` degree 0 = do; 7 = do an octave up; -1 = ti below.
- `solfegeFor(degree): string` wraps by octave (-1 -> 'ti', 7 -> 'do').
- `keyName(tonicMidi): string` display name of the major key using the usual spelling:
  C, D♭, D, E♭, E, F, G♭ (or F♯, pick one), G, A♭, A, B♭, B. Returns e.g. "E♭".
- `PATTERNS`: array of `{ degrees: number[], level: 1 | 2 | 3 }`, about 20 hand-picked
  kid-friendly shapes. Level 1: 3 notes, steps only (do-re-do, mi-re-do, do-re-mi, sol-mi-do is
  level 2 because of the skip). Level 2: 3 to 4 notes with one skip of a third. Level 3:
  4 to 5 notes, small skips, may use sol-la-sol, mi-sol-la-sol-mi style shapes. Every
  pattern starts on do, mi or sol, and leaps are at most a fifth.
- `pickTunes(count = 6, { range = RANGES.kid, rng = Math.random } = {}): Array<{ keyName, tonic, notes: number[], degrees: number[] }>`
  One random major key for the whole round, chosen so every pattern used fits in `range`.
  Difficulty ramps: first two tunes level 1, next two level 2, last two level 3 (for other
  counts, split into thirds). No two consecutive tunes identical. Deterministic with `rng`.

### src/audio/tone.js addition
- `playPhrase(midis: number[], { noteDuration = 0.6, gap = 0.08, onNote } = {}): { stop(): void, done: Promise<void> }`
  Plays the notes in sequence with the same soft tone. `onNote(index)` is called as each
  note starts (timer synced to AudioContext time) so the UI can light up chips. Starting
  any new playback (playNote/playPhrase) stops the old one. `done` resolves after the last
  note's release or on stop.

### src/audio/pitch.js addition
- Frames gain `rawFreq: number|null`, the unsmoothed detection for this frame (null when
  gated by rms or clarity). `freq` keeps its current meaning (median-smoothed).

### src/game.js changes (UI owner)
- `createGame({ notes, tunes, holdMs, toleranceCents })`. Pass either `notes` (single mode,
  unchanged behaviour) or `tunes` (array of `{ notes: number[], ... }`). Internally both
  become items with a `notes` array.
- Tune mode: each note in a tune needs a shorter hold (`noteHoldMs`, default 700). Passing
  a note advances `current.noteIndex`; the phase stays `listening` and `update()` returns
  `'note'` for that frame. After the last note the item is `success`.
- `current` gains `notes`, `noteIndex`, and `midi` = the current target note.
- Stars per tune: 3 if finished within 5 s per note on average, 2 within 12 s per note,
  else 1; 0 if skipped. Single-note thresholds unchanged.

### UI (UI owner)
- Welcome: a mode picker "One note" / "Little tunes" (persisted with the other settings).
  Tunes mode is 6 tunes per round; stars out of 18.
- Tune screen layout (reuse the sing screen; add elements, don't fork it):
  small key label "in E♭ major" at the top (hidden when note names are off),
  the play button replays the whole tune, a line "Sing the tune · note 2 of 4",
  a row of round chips, one per note, showing the letter (or solfège when names are off):
  done chips turn green with a tick, the current chip is filled dark and slightly bigger,
  future chips are pale. Tapping a chip plays that one note.
  Flow: play the tune with chips lighting up in time (onNote), then listen for note 1.
  The buddy, arrow, cents meter and hold ring work on the current note exactly as in
  single mode. On each passed note: small pop on the chip plus a soft single ping
  (reuse playNote of that note at low duration, or a tiny chime), then the next note.
  Buttons: "Hear the tune" and "Skip".
- Grown-up details panel (both modes): a small monospace card under the stage with
  `target` (e.g. "C4 · 261.6 Hz"), `you` (smoothed Hz, or "silent"), `raw` (rawFreq Hz),
  `Δ` (cents, signed, 0 decimals), `mic` (rms as a 0 to 100 level bar plus number).
  Off by default. Turned on by a settings switch "Show details for grown-ups" (persisted)
  or `?debug` in the URL. Updates at most once per animation frame.
- `?demo` must also work in tunes mode (the fake singer follows `game.current.midi`).

## Part 3: my songs (words under the notes)

A third mode, "My songs", for teaching a real song line by line with its words. The parent
types the song in (words and notes from their own sheet music). Songs are stored only on
the device (localStorage). Nothing song-specific ships in the repo except one built-in
public-domain example, "Twinkle Twinkle Little Star" in G major. Do not add any other
song's lyrics or melody to the repo.

### Song text format (what the parent types)

```
title: Twinkle Twinkle Little Star
from: G
to: G
tempo: 100

G4 G4 D5 D5 E5 E5 D5:2
Twin-kle twin-kle lit-tle star

C5 C5 B4 B4 A4 A4 G4:2
How I won-der what you are
```

- Header lines `key: value` at the top, all optional: `title`, `from` (key the notes are
  written in), `to` (key to sing in), `tempo` (beats per minute, default 100, clamp 40 to 200),
  `transpose` (integer semitones; used only when from/to are absent).
  Transpose = shortest move from `from` to `to` (-6..+6), e.g. from Gb to G = +1.
  Keys accept letters with #, b, ♯, ♭ (C, C#, Db, ..., B), case-insensitive.
- Body: blocks separated by one or more blank lines. Each block is one song line:
  row 1 = notes, row 2 = words.
- Notes row tokens: `<letter><accidental?><octave>` with optional `:<beats>` (default 1;
  allow 0.25 to 8, decimals ok). Accidentals: #, b, ♯, ♭. Rests: `r` or `r:<beats>` (played
  as silence, not sung, consume no syllable).
- Words row: split on spaces into words, then on hyphens into syllables. A hyphen stays on
  the earlier syllable for display ("Twin-", "kle"). A lone `_` means "this note continues
  the previous syllable" (displayed as "~"). Syllable count must equal sung-note count.
- Comments: lines starting with `//` are ignored anywhere.
- Lenient: extra spaces fine, Windows line endings fine, tabs fine.

### src/songs.js (pure, runs in node; music owner)
- `parseSong(text): { song, errors }`. `errors` is an array of `{ line, message }` with
  1-based line numbers and kid-parent-friendly messages ("Line 7 has 7 notes but 6
  syllables"). `song` is null when there are blocking errors, else:
  `{ title, fromKey, toKey, transpose, tempo, lines: [ { notes: [ { midi, beats, syllable } ],
  rests: [ { index, beats } ] } ] }` where `notes[].midi` is already transposed, `syllable` is
  the display text, and `rests` gives each rest's position (the sung-note index it comes
  before) for playback timing.
- Warnings (non-blocking, in a separate `warnings` array, same shape): a line with more
  than 12 sung notes ("long line: think about splitting it"), notes far outside a
  kid range (below G3 or above E5 after transpose).
- `songToText(song)` round-trips (parse(songToText(x)) gives the same notes/syllables).
- `transposeText(text, semitones)` helper is NOT needed; the from/to header handles it.
- `keyShift(fromKey, toKey): number` exported (shortest move, -6..+6; tie at 6 -> +6? use -6).
- `EXAMPLE_SONG_TEXT` the Twinkle text (6 lines, G major, standard public-domain words).
- Storage, with an injectable storage object for tests (default `globalThis.localStorage`,
  every access in try/catch, never throws):
  `loadSongs(storage?) -> Array<{ id, text, updatedAt }>`,
  `saveSong({ id?, text }, storage?) -> id` (new id if missing),
  `deleteSong(id, storage?)`. Key `tuneBuddy.songs.v1`. The example song is not stored; the
  UI lists it as a read-only built-in that can be copied.

### src/audio/tone.js addition (music owner)
- `playPhrase(midis, { noteDuration, gap, onNote, durations, restsBefore })`: new optional
  `durations` (seconds per note, same length as midis) overrides noteDuration per note, and
  `restsBefore` (seconds of silence before note i, array or sparse object) inserts pauses.
  Existing behaviour unchanged when both are absent. Gap between notes stays small (0.04 s)
  when durations are given, so the line sounds legato like a song.

### UI (UI owner)
- Welcome "What to sing": add a third option "My songs".
- Choosing My songs and tapping start goes to a **Songs** screen: list of saved songs
  (title, number of lines, key) plus the built-in example (marked "Example"). Each row:
  tap to sing; an Edit button. Buttons: "Add a song", Home.
- **Song editor** screen: title shown, a big monospace textarea with the text format, a
  short format help (collapsible) with a tiny example, two key pickers "Written in" and
  "Sing in" that write `from:`/`to:` header lines into the text, and a live preview under
  the textarea that shows parse errors (line number + message) or the first two lines as
  chips with syllables. Save (disabled while errors), Delete (with confirm), Cancel.
  Editing the example opens a copy. Keep the text exactly as typed when saving.
- **Singing a song**: reuse the tunes sing screen and game (each song line = one tune;
  `noteHoldMs` 600). Top label shows the song title and "in G major" (from `to`). Above the
  buddy: the chips for the current line, each chip = note letter with the syllable printed
  under it (syllable is the bigger, kid-readable text; letter smaller). Long lines wrap
  onto two rows; chips shrink to fit 375 px wide (min 40 px). Playback uses the song's
  tempo: duration = beats * 60 / tempo, with rests. The current syllable is highlighted as
  it plays (karaoke) and while it is the target. "Hear the line" replays the line;
  tapping a chip plays that note. Progress shows "Line 2 of 6".
- Finished screen for a song: stars out of 3 x lines, one row per line showing the words,
  and buttons "Sing it again", "Songs", Home.
- `?demo` must work through a song.
