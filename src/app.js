// Tune Buddy UI: screens, game flow and rendering. Game rules live in game.js (pure);
// sound and mic live in src/audio/* (see SPEC.md for the contract).

import { unlockAudio } from './audio/context.js';
import { NOTE_NAMES, RANGES, centsOff, midiToFreq, noteName, pickNotes } from './audio/notes.js';
import { playNote, playPhrase, playChime, stopAll } from './audio/tone.js';
import { startListening } from './audio/pitch.js';
import { pickTunes, solfegeFor } from './audio/phrases.js';
import { createGame, TOLERANCE, NOTE_HOLD_MS } from './game.js';

const NOTES_PER_GAME = 10;
const TUNES_PER_GAME = 6;
const MODES = ['notes', 'tunes'];
const HOLD_MS = 1200;
const TONE_SECONDS = 1.5;
const CHIP_TONE_SECONDS = 1;
const PING_SECONDS = 0.25; // soft ping when a tune note is passed
// playPhrase defaults (noteDuration 0.6 s + gap 0.08 s); only used to bound the mic gate.
const PHRASE_STEP_MS = 680;
const RELEASE_MS = 500; // a note's natural tail after its duration
const ECHO_GUARD_MS = 150; // ignore the mic this long after the tone ends
const NOTE_CHEER_MS = 900; // "Yes! Next note" after a tune note is passed (covers the ping)
const CHIP_POP_MS = 450;
const SUCCESS_MS = 1200;
const SILENT_AFTER_MS = 300; // show the sleepy face after this long without pitch
const BUDDY_TRAVEL = 0.32; // how far the buddy moves up/down, as a share of its size
const SOLFEGE = { C: 'do', D: 're', E: 'mi', F: 'fa', G: 'sol', A: 'la', B: 'ti' };
const STAR_PATH = 'M12 2.6l2.9 6 6.6.8-4.9 4.5 1.3 6.5L12 17.2l-5.9 3.2 1.3-6.5L2.5 9.4l6.6-.8z';
const CONFETTI_COLOURS = ['#FFC233', '#CBB8F7', '#A9E8CB', '#FF9DB0', '#BFE2FF', '#FF8A5B'];
const SETTINGS_KEY = 'tuneBuddy.settings.v1';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const DEBUG = params.has('debug');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const $ = (id) => document.getElementById(id);
const el = {
  screens: {
    welcome: $('screen-welcome'),
    sing: $('screen-sing'),
    finished: $('screen-finished'),
    mic: $('screen-mic'),
  },
  start: $('btn-start'),
  close: $('btn-close'),
  gear: $('btn-gear'),
  play: $('btn-play'),
  skip: $('btn-skip'),
  phones: $('btn-phones'),
  dots: $('dots'),
  count: $('count'),
  starTotal: $('star-total'),
  promptNote: $('prompt-note'),
  promptSolfege: $('prompt-solfege'),
  stage: $('stage'),
  buddyMove: $('buddy-move'),
  stageBuddy: $('stage-buddy'),
  ringFill: $('ring-fill'),
  cue: $('cue'),
  meter: document.querySelector('.meter'),
  meterZone: $('meter-zone'),
  meterMarker: $('meter-marker'),
  success: $('overlay-success'),
  successStars: $('success-stars'),
  successWord: $('success-word'),
  confetti: $('confetti'),
  pause: $('overlay-pause'),
  resume: $('btn-resume'),
  finishedStars: $('finished-stars'),
  finishedMax: $('finished-max'),
  finishedMsg: $('finished-msg'),
  results: $('results'),
  again: $('btn-again'),
  home: $('btn-home'),
  micRetry: $('btn-mic-retry'),
  micHome: $('btn-mic-home'),
  sheet: $('sheet'),
  sheetDone: $('btn-sheet-done'),
  setPhones: $('set-phones'),
  setNames: $('set-names'),
  setDetails: $('set-details'),
  setDetailsHint: $('set-details-hint'),
  hear: $('btn-hear'),
  prompt: document.querySelector('.prompt'),
  tuneKey: $('tune-key'),
  tuneKeyName: $('tune-key-name'),
  tune: $('tune'),
  tuneLine: $('tune-line'),
  chips: $('chips'),
  details: $('details'),
  dTarget: $('d-target'),
  dYou: $('d-you'),
  dRaw: $('d-raw'),
  dDelta: $('d-delta'),
  dMic: $('d-mic'),
  dMicBar: $('d-mic-bar'),
};

// ---------- settings (persisted) ----------

const settings = {
  range: 'kid',
  difficulty: 'normal',
  headphones: false,
  showNames: true,
  mode: 'notes', // 'notes' | 'tunes'
  details: false, // grown-up details panel
};

