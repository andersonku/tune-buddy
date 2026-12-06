# Tune Buddy

Tune Buddy is a home-screen web app that teaches young kids (about 4 to 9) to sing in tune.
It has two modes:

- **One note:** 10 random notes. For each note the app plays it, listens through the mic, shows
  how close the child's pitch is, and coaches them a little higher or lower until they hold it
  in tune.
- **Little tunes:** 6 short tunes of 3 to 5 notes in one random major key, getting harder as the
  round goes on. The app plays the tune, then the child sings it back one note at a time.
- **My songs:** a parent types in a song's words and notes, and the child learns it line by line
  with each syllable under its note. Songs are saved only on that phone. A public-domain example,
  Twinkle Twinkle Little Star, is built in.

Each note or tune earns up to 3 stars. It is plain HTML, CSS and ES modules, with no build step
and no runtime dependencies.

## Run locally

```sh
npm start      # serves the repo on http://localhost:5173
npm test       # node --test unit tests (Node 24)
```

Open http://localhost:5173. The mic works on `localhost` without HTTPS.

- `?demo` simulates a singer, so you can try the game without a mic.
- `?debug` shows the details card for grown-ups (target and sung pitch in Hz, cents off, mic
  level). It can also be turned on in settings.
- `?nosw` skips the service worker, so edits show up without a stale cache.

## Install on iPhone

The mic only works over HTTPS, so install from the deployed site, not from a local IP.

1. Open the site in Safari.
2. Tap Share, then Add to Home Screen.
3. Start Tune Buddy from the home screen and allow the microphone on first start.

Headphones help. Without them the mic can hear the note the app plays, so the app ignores the
mic while the note plays. With headphones on, turn on "Keep the note playing" so the child can
sing along with it.

## Deploy

`.github/workflows/pages.yml` runs the tests and publishes the repo root to GitHub Pages on every
push to `main`. Turn it on once in Settings > Pages > Source: GitHub Actions.

Any static host that serves HTTPS works too. All paths are relative, so the app runs from a
subpath such as `https://<user>.github.io/tune-buddy/`.

When you change any file the service worker caches, bump `CACHE_VERSION` in `sw.js`. Installed
copies then fetch the new files on their next launch.

## Typing in a song

In My songs, tap "Add a song". Each song line is two rows: notes, then words. Leave a blank line
between song lines.

```
title: My song
from: Gb
to: G
tempo: 100

G4 A4 B4:2
Hel-lo friend
```

- Notes are a letter, an optional `#` or `b`, and an octave (`G4`, `F#4`, `Bb3`). Middle C is `C4`.
  Add `:2` for a note two beats long, `:0.5` for half a beat. `r` is a rest.
- Words split into syllables on spaces and hyphens, one syllable per note. Use `_` when one
  syllable is held across two notes.
- `from` is the key the notes are written in, `to` is the key to sing in. The app shifts the
  notes for you, so you can copy notes from a G♭ sheet and sing in G.
- `tempo` is beats per minute (40 to 200).

The editor shows mistakes with their line numbers as you type, and Save stays off until the song
reads cleanly.

## How it works

- `src/audio/pitch.js` reads the mic stream and runs YIN pitch detection on a 2048-sample window,
  about 30 to 60 times a second, smoothed with a median of the last 5 readings.
- `src/audio/notes.js` turns the detected frequency into cents away from the target note. It
  folds octaves first, so an adult singing an octave lower still counts.
- `src/game.js` counts time while the pitch stays within tolerance (easy 50, normal 35, tricky
  20 cents). Holding in tune for 1.2 s passes the note. Short gaps under 250 ms do not reset
  progress, and drifting out drains it at half speed instead of resetting it.
- Stars per note: 3 if passed within 8 s, 2 within 20 s, 1 after that, 0 if skipped. A session
  scores out of 30.
- `src/audio/phrases.js` holds 21 tune shapes in scale degrees (do-re-do, sol-mi-do, and so on)
  at three levels. Each round picks one key that fits the chosen voice range. In a tune, each
  note needs a 0.7 s hold. Stars per tune: 3 within 5 s per note on average, 2 within 12 s per
  note, else 1. A tunes round scores out of 18.

## Files

```
index.html              app shell, one <section> per screen
styles.css              all styling
manifest.webmanifest    PWA manifest
sw.js                   service worker, offline cache of the app shell
icons/                  app icons (SVG sources and rendered PNGs)
src/app.js              screens, game flow, rendering
src/game.js             game state machine (no DOM, no audio)
src/audio/context.js    shared AudioContext and iOS audio unlock
src/audio/notes.js      note maths and random note picking
src/audio/tone.js       note playback and reward chimes
src/audio/pitch.js      mic input and pitch detection
src/audio/phrases.js    tune shapes, keys and random tune picking
src/songs.js            song text parser, key shifting and on-device song storage
tests/                  unit tests
.github/workflows/      GitHub Pages deploy
```

To redraw the icons, edit `icons/icon.svg` or `icons/icon-maskable.svg` and render with
`rsvg-convert`, for example `rsvg-convert -w 512 -h 512 icons/icon.svg -o icons/icon-512.png`.