// Saved settings from before part 2 have no mode/details: the defaults above apply.
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (saved.range in RANGES) settings.range = saved.range;
    if (saved.difficulty in TOLERANCE) settings.difficulty = saved.difficulty;
    if (typeof saved.headphones === 'boolean') settings.headphones = saved.headphones;
    if (typeof saved.showNames === 'boolean') settings.showNames = saved.showNames;
    if (MODES.includes(saved.mode)) settings.mode = saved.mode;
    if (typeof saved.details === 'boolean') settings.details = saved.details;
  } catch {
    /* private mode or bad JSON: defaults are fine */
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage blocked: settings just won't stick */
  }
}

// ---------- app state ----------

const state = {
  screen: 'welcome',
  game: null,
  tunes: null, // tune mode: the round from pickTunes (key names, degrees)
  mic: null, // { stop() } from startListening
  tone: null, // { stop(), done } from playNote / playPhrase
  toneToken: 0,
  toneBusy: false, // speaker tone is sounding (only matters without headphones)
  toneEndsBy: 0, // fallback in case tone.done never settles
  ignoreUntil: 0,
  busy: false, // success overlay or note change in progress
  paused: false, // page was hidden; waiting for a tap
  sheetOpen: false,
  successTimer: 0,
  // live pitch display
  cents: null, // latest raw cents (null = no pitch)
  shownCents: null, // smoothed for drawing
  lastPitchAt: 0,
  noteCheerUntil: 0, // tune mode: brief cheer after a note is passed
  frame: null, // latest mic frame, for the details panel
  rafId: 0,
};

const isTunes = () => !!state.game && state.game.mode === 'tunes';
const detailsOn = () => DEBUG || settings.details;

// ---------- buddy character ----------

function mountBuddies() {
  const tpl = $('buddy-tpl');
  document.querySelectorAll('.buddy-slot').forEach((slot) => {
    slot.append(tpl.content.cloneNode(true));
  });
}

function setMood(slot, mood) {
  if (slot.dataset.mood !== mood) slot.dataset.mood = mood;
}

// ---------- screens ----------

function show(name) {
  state.screen = name;
  for (const [key, section] of Object.entries(el.screens)) section.hidden = key !== name;
  window.scrollTo(0, 0);
}

function goHome() {
  stopEverything();
  state.game = null;
  state.tunes = null;
  syncWelcomeForm();
  show('welcome');
}

function stopEverything() {
  clearTimeout(state.successTimer);
  state.busy = false;
  state.paused = false;
  el.success.hidden = true;
  el.pause.hidden = true;
  closeSheet();
  stopTone();
  stopMic();
}

// ---------- mic ----------

const listen = DEMO ? createDemoListener(() => currentTarget()) : startListening;

async function ensureMic() {
  if (state.mic) return;
  state.mic = await listen(onFrame);
}

function stopMic() {
  if (!state.mic) return;
  try {
    state.mic.stop();
  } catch {
    /* already stopped */
  }
  state.mic = null;
}

function showMicProblem(err) {
  const code = err && err.code;
  el.screens.mic.dataset.kind = code === 'denied' || code === 'unsupported' ? code : 'error';
  if (!(code === 'denied' || code === 'unsupported')) console.warn('Tune Buddy mic error', err);
  stopEverything();
  show('mic');
}

// Must run inside a tap handler: unlocks audio (iOS) and asks for the mic.
async function startAudio() {
  try {
    await unlockAudio();
  } catch {
    /* sound may stay muted; the mic can still work */
  }
  await ensureMic();
}

// ---------- tone ----------

function stopTone() {
  state.toneToken += 1;
  state.toneBusy = false;
  state.ignoreUntil = 0;
  if (state.tone) {
    try {
      state.tone.stop();
    } catch {
      /* ignore */
    }
  }
  state.tone = null;
  stopAll();
  el.play.classList.remove('is-playing');
  el.hear.classList.remove('is-playing');
  lightChip(-1);
}

// Gate the mic while a (non-sustained) sound plays: until it is done, plus ECHO_GUARD_MS.
// `ms` is how long the sound should last; it bounds the gate if `done` never settles.
// Headphones mode needs no gate (hearingTone ignores these fields then).
function trackTone(handle, ms, { button = null, onDone = null } = {}) {
  const token = state.toneToken;
  const now = performance.now();
  state.tone = handle;
  state.toneBusy = true;
  state.toneEndsBy = now + ms + 800;
  state.ignoreUntil = now + ms + ECHO_GUARD_MS;
  if (button) button.classList.add('is-playing');
  Promise.resolve(handle && handle.done)
    .catch(() => {})
    .then(() => {
      if (token !== state.toneToken) return; // a newer sound took over
      state.toneBusy = false;
      state.ignoreUntil = performance.now() + ECHO_GUARD_MS;
      state.tone = null;
      if (button) button.classList.remove('is-playing');
      if (onDone) onDone();
      scheduleRender();
    });
  scheduleRender();
}

// Play the prompt: the note (single mode) or the whole tune (tune mode).
function playPrompt() {
  const game = state.game;
  if (!game) return;
  if (game.mode === 'tunes') {
    playTune();
    return;
  }
  const { midi } = game.current;
  if (midi == null) return;
  stopTone();
  const sustain = settings.headphones;
  state.cents = null; // forget pitch heard before the replay
  let handle;
  try {
    handle = playNote(midi, { duration: TONE_SECONDS, sustain });
  } catch (err) {
    console.warn('Tune Buddy could not play the note', err);
    return;
  }
  if (sustain) {
    state.tone = handle;
    el.play.classList.add('is-playing');
    return;
  }
  trackTone(handle, TONE_SECONDS * 1000, { button: el.play });
}

// Tune mode: play the whole tune, lighting each chip as its note starts. Never sustained.
function playTune() {
  const { notes } = state.game.current;
  if (!notes.length) return;
  stopTone();
  const token = state.toneToken;
  state.cents = null;
  let handle;
  try {
    handle = playPhrase(notes, {
      onNote: (i) => {
        if (token === state.toneToken) lightChip(i);
      },
    });
  } catch (err) {
    console.warn('Tune Buddy could not play the tune', err);
    return;
  }
  el.hear.classList.add('is-playing');
  trackTone(handle, notes.length * PHRASE_STEP_MS + RELEASE_MS, {
    button: el.play,
    onDone: () => {
      el.hear.classList.remove('is-playing');
      lightChip(-1);
    },
  });
}

// Tune mode: tap a chip to hear just that note.
function playChipNote(i) {
  const game = state.game;
  if (!game || state.busy || state.paused) return;
  const midi = game.current.notes[i];
  if (midi == null) return;
  stopTone();
  state.cents = null;
  let handle;
  try {
    handle = playNote(midi, { duration: CHIP_TONE_SECONDS });
  } catch (err) {
    console.warn('Tune Buddy could not play the note', err);
    return;
  }
  lightChip(i);
  trackTone(handle, CHIP_TONE_SECONDS * 1000 + RELEASE_MS, { onDone: () => lightChip(-1) });
}

function hearingTone(now) {
  if (settings.headphones) return false;
  return now < state.ignoreUntil || (state.toneBusy && now < state.toneEndsBy);
}

// ---------- game flow ----------

function newGame() {
  const range = RANGES[settings.range] || RANGES.kid;
  const toleranceCents = TOLERANCE[settings.difficulty] ?? TOLERANCE.normal;
  if (settings.mode === 'tunes') {
    state.tunes = pickTunes(TUNES_PER_GAME, { range });
    state.game = createGame({ tunes: state.tunes, noteHoldMs: NOTE_HOLD_MS, toleranceCents });
  } else {
    state.tunes = null;
    const notes = pickNotes(NOTES_PER_GAME, { range });
    state.game = createGame({ notes, holdMs: HOLD_MS, toleranceCents });
  }
  const tunes = isTunes();
  el.screens.sing.classList.toggle('is-tunes', tunes);
  el.prompt.hidden = tunes;
  el.tune.hidden = !tunes;
  el.tuneKey.hidden = !tunes || !settings.showNames;
  el.hear.hidden = !tunes;
  el.phones.hidden = tunes; // headphones stays in settings; tunes never sustain a note
  el.play.setAttribute('aria-label', tunes ? 'Hear the tune' : 'Hear it again');
  buildDots(state.game.length);
}

// Start the current item: a note (single mode) or a tune (tune mode).
function beginNote() {
  state.busy = false;
  state.cents = null;
  state.shownCents = null;
  state.lastPitchAt = 0;
  state.noteCheerUntil = 0;
  el.success.hidden = true;
  if (isTunes()) buildChips();
  renderPrompt();
  renderTop();
  playPrompt();
  // In headphones mode there is no echo to guard against: listen straight away.
  if (settings.headphones) state.game.listen(performance.now());
  scheduleRender();
}

// What the demo singer should aim at: { index, midi }, or null between notes.
function currentTarget() {
  const game = state.game;
  if (!game || state.screen !== 'sing' || state.busy) return null;
  const { index, midi } = game.current;
  return midi == null ? null : { index, midi };
}

function onFrame(frame) {
  const game = state.game;
  if (!game || state.screen !== 'sing') return;
  state.frame = frame;
  if (state.busy || state.paused || state.sheetOpen) {
    if (detailsOn()) scheduleRender();
    return;
  }
  const now = performance.now();
  if (hearingTone(now)) {
    scheduleRender();
    return;
  }
  const cur = game.current;
  if (cur.phase === 'ready') game.listen(now);
  if (cur.phase !== 'ready' && cur.phase !== 'listening') return;

  const cents = frame && frame.freq ? centsOff(frame.freq, cur.midi, { octaveFold: true }) : null;
  state.cents = cents;
  if (cents !== null) state.lastPitchAt = now;
  const after = game.update(frame, cents, now);
  if (after === 'note') onTuneNote(cur.noteIndex);
  else if (after.phase === 'success') onSuccess(after);
  scheduleRender();
}

// Tune mode: note `passed` was held long enough and the game moved on to the next one.
function onTuneNote(passed) {
  const midi = state.game.current.notes[passed];
  state.cents = null; // that pitch was for the old note
  state.shownCents = null;
  state.lastPitchAt = 0;
  state.noteCheerUntil = performance.now() + NOTE_CHEER_MS;
  renderPrompt();
  popChip(passed);
  stopTone();
  try {
    trackTone(playNote(midi, { duration: PING_SECONDS }), PING_SECONDS * 1000 + RELEASE_MS);
  } catch (err) {
    console.warn('Tune Buddy could not play the ping', err);
  }
}

function onSuccess(cur) {
  state.busy = true;
  stopTone();
  playChime('success');
  renderTop();
  if (isTunes()) {
    renderChips();
    popChip(cur.noteIndex);
  }
  showSuccess(cur.stars);
  state.successTimer = setTimeout(advance, SUCCESS_MS);
}

function advance() {
  const game = state.game;
  if (!game) return;
  el.success.hidden = true;
  const cur = game.next();
  if (cur.phase === 'finished') finish();
  else beginNote();
}

function skipNote() {
  const game = state.game;
  if (!game || state.busy) return;
  stopTone();
  game.skip();
  advance();
}

function finish() {
  state.busy = true;
  stopTone();
  stopMic(); // free the mic (and the iOS mic indicator) while on the results screen
  renderFinished();
  show('finished');
  playChime('finish');
}

async function startGame(button) {
  if (button) button.disabled = true;
  try {
    await startAudio();
  } catch (err) {
    if (button) button.disabled = false;
    showMicProblem(err);
    return;
  }
  if (button) button.disabled = false;
  newGame();
  show('sing');
  syncPhonesUi();
  beginNote();
}

// ---------- page visibility (iOS kills mic streams in the background) ----------

function onHidden() {
  if (state.screen !== 'sing' || !state.game) {
    stopTone();
    stopMic();
    return;
  }
  clearTimeout(state.successTimer);
  stopTone();
  stopMic();
  closeSheet();
  state.paused = true;
  el.pause.hidden = false;
}

function onVisible() {
  if (state.screen === 'sing' && state.paused) el.pause.hidden = false;
}

async function resumeFromPause() {
  el.resume.disabled = true;
  try {
    await startAudio();
  } catch (err) {
    el.resume.disabled = false;
    showMicProblem(err);
    return;
  }
  el.resume.disabled = false;
  state.paused = false;
  el.pause.hidden = true;
  const game = state.game;
  if (!game) return;
  const cur = game.current;
  if (cur.phase === 'success' || cur.phase === 'skipped') {
    advance(); // the pause interrupted the success overlay
    return;
  }
  // Same note again: replay it; progress is kept and the clock re-synced.
  state.busy = false;
  el.success.hidden = true;
  playPrompt();
  if (cur.phase === 'listening' || settings.headphones) game.listen(performance.now());
  scheduleRender();
}

// ---------- settings sheet ----------

function openSheet() {
  state.sheetOpen = true;
  syncSheet();
  el.sheet.hidden = false;
  el.sheetDone.focus({ preventScroll: true });
}

function closeSheet() {
  if (!state.sheetOpen) return;
  state.sheetOpen = false;
  el.sheet.hidden = true;
  // Re-sync the game clock so the time in settings does not count.
  const game = state.game;
  if (game && game.current.phase === 'listening') game.listen(performance.now());
  scheduleRender();
}

function syncSheet() {
  el.sheet.querySelectorAll('input[name="sheet-difficulty"]').forEach((input) => {
    input.checked = input.value === settings.difficulty;
  });
  el.setPhones.checked = settings.headphones;
  el.setNames.checked = settings.showNames;
  el.setDetails.checked = detailsOn();
  el.setDetails.disabled = DEBUG;
  el.setDetailsHint.textContent = DEBUG
    ? 'On because the address has ?debug'
    : 'Target, pitch in Hz, cents and mic level';
}

function setDetails(on) {
  settings.details = on;
  saveSettings();
  syncDetailsUi();
  scheduleRender();
}

function syncDetailsUi() {
  el.details.hidden = !detailsOn();
}

function setDifficulty(value) {
  if (!(value in TOLERANCE)) return;
  settings.difficulty = value;
  saveSettings();
  if (state.game) state.game.setTolerance(TOLERANCE[value]);
  syncWelcomeForm();
  scheduleRender();
}

function setHeadphones(on) {
  settings.headphones = on;
  saveSettings();
  syncPhonesUi();
  if (state.screen !== 'sing' || !state.game || state.busy || state.paused) return;
  const cur = state.game.current;
  if (cur.phase !== 'ready' && cur.phase !== 'listening') return;
  if (isTunes()) {
    // Tunes never sustain a note: headphones only decides whether the mic is gated.
    // A tune or note already playing keeps its gate (trackTone always sets it).
    if (on) state.game.listen(performance.now());
    else if (!state.toneBusy) state.ignoreUntil = performance.now() + ECHO_GUARD_MS;
  } else if (on) {
    playPrompt(); // keep the note going while they sing
    state.game.listen(performance.now());
  } else {
    stopTone();
    state.ignoreUntil = performance.now() + ECHO_GUARD_MS; // let the speaker tail die away
  }
  scheduleRender();
}

function syncPhonesUi() {
  el.phones.setAttribute('aria-pressed', String(settings.headphones));
  el.setPhones.checked = settings.headphones;
}

function syncWelcomeForm() {
  document.querySelectorAll('#welcome-form input[name="range"]').forEach((input) => {
    input.checked = input.value === settings.range;
  });
  document.querySelectorAll('#welcome-form input[name="difficulty"]').forEach((input) => {
    input.checked = input.value === settings.difficulty;
  });
  document.querySelectorAll('#welcome-form input[name="mode"]').forEach((input) => {
    input.checked = input.value === settings.mode;
  });
}

// ---------- rendering ----------

// At most one render per animation frame. The success overlay owns the stage while busy.
function scheduleRender() {
  if (state.rafId) return;
  state.rafId = requestAnimationFrame(() => {
    state.rafId = 0;
    if (state.screen !== 'sing') return;
    if (!state.busy) renderSing();
    renderDetails();
  });
}

function letterOf(midi) {
  return NOTE_NAMES[((midi % 12) + 12) % 12];
}

const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

// Letter name spelled for the key: flats in F and the flat keys, sharps otherwise.
function spellIn(midi, key) {
  const flats = key === 'F' || /^[A-G][♭b]/.test(key || '');
  return (flats ? FLAT_NAMES : SHARP_NAMES)[((midi % 12) + 12) % 12];
}

// "E♭" -> ['E', <span class="acc">♭</span>], so the sign renders small, upright and tight
// against the letter instead of as a wide italic serif glyph.
function letterNodes(letter) {
  if (letter.length < 2) return [letter];
  const acc = document.createElement('span');
  acc.className = 'acc';
  acc.textContent = letter.slice(1);
  return [letter[0], acc];
}

function currentTune() {
  const game = state.game;
  return game && state.tunes ? state.tunes[game.current.index] || null : null;
}

function renderPrompt() {
  if (isTunes()) {
    renderTunePrompt();
    return;
  }
  const midi = state.game.current.midi;
  const letter = letterOf(midi);
  const solfege = SOLFEGE[letter];
  const prompt = el.promptNote.parentElement;
  if (settings.showNames) {
    el.promptNote.textContent = letter.replace('#', '♯');
    el.promptSolfege.textContent = solfege || '';
    el.promptSolfege.hidden = !solfege;
    prompt.classList.remove('is-nameless');
  } else {
    el.promptNote.textContent = 'this!';
    el.promptSolfege.hidden = true;
    prompt.classList.add('is-nameless');
  }
}

// ---------- tune mode: key label, "note 2 of 4" line and note chips ----------

function renderTunePrompt() {
  const tune = currentTune();
  if (!tune) return;
  const cur = state.game.current;
  const count = cur.notes.length;
  el.tuneKey.hidden = !settings.showNames;
  el.tuneKeyName.textContent = tune.keyName;
  el.tuneLine.textContent = `Sing the tune · note ${Math.min(cur.noteIndex + 1, count)} of ${count}`;
  renderChips();
}

function buildChips() {
  const { notes } = state.game.current;
  const items = notes.map((_, i) => {
    const li = document.createElement('li');
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    const name = document.createElement('span');
    name.className = 'chip-name';
    const tick = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    tick.setAttribute('viewBox', '0 0 24 24');
    tick.setAttribute('class', 'chip-tick');
    tick.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M5 12.5l4.5 4.5L19 7.5');
    tick.append(path);
    chip.append(name, tick);
    chip.addEventListener('click', () => playChipNote(i));
    li.append(chip);
    return li;
  });
  el.chips.replaceChildren(...items);
}

function renderChips() {
  const tune = currentTune();
  if (!tune) return;
  const cur = state.game.current;
  const allDone = cur.phase === 'success';
  [...el.chips.children].forEach((li, i) => {
    const chip = li.firstElementChild;
    const midi = cur.notes[i];
    const letter = spellIn(midi, tune.keyName);
    const degree = tune.degrees ? tune.degrees[i] : undefined;
    const solfege = degree == null ? '' : solfegeFor(degree);
    const done = allDone || i < cur.noteIndex;
    const current = !allDone && cur.phase !== 'skipped' && i === cur.noteIndex;
    chip.classList.toggle('is-done', done);
    chip.classList.toggle('is-current', current);
    chip.classList.toggle('is-solfege', !settings.showNames);
    chip.firstElementChild.replaceChildren(...(settings.showNames ? letterNodes(letter) : [solfege || '♪']));
    const said = settings.showNames ? letter.replace('♯', ' sharp').replace('♭', ' flat') : solfege;
    chip.setAttribute(
      'aria-label',
      `Note ${i + 1}${said ? `, ${said}` : ''}${done ? ', done' : current ? ', sing this one' : ''}. Tap to hear it.`,
    );
  });
}

// Light the chip whose note is sounding (-1 = none).
function lightChip(index) {
  [...el.chips.children].forEach((li, i) => li.firstElementChild.classList.toggle('is-lit', i === index));
}

function popChip(index) {
  const li = el.chips.children[index];
  if (!li) return;
  const chip = li.firstElementChild;
  chip.classList.remove('is-pop');
  void chip.offsetWidth; // restart the animation
  chip.classList.add('is-pop');
  setTimeout(() => chip.classList.remove('is-pop'), CHIP_POP_MS);
}

// ---------- grown-up details panel ----------

function hz(freq) {
  return `${freq.toFixed(1)} Hz`;
}

function signedCents(cents) {
  const r = Math.round(cents);
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)}¢`;
}

// rms to a 0..100 level on a 60 dB scale (rms 0.001 -> 0, 0.01 -> 33, 0.1 -> 67, 1 -> 100).
function micLevel(rms) {
  if (!(rms > 0)) return 0;
  return Math.round(clamp(((20 * Math.log10(rms) + 60) / 60) * 100, 0, 100));
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

// Note name with octave, spelled for the tune's key in tune mode (e.g. "E♭4").
function targetName(midi) {
  const tune = currentTune();
  if (!tune) return noteName(midi).replace('#', '♯');
  return `${spellIn(midi, tune.keyName)}${Math.floor(midi / 12) - 1}`;
}

function renderDetails() {
  if (!detailsOn() || !state.game) return;
  const midi = state.game.current.midi;
  const frame = state.frame || {};
  const freq = Number.isFinite(frame.freq) && frame.freq > 0 ? frame.freq : null;
  const raw = Number.isFinite(frame.rawFreq) && frame.rawFreq > 0 ? frame.rawFreq : null;
  setText(el.dTarget, midi == null ? '—' : `${targetName(midi)} · ${hz(midiToFreq(midi))}`);
  setText(el.dYou, freq === null ? 'silent' : hz(freq));
  setText(el.dRaw, raw === null ? '—' : hz(raw));
  setText(el.dDelta, freq === null || midi == null ? '—' : signedCents(centsOff(freq, midi, { octaveFold: true })));
  const level = micLevel(frame.rms);
  setText(el.dMic, String(level));
  el.dMicBar.style.transform = `scaleX(${(level / 100).toFixed(3)})`;
}

function buildDots(count) {
  el.dots.replaceChildren(...Array.from({ length: count }, () => document.createElement('li')));
}

function renderTop() {
  const game = state.game;
  if (!game) return;
  const { index } = game.current;
  const results = game.results;
  [...el.dots.children].forEach((dot, i) => {
    const r = results[i];
    dot.className = r ? `is-${r.stars}` : i === index ? 'is-current' : '';
  });
  el.count.textContent = `${Math.min(index + 1, game.length)}/${game.length}`;
  el.starTotal.textContent = String(game.totalStars);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function renderSing() {
  const game = state.game;
  if (!game) return;
  const now = performance.now();
  const cur = game.current;
  const tol = game.toleranceCents;

  // Smooth the drawn position; the in-tune decision uses the raw value like the game does.
  const fresh = state.cents !== null;
  const recent = now - state.lastPitchAt < SILENT_AFTER_MS;
  if (fresh) {
    const target = clamp(state.cents, -150, 150);
    state.shownCents = state.shownCents === null ? target : state.shownCents + (target - state.shownCents) * 0.4;
  } else if (!recent) {
    state.shownCents = null;
  }

  let mood;
  let stage;
  let cue;
  let far = false;
  const cheering = now < state.noteCheerUntil; // tune mode: a note was just passed
  if (cheering) {
    stage = 'good';
    mood = 'happy';
    cue = 'Yes! Next note!';
  } else if (hearingTone(now)) {
    stage = 'listen';
    mood = 'listen';
    cue = 'Listen…';
  } else if (!recent || state.shownCents === null) {
    stage = 'silent';
    mood = 'sleepy';
    cue =
      cur.progress > 0 ? 'Keep going! Sing “la”' :
      cur.noteIndex > 0 ? 'Next note! Sing “la”' :
      'Your turn! Sing “la”';
  } else {
    const c = fresh ? state.cents : state.shownCents;
    if (Math.abs(c) <= tol) {
      stage = 'good';
      mood = 'happy';
      cue = 'Yes! Hold it!';
    } else if (c < 0) {
      stage = 'low';
      mood = 'oo';
      far = c < -100;
      cue = far ? 'Higher!' : 'A little higher!';
    } else {
      stage = 'high';
      mood = 'oo';
      far = c > 100;
      cue = far ? 'Lower!' : 'A little lower!';
    }
  }

  if (el.stage.dataset.state !== stage) el.stage.dataset.state = stage;
  if (el.cue.dataset.state !== stage) el.cue.dataset.state = stage;
  if (el.cue.textContent !== cue) el.cue.textContent = cue;
  el.stage.classList.toggle('is-far', far);
  setMood(el.stageBuddy, mood);

  // Buddy height follows pitch: flat sits lower, sharp sits higher.
  const shown = state.shownCents;
  const size = el.buddyMove.offsetWidth || 200;
  const y = shown === null ? 0 : -clamp(shown / 100, -1, 1) * size * BUDDY_TRAVEL;
  const progress = cheering ? 1 : cur.progress;
  const scale = stage === 'good' ? 1.08 + progress * 0.07 : 1;
  el.buddyMove.style.transform = `translateY(${y.toFixed(1)}px) scale(${scale.toFixed(3)})`;

  // Hold ring.
  el.stage.classList.toggle('has-progress', progress > 0 || stage === 'good');
  el.ringFill.style.strokeDashoffset = String(100 - progress * 100);

  // Cents meter: -100..+100, in-tune zone = tolerance.
  const zone = clamp(tol, 1, 100);
  el.meterZone.style.left = `${50 - zone / 2}%`;
  el.meterZone.style.width = `${zone}%`;
  const track = el.meterMarker.parentElement.clientWidth || 300;
  const mx = shown === null ? 0 : (clamp(shown, -100, 100) / 200) * track;
  el.meterMarker.style.setProperty('--mx', `${mx.toFixed(1)}px`);
  el.meter.classList.toggle('is-idle', shown === null);
  el.meter.classList.toggle('is-good', stage === 'good');

  // Keep animating while the tone plays so the "listen" state ends on time without new frames.
  if (cheering || stage === 'listen' || (shown !== null && !fresh)) scheduleRender();
}

function starSvg(earned) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `star ${earned ? 'is-earned' : 'is-empty'}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', STAR_PATH);
  svg.append(path);
  return svg;
}

function showSuccess(stars) {
  el.successStars.replaceChildren(...[1, 2, 3].map((n) => starSvg(n <= stars)));
  el.successStars.setAttribute('aria-label', `${stars} of 3 stars`);
  el.successWord.textContent = ['Yay!', 'Good job!', 'Great!', 'Perfect!'][stars] || 'Yay!';
  setMood(el.stageBuddy, 'happy');
  el.stage.dataset.state = 'good';
  el.cue.dataset.state = 'good';
  el.cue.textContent = 'You got it!';
  el.ringFill.style.strokeDashoffset = '0';
  el.success.hidden = false;
  burstConfetti();
}

function burstConfetti() {
  el.confetti.replaceChildren();
  if (reducedMotion.matches) return;
  const bits = [];
  for (let i = 0; i < 28; i += 1) {
    const bit = document.createElement('i');
    const angle = Math.random() * Math.PI * 2;
    const dist = 120 + Math.random() * 160;
    bit.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    bit.style.setProperty('--dy', `${Math.sin(angle) * dist - 40}px`);
    bit.style.setProperty('--rot', `${Math.round(Math.random() * 720 - 360)}deg`);
    bit.style.setProperty('--c', CONFETTI_COLOURS[i % CONFETTI_COLOURS.length]);
    bit.style.animationDelay = `${Math.random() * 120}ms`;
    if (i % 3 === 0) bit.className = 'is-dot';
    bits.push(bit);
  }
  el.confetti.append(...bits);
}

function renderFinished() {
  const game = state.game;
  const total = game.totalStars;
  const max = game.maxStars;
  el.finishedStars.textContent = String(total);
  el.finishedMax.textContent = String(max);
  const ratio = total / max;
  el.finishedMsg.textContent =
    ratio >= 0.9 ? 'Wow, superstar singer!' :
    ratio >= 0.6 ? 'Super singing! Your ears are amazing.' :
    ratio >= 0.3 ? 'Nice work! Every song makes you better.' :
    'Great try! Let’s sing again!';

  const tunes = game.mode === 'tunes';
  el.results.classList.toggle('is-tunes', tunes);
  if (tunes) {
    el.results.replaceChildren(...game.results.map((r, i) => tuneResultRow(r, state.tunes && state.tunes[i])));
    return;
  }
  const rows = game.results.map(({ midi, stars }) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'res-note';
    name.textContent = noteName(midi).replace('#', '♯');
    const solfege = SOLFEGE[letterOf(midi)];
    if (solfege) {
      const small = document.createElement('small');
      small.textContent = solfege;
      name.append(small);
    }
    const starsBox = document.createElement('span');
    starsBox.className = 'res-stars';
    starsBox.setAttribute('aria-label', stars ? `${stars} stars` : 'skipped');
    starsBox.append(...[1, 2, 3].map((n) => starSvg(n <= stars)));
    li.append(name, starsBox);
    return li;
  });
  el.results.replaceChildren(...rows);
}

function resultStars(stars) {
  const starsBox = document.createElement('span');
  starsBox.className = 'res-stars';
  starsBox.setAttribute('aria-label', stars ? `${stars} stars` : 'skipped');
  starsBox.append(...[1, 2, 3].map((n) => starSvg(n <= stars)));
  return starsBox;
}

// One finished-screen row per tune: key, the notes as letters and solfège, stars.
function tuneResultRow({ notes, stars }, tune) {
  const key = tune ? tune.keyName : '';
  const li = document.createElement('li');
  const info = document.createElement('span');
  info.className = 'res-tune';
  if (key) {
    const keyTag = document.createElement('span');
    keyTag.className = 'res-key';
    keyTag.textContent = `in ${key}`;
    info.append(keyTag);
  }
  const letters = document.createElement('span');
  letters.className = 'res-notes';
  notes.forEach((midi, i) => letters.append(...(i ? [' '] : []), ...letterNodes(spellIn(midi, key))));
  info.append(letters);
  if (tune && tune.degrees) {
    const small = document.createElement('small');
    small.textContent = tune.degrees.map((d) => solfegeFor(d)).join(' ');
    info.append(small);
  }
  li.append(info, resultStars(stars));
  return li;
}

// ---------- demo mode (?demo): a pretend child instead of the mic ----------

// Simulates a child who waits for the note, starts a few semitones off (above or below),
// slides towards the target with a little wobble and the odd dropout, then holds it.
// It follows game.current.midi, so in tune mode it moves on note by note: when the target
// changes straight from one note to the next, it pauses briefly and slides from where it was.
function createDemoListener(getTarget) {
  return async function demoListen(onFrameCb) {
    let midi = null;
    let item = -1;
    let pitch = 0;
    let startedAt = 0;
    let waitMs = 0;
    const id = setInterval(() => {
      const now = performance.now();
      const goal = getTarget();
      if (goal == null) {
        midi = null;
        return;
      }
      const target = goal.midi;
      if (target !== midi || goal.index !== item) {
        const nextInTune = midi != null && goal.index === item; // same tune, next note
        midi = target;
        item = goal.index;
        if (!nextInTune) pitch = target + (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 2);
        waitMs = nextInTune ? 500 : 2300;
        startedAt = now;
      }
      const age = now - startedAt;
      if (age < waitMs) {
        onFrameCb({ freq: null, rawFreq: null, clarity: 0, rms: 0.002, time: now });
        return;
      }
      pitch += (midi - pitch) * 0.035;
      const wobble = Math.sin(now / 170) * 0.12 + (Math.random() - 0.5) * 0.08;
      const dropout = Math.random() < 0.04;
      onFrameCb({
        freq: dropout ? null : midiToFreq(pitch + wobble),
        rawFreq: dropout ? null : midiToFreq(pitch + wobble + (Math.random() - 0.5) * 0.3),
        clarity: dropout ? 0.5 : 0.95,
        rms: 0.05,
        time: now,
      });
    }, 33);
    return { stop: () => clearInterval(id) };
  };
}

// ---------- wiring ----------

function wire() {
  document.querySelectorAll('#welcome-form input').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.name === 'range' && input.value in RANGES) settings.range = input.value;
      if (input.name === 'difficulty') settings.difficulty = input.value;
      if (input.name === 'mode' && MODES.includes(input.value)) settings.mode = input.value;
      saveSettings();
    });
  });

  el.start.addEventListener('click', () => startGame(el.start));
  el.close.addEventListener('click', goHome);
  el.gear.addEventListener('click', openSheet);
  el.play.addEventListener('click', () => {
    if (!state.game || state.busy) return;
    playPrompt();
  });
  el.hear.addEventListener('click', () => {
    if (!state.game || state.busy) return;
    playPrompt();
  });
  el.skip.addEventListener('click', skipNote);
  el.phones.addEventListener('click', () => setHeadphones(!settings.headphones));

  el.again.addEventListener('click', () => startGame(el.again));
  el.home.addEventListener('click', goHome);
  el.micRetry.addEventListener('click', () => startGame(el.micRetry));
  el.micHome.addEventListener('click', goHome);
  el.resume.addEventListener('click', resumeFromPause);

  el.sheet.addEventListener('click', (e) => {
    if (e.target === el.sheet) closeSheet();
  });
  el.sheetDone.addEventListener('click', closeSheet);
  el.sheet.querySelectorAll('input[name="sheet-difficulty"]').forEach((input) => {
    input.addEventListener('change', () => setDifficulty(input.value));
  });
  el.setPhones.addEventListener('change', () => setHeadphones(el.setPhones.checked));
  el.setNames.addEventListener('change', () => {
    settings.showNames = el.setNames.checked;
    saveSettings();
    if (state.game && state.screen === 'sing') renderPrompt();
  });
  el.setDetails.addEventListener('change', () => {
    if (!DEBUG) setDetails(el.setDetails.checked);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.sheetOpen) closeSheet();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onHidden();
    else onVisible();
  });
  window.addEventListener('pagehide', onHidden);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);
  if (local && params.has('nosw')) return;
  const register = () =>
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support is a bonus; the app works without it */
    });
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

loadSettings();
mountBuddies();
syncWelcomeForm();
syncPhonesUi();
syncDetailsUi();
wire();
registerServiceWorker();
show('welcome');
