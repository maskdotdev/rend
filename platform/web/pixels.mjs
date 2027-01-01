// Runs a session in a canvas. The rules, the interface and drawing belong to
// the Blood module. This file owns its memory, the 60 Hz clock, input, sound and the local save. Words and buttons
// over the picture come from overlay.mjs and sounds made from events from event-sound.mjs, for a game that asks for
// them. playtest.mjs sends runs to ./rend share. The bundler drops whatever a page never uses.
//
// The data block contains a bare zlib stream for Wasm, then a 4-byte raw length
// followed by a zlib stream for any art, then one for any recorded sounds. Only a saved replay adds a separate tape.
//
// Options, in the query or the hash: seed=N, demo, test. Seeded and test sessions are reproducible,
// so they neither read nor write the save. A demo starts from an empty profile and keeps nothing.
const project = @PROJECT@;
const packedLength = Number("@LENGTH@"), codeLength = Number("@CODE@"), imagesLength = Number("@IMAGES@");
const recording = "@TAPE@";

const { title, width: WIDTH, height: HEIGHT, words: WORDS, span: SPAN, history: HISTORY = 0, bindings, controls, audio: sound } = project;
const { primary, secondary, point: POINT, blur: BLUR, confirm, left, right, up, down: below } = controls;
const AWAY = @AWAY@ && controls.away;
const PIXELS = WIDTH * HEIGHT, WALL = project.backdrop ? PIXELS : @VARIANTS@ ? 1 : 0, OUTPUTS = 16;
const ART_LIMIT = 64 * 1024 * 1024, MAX_VOICES = 16;
const SAVE_KEY = project.save?.web;

// What the game reports after every tick. The rest of its output is private.
const FLAGS = 0, KEYS = 1, PROFILE = 2, CUES = 3, VISIBLE = 4, ROUTE = 5, HELD = 6;
const RECORD = 1, SAVE = 2, RELEASE = 4, DIRTY = 8, SMOOTH = 16, MUTED = 64, RESTART = 128, REMATCH = 256;
const DISPOSABLE = 512, WAIT = 1024, CANCEL = 2048, BACKGROUND = 8192, WON = 16384, LOST = 32768;
const SEEDED = 0, LIVE = 1, DEMO = 2, REPLAY = 3; // what a session may do, fixed when it opens
const PLAYER = 0, SPECTATOR = 1, RECORDING = 2; // where the inputs of a tick come from
const MOUSE = 0, TOUCH = 1, PAD = 2; // rend_route
const FULLSCREEN = 1, PANEL = 3, STICK = 0xffffffff; // its answers

const TAPS = 1, PACE = 2, HEARD = 2; // rend.pacing keeps the clock and the presses no tick has seen, then come events
const SMOOTH_BELOW = 15; // ms between frames, slower displays show whole ticks
const SHARPEST = 1920; // pixels on the longer side of a picture that a GPU draws
const PAD_DEAD = 0.45, PAD_BUTTONS = 0xfff; // every button except the directional pad

const canvas = document.getElementById("game");
const decoder = @VARIANTS@ && document.getElementById("decoder");
const failure = document.getElementById("failure");
const app = document.getElementById("app");
// The element takes input and has a place on the page. The surface has pixels. In Chrome on Android they are two things.
const display = @QUADS@ ? followDisplay(canvas) : null, surface = @QUADS@ ? display.surface : canvas;

const query = new URLSearchParams(location.search), hash = new URLSearchParams(location.hash.slice(1));
const option = (name) => query.get(name) ?? hash.get(name);
const seedText = option("seed") ?? "";
const seeded = /^\d+$/.test(seedText) && Number(seedText) <= 0xffffffff;
let seed = seeded ? Number(seedText) : crypto.getRandomValues(new Uint32Array(1))[0];
const testing = option("test") !== null;
let demo = !@PLAYTEST@ && !!project.demo && (option("demo") !== null || "@DEMO@" === "1");
const persistent = !!SAVE_KEY && !seeded && !testing && !demo && !recording && !(@BOUNDED@ && @PLAYTEST@);
let watch, capture, played = 0;
let exhausted = false;
const navigatorKeys = new Set(["KeyF", "KeyV", ...(@SOUNDS@ || @MUSIC@ ? ["KeyM"] : []), ...(@TYPED@ && !@CONTINUOUS@ ? ["Escape"] : [])]);

// Memory

let context, game, presenter, hints, screenPad, ear, music, vibration, settings, witness, stopwatch;
let reader, readerAt, deferred, pictures, pieces, deskAt, library, libraryAt;
let form, formAt;
const wheel = @WHEEL@ ? trackWheel() : null;
const fingers = @FINGERS@ ? trackFingers(project) : null;
const codec = @CODEC@ ? createCodec(project.messages.codec, () => failure.hidden ? game : null, look, fail) : null;
const server = @SERVER@ ? createServer(project, @ADAPTER@, fail, () => ask("rend_facts", runAt, SPAN, historyAt, HISTORY)) : null;
const messages = @MESSAGES@ ? createMessages(project.messages, @SERVER@ ? server.connect : @ADAPTER@, fail) : null;
let runAt, historyAt, previousAt, outAt, paceAt, wallAt, pixelsAt, artAt, artWords = 0;
let session; // the pointer and length of each array a tick works on. A world counts SPAN elements
let axesAt, axes, axesNews; // the controllers and a message, as engine/src/axes.blood keeps them for a host
const apart = @KEYBOARD@ && project.keyboard;
// Of the history only this much is for messages, so that no batch reaches the two words that say how the keys are.
const BATCH = @KEYBOARD@ && HISTORY - 32 - 2 - (project.messages.server?.part ?? 0) - (project.pictures?.places ?? 0);
let boardAt, board, boardNews; // the keys in a word of their own, as engine/src/keyboard.blood keeps them for a host
let reelAt, reelWords; // where the game writes the newest piece of a recording in pieces
let buffer, run, out, pace, events, picture, shaderHint; // the game's memory and our views of it
let flags = 0; // those of the last tick, drawing has its own
let screen = 0; // names what the player is looking at, for hit testing
let packed = 0; // the same for the last list, which may still wait for its shader

function allocate(words) {
  const at = game.blood_alloc(words * 4, 16) >>> 0;
  if (at === 0 || at % 16 !== 0) throw new Error(`could not allocate ${words * 4} bytes`);
  return at;
}

// Growing memory detaches every earlier view, so look again after each call.
function look() {
  if (game.memory.buffer === buffer) return;
  buffer = game.memory.buffer;
  if (@SCREEN@) stage.bind(buffer, historyAt);
  if (@FINGERS@) fingers.bind(buffer, historyAt);
  if (@PICTURES@) pictures.bind(buffer, historyAt);
  if (@PIECES@) pieces.bind(buffer, deskAt);
  if (@LIBRARY@) library.bind(buffer, libraryAt);
  if (@MESSAGES@) messages.bind(buffer, historyAt, @KEYBOARD@ ? BATCH : HISTORY - 32 - (@PICTURES@ ? project.pictures.places : 0));
  if (@SERVER@) server.bind(buffer, historyAt);
  run = new Uint32Array(buffer, runAt, WORDS);
  out = new Uint32Array(buffer, outAt, OUTPUTS);
  if (@VARIANTS@) shaderHint = new Uint32Array(buffer, wallAt, 1);
  pace = new Uint32Array(buffer, paceAt, PACE);
  if (@AXES@) axes = new Uint32Array(buffer, axesAt, 9), axesNews = axes.subarray(5);
  if (@KEYBOARD@) board = new Uint32Array(buffer, boardAt, 5), boardNews = board.subarray(2);
  if (@SOUNDS@ || @VIBRATION@) events = new Uint8Array(buffer, paceAt + PACE * 4, HEARD * 4);
  picture = @PACKETS@ ? new Uint32Array(buffer, pixelsAt, @FRAME@) : new ImageData(new Uint8ClampedArray(buffer, pixelsAt, PIXELS * 4), WIDTH, HEIGHT);
}

// A capture keeps just this picture, leaving out the tail of any earlier one.
function packets() {
  return picture.slice(0, 40 + (@QUADS@ ? 8 * (picture[32] + picture[33]) + 4 * picture[38] : 12 * picture[32]));
}

function ask(name, ...values) {
  const result = game[name](...values) >>> 0;
  look();
  return result;
}

function call(name, ...values) {
  const status = ask(name, ...values);
  if (@QUADS@ && status !== 1 && name === "rend_draw") {
    const why = project.drawErrors[picture[2]];
    if (why) throw Error(why);
  }
  if (@SERVER@ && status !== 1 && name === "rend_advance") {
    const why = project.askErrors[server.lost()];
    if (why) throw Error(why);
  }
  if (status !== 1) throw new Error(`${name} returned ${status}`);
}

const route = (kind, x, y = 0) => ask("rend_route", screen, kind, x, y);
const stage = { width: WIDTH, height: HEIGHT, route, locate };

function decode(text) {
  const binary = atob(text), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Streams the art straight into the game's memory, which must not grow until this settles.
async function unpackArt(packed) {
  const size = packed.length > 4 ? new DataView(packed.buffer, packed.byteOffset).getUint32(0, true) : 0;
  if (size === 0 || size > ART_LIMIT || size % 4 !== 0) throw new Error("invalid art size");
  artWords = size / 4;
  artAt = allocate(artWords);
  await inflate(packed.subarray(4), new Uint8Array(game.memory.buffer, artAt, size));
}

// Save

function load() {
  if (!persistent) return 0;
  try {
    const profile = Number(localStorage.getItem(SAVE_KEY));
    return Number.isInteger(profile) && profile >= 0 && profile <= 0xffffffff ? profile : 0;
  } catch { return 0; } // storage may be blocked, for example on file://
}

let checkpoints, opening;
let saved = @SAVES@ ? load() : 0;

// A blocked write leaves the old value, so the next change tries again.
function save() {
  const profile = out[PROFILE];
  if (!persistent || profile === saved) return;
  try {
    localStorage.setItem(SAVE_KEY, String(profile));
    saved = profile;
  } catch { /* play on without a save */ }
}

// Sound

let audio = null, volume, sounds = [], voices = 0;

function readSound(index) {
  const art = new Uint32Array(game.memory.buffer, artAt, artWords);
  const offset = art[sound.table + 2 * index], count = art[sound.table + 1 + 2 * index];
  if (!count || offset + Math.ceil(count / 2) > artWords) return null;
  const samples = new Int16Array(art.buffer, artAt + offset * 4, count);
  const clip = audio.createBuffer(1, count, sound.rate);
  const output = clip.getChannelData(0);
  for (let i = 0; i < count; i++) output[i] = samples[i] / 32768;
  return clip;
}

// Browsers only start sound from a gesture. A device without sound must not stop the game.
function unlock() {
  if (!sound) return;
  try {
    if (!audio) {
      audio = new (window.AudioContext ?? window.webkitAudioContext)();
      volume = audio.createGain();
      volume.gain.value = 0.6;
      volume.connect(audio.destination);
      sounds = Array.from({ length: sound.count }, (_, index) => readSound(index));
    }
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch { audio = null; }
}

function play(cues, delay) {
  if (!cues || !audio || flags & MUTED) return;
  for (let i = 0; i < sound.count; i++) {
    if (!(cues >> i & 1) || !sounds[i] || voices >= MAX_VOICES) continue;
    const source = audio.createBufferSource();
    source.buffer = sounds[i];
    source.connect(volume);
    source.onended = () => { voices--; };
    source.start(audio.currentTime + delay);
    voices++;
  }
}

// Input

const down = new Set(); // held key codes
const otherShift = @SHIFT@ && { ShiftLeft: "ShiftRight", ShiftRight: "ShiftLeft" };
const contacts = new Map(); // fingers on the stick or a button, by pointer id
let px = 0, py = 0, buttons = 0, pressing = false;
let away = true; // nothing is known to point at px and py
let iconPressed = 0, focused = true;
let padKeys = 0, padLock = PAD_BUTTONS; // locked buttons do nothing until released

// Forgets presses made for another screen, so that a menu click never becomes an action.
function release(leaving = false) {
  contacts.clear();
  if (@READER@) deferred = null;
  if (@BUTTONS@) { screenPad?.clear(true); padded = 0; }
  pressing = false;
  ask("rend_cancel", BLUR, leaving, paceAt, PACE);
  if (@KEYBOARD@) ask("rend_cancel", 0, 0, boardAt, 5);
  padLock = PAD_BUTTONS;
}

function interrupt() {
  if (@FINGERS@) fingers.interrupt();
  if (@WHEEL@) wheel.reset();
  if (@VIBRATION@) vibration?.stop();
  if (@MUSIC@) music?.pause();
  down.clear();
  release(!demo && !watch && flags & CANCEL);
  if (@TYPED@ && !@CONTINUOUS@ && !demo && !watch && !BLUR) rest();
  last = -1;
}

// A typed world has no pause of its own. Its session waits for the next press.
function rest() {
  if (@FINGERS@) fingers.interrupt();
  if (@WHEEL@) wheel.reset();
  if (@VIBRATION@) vibration?.stop();
  if (@MUSIC@) music?.pause();
  ask("rend_rest", outAt, OUTPUTS);
  accept();
  if (@MESSAGES@) reportRest();
}

// The buttons over the picture, after every change.
let padded = 0;
function press(keys) {
  const fresh = keys & ~padded;
  if ((watch || demo) && fresh) { takeOver(); keys = 0; } // taking over lets go of everything, so this press is a tap
  padded = keys;
  pace[TAPS] |= fresh;
}

// Eight directions, or 0 inside the dead zone.
function heading(x, y, dead) {
  if (Math.hypot(x, y) < dead) return 0;
  const across = Math.abs(y) * Math.SQRT2 - Math.abs(y), along = Math.abs(x) * Math.SQRT2 - Math.abs(x);
  return (x < -across ? left : x > across ? right : 0) | (y < -along ? up : y > along ? below : 0);
}

function readPads() {
  if (@AXES@) axes.fill(0, 0, 3);
  if (!project.pad || !focused || ((demo || watch) && !@TYPED@)) return 0;
  let pads, pressed = 0, keys = 0;
  try { pads = navigator.getGamepads?.(); } catch { return 0; }
  if (!pads) return 0;
  // Whoever types does not steer.
  const steers = @AXES@ && !(@TYPING@ && document.activeElement?.closest("#fields"));
  for (const pad of pads) {
    if (!pad?.connected || pad.mapping !== "standard") continue;
    // None of these calls allocates, so no view is lost. WebAssembly takes anything that is no number as 0.
    if (@AXES@ && steers) {
      const [a, b, c, d] = pad.axes, { 6: left, 7: right } = pad.buttons, full = 32767;
      game.rend_axes_pad(a * full, b * full, c * full, d * full, left?.value * full, right?.value * full, axesAt, 9);
    }
    for (let i = 0; i < 16; i++) if (pad.buttons[i]?.pressed) {
      pressed |= 1 << i;
      if (@VIBRATION@ && !(padLock & (1 << i))) vibration.device(pad);
    }
    const steer = heading(pad.axes[0], pad.axes[1], PAD_DEAD);
    if (@VIBRATION@ && steer) vibration.device(pad);
    keys |= steer;
  }
  padLock &= pressed;
  pressed &= ~padLock;
  for (let i = 0; pressed >> i; i++) if (pressed >> i & 1) keys |= stage.route(PAD, i);
  if (@TYPED@ && (demo || watch)) {
    if (keys) takeOver();
    return 0;
  }
  return keys;
}

function nextKeys() {
  let held = padKeys | (pressing ? primary : 0);
  if (@AWAY@ && away && !pressing) held |= AWAY;
  if (@BUTTONS@) held |= padded;
  for (const code of down) held |= bindings[code];
  for (const contact of contacts.values()) held |= contact.keys;
  return ask("rend_keys", held, out[HELD], POINT, paceAt, PACE);
}

// What is new about the keys in a word of their own, as the length of a message. `held` only comes from a step of the preview.
function nextBoard(held) {
  if (held === undefined) for (const code of down) held |= apart[code];
  return ask("rend_keyboard", held, historyAt, HISTORY, boardAt, 5);
}

function locate(event) {
  const { width, height } = stage;
  const box = canvas.getBoundingClientRect();
  const scale = Math.min(box.width / width, box.height / height);
  const x = Math.floor((event.clientX - box.left - (box.width - width * scale) / 2) / scale);
  const y = Math.floor((event.clientY - box.top - (box.height - height * scale) / 2) / scale);
  return {
    x: Math.min(Math.max(x, 0), width - 1),
    y: Math.min(Math.max(y, 0), height - 1),
    inside: x >= 0 && x < width && y >= 0 && y < height,
    scale,
  };
}

// The buttons in the picture that belong to the page and not to the game.
function iconAt({ x, y }) {
  const icon = stage.route(MOUSE, x, y);
  return icon === FULLSCREEN || @SETTINGS@ && icon === PANEL ? icon : 0;
}

function pressIcon() {
  if (@SETTINGS@ && iconPressed === PANEL) settings.open();
  else if (iconPressed) toggleFullscreen();
  iconPressed = 0;
}

function toggleFullscreen() {
  const change = document.fullscreenElement ? document.exitFullscreen() : app.requestFullscreen?.();
  change?.catch(() => {});
}

// Returns whether the press belongs to the game.
function click(point) {
  iconPressed = iconAt(point);
  if (iconPressed) return false;
  px = point.x;
  py = point.y;
  pace[TAPS] |= primary | POINT;
  return true;
}

// While one button is held, the others arrive as moves with a button number.
function mouse(event, point) {
  const fresh = event.button < 0 ? 0 : event.buttons & ~buttons;
  buttons = event.buttons;
  if (!(buttons & 1)) pressing = false;
  if (@AWAY@ && !point.inside) away = true;
  if (!point.inside && !pressing) return;
  if (demo || watch) { if (fresh) takeOver(); return; }
  if (@AWAY@ && away && point.inside || point.x !== px || point.y !== py) {
    px = point.x;
    py = point.y;
    pace[TAPS] |= POINT;
  }
  if (@AWAY@ && point.inside) away = false;
  if (fresh & 2 || (fresh & 1 && event.ctrlKey)) pace[TAPS] |= secondary; // control-click on a Mac
  else if (fresh & 1) pressing = click(point);
}

// Without touch controls a finger is a mouse. In a typed world a mouse is a finger, unless the game follows the pointer.
const isTouch = (event) => project.touch && (event.pointerType === "touch" || (@TYPED@ && !POINT));

function touch(event, point) {
  const { x, y } = point;
  if (event.type === "pointermove") {
    const contact = contacts.get(event.pointerId);
    if (!contact?.stick) return;
    const dx = x - contact.x, dy = y - contact.y, length = Math.hypot(dx, dy);
    const reach = stage.width * 7 / 120;
    contact.keys = heading(dx, dy, stage.width / 80);
    if (length > reach) { // the center follows, so turning back is immediate
      contact.x = x - dx * reach / length;
      contact.y = y - dy * reach / length;
    }
  } else if (event.type === "pointerup") {
    contacts.delete(event.pointerId);
  } else if (point.inside) {
    if (@TYPED@ && event.button > 0) return;
    if (demo || watch) { takeOver(); if (!@TYPED@) return; }
    const action = stage.route(TOUCH, x, y), stick = action === STICK;
    if (@AWAY@ && (!action || @SCREEN@)) away = true; // a finger does not hover
    if (!action) return click(point);
    if (@SCREEN@) { px = x; py = y; }
    const keys = stick ? 0 : action;
    pace[TAPS] |= keys;
    if (@READER@ && event.stagePoint) return;
    contacts.set(event.pointerId, { x, y, stick, keys });
  }
}

// A complete tap, released before the next tick. It goes through the ordinary route and pacing.
function activate(stagePoint) {
  if (!failure.hidden || (@PREVIEW@ && paused) || (@PLAYTEST@ && held) || (@PRACTICE@ && practice.seeking)) return;
  if (demo || watch) { takeOver(); if (!@TOUCH@) return; }
  const before = pace[TAPS];
  iconPressed = 0;
  // The list has the places after the tick, and the picture may be on its way there or wait for its shader.
  if (@VARIANTS@ || dirty || shownAlpha !== 256) draw(256);
  const shown = screen;
  screen = packed;
  if (@TOUCH@) touch({ stagePoint }, stagePoint);
  else {
    if (@AWAY@) away = true;
    click(stagePoint);
  }
  screen = shown;
  pressIcon();
  // A second tap on a held key waits one tick for its release. The menu can change in that tick.
  const again = pace[TAPS] & ~before & out[HELD] & ~POINT;
  if (again) deferred = { stagePoint, again };
}

// Clock

let raf = 0, last = -1, resized;
const wait = () => { raf = @QUADS@ ? display.ask(frame) : requestAnimationFrame(frame); };
let interval = 1000 / 60; // smoothed ms between frames
let dirty = true, shownAlpha = 256, loadedWall = false;
let frames = 0, ticks = 0, workMs = 0;

function accept() {
  const before = flags;
  flags = out[FLAGS];
  if (volume && (flags ^ before) & MUTED) volume.gain.value = flags & MUTED ? 0 : 0.6;
}

function restart(profile, first, resizing = false) {
  if (@FINGERS@) fingers.reset();
  if (@WHEEL@) wheel.reset();
  if (@AXES@) axes.fill(0, 3, 5);
  if (@SCREEN@) {
    stage.open(watch ? watch.first ?? null : first);
    px = py = 0;
    if (@AWAY@) away = true;
  } else if (@BOUNDED@) {
    opening = watch ? watch.first : first ?? checkpoints?.opening();
    messages.before(false, opening);
  } else if (@MESSAGES@) messages.before(false);
  const version = watch?.version ?? project.tape.version;
  const access = watch ? REPLAY : demo ? DEMO : persistent ? LIVE : SEEDED;
  call("rend_open", seed, profile, version, access, ...session);
  if (@BOUNDED@ && checkpoints && opening && !watch) checkpoints.record(new Uint32Array(buffer, historyAt, HISTORY));
  if (@SERVER@) server.open();
  if (@PICTURES@) pictures.follow();
  accept();
  if (@READER@) {
    reader.reset(readerAt, buffer);
    reader.read(game, runAt, out[ROUTE], !watch && !demo, false);
  }
  if (@TYPING@ && !watch && !demo) {
    if (!resizing) form.reset(formAt, buffer);
    form.read(game, runAt, out[ROUTE]);
  }
  if (@PREVIEW@) opened = { seed, profile, version };
  played = 0;
  exhausted = false;
  capture = @PRACTICE@ ? watch : @REELS@ && !watch ? createReel() : new Tape(seed, ask("rend_profile", runAt, SPAN), version);
  if (@MESSAGES@) reportRest();
  if (@PLAYTEST@) witness.begin();
  dirty = true;
}

// A recording in pieces. The game writes them, and the page keeps the finished ones of the last hour.
function createReel() {
  const kept = [], profile = ask("rend_profile", runAt, SPAN);
  const begin = number => ask("rend_reel", number, seed, profile, runAt, WORDS, historyAt, HISTORY, outAt, OUTPUTS, reelAt, reelWords);
  const cut = () => new Uint8Array(buffer, reelAt, 4 * ask("rend_reel_cut", runAt, WORDS, reelAt, reelWords)).slice();
  begin(0);
  return {
    length: 0,
    append(keys, x, y, batch, words) {
      this.length++;
      if (!ask("rend_reel_note", keys, x, y, batch.byteOffset, words, reelAt, reelWords)) return true;
      if (kept.push(cut()) > 3600 / project.tape.pieces - 1) kept.shift();
      return !!begin(1);
    },
    encode() {
      const pieces = [...kept, cut()], bytes = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
      let at = 0;
      for (const piece of pieces) bytes.set(piece, (at += piece.length) - piece.length);
      return bytes;
    },
  };
}

function takeOver(home = false) {
  if (@PRACTICE@ && practice) return; // a press while an earlier start is being rebuilt
  demo = false;
  watch = null;
  if (@SCREEN@) stage.resume();
  if (home) restart(saved);
  else if (@TYPING@) {
    form.reset(formAt, buffer);
    form.read(game, runAt, out[ROUTE]);
    dirty = true;
  }
  down.clear();
  release();
}

function download() {
  if (@PREVIEW@ && mixed === capture) return window.alert("The game changed during this session. Reopen it to start another recording.");
  if (!@PRACTICE@ && exhausted) {
    window.alert("This session exceeded the replay limit. Reopen the game to start another recording.");
    return;
  }
  if (!capture?.length) return;
  const blob = new Blob([@PRACTICE@ ? practice.bytes : capture.encode(run)], { type: "application/octet-stream" });
  const link = document.createElement("a");
  link.download = `${title}-${seed}-${capture.length}.${project.tape.extension}`;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function step(delay, input, restoring) {
  let keys = 0, x = 0, y = 0;
  if (@PREVIEW@ && input) {
    [keys, x, y] = input;
  } else if (watch) {
    if (@MESSAGES@) {
      let batch;
      [keys, x, y, batch] = watch.at(played);
      if (@PICTURES@ && pictures.waiting(batch)) return false;
      played++;
      messages.before(false, batch);
    } else [keys, x, y] = watch.at(played++);
  } else if (!demo) {
    keys = nextKeys();
    x = px;
    y = py;
  }
  if (@MESSAGES@ && !watch) {
    messages.before(!demo && !input, input?.[3]);
    if (@PLAYTEST@ && @TYPING@ && form.keys) witness.private(); // before the first touch on them
    // While somebody practices, the input at the checkpoint brings its messages and the player their own keys.
    const typed = @KEYBOARD@ && !demo && (@PRACTICE@ || !input || input.length > 4) && nextBoard(input?.[4]);
    if (@BOUNDED@ && !input && !demo && !capture.length && opening) messages.add(opening, opening.length);
    // A run that is over takes nothing, and one that waits goes on only with a new press.
    if (@SERVER@ && !@PRACTICE@ && !demo && !input && !(flags & (WON | LOST)) &&
        (!(flags & WAIT) || (@AWAY@ ? keys & ~AWAY : keys) & ~(out[HELD] | POINT | BLUR) || @KEYBOARD@ && board[0])) server.queue(messages);
    if (@SCREEN@ && !input?.[3]) stage.queue(messages);
    if (@FINGERS@ && !demo && !input) fingers.queue(messages);
    if (@WHEEL@ && !demo && !input) wheel.queue(messages);
    if (@AXES@ && !demo && !input && game.rend_axes_take(axesAt, 9)) messages.add(axesNews, 4);
    if (@KEYBOARD@ && typed) messages.add(boardNews, typed);
    if (@TYPING@ && !demo && !input && form.queue(messages)) {
      if (@PLAYTEST@) witness.private();
    }
    if (@PICTURES@ && !restoring) pictures.queue(messages);
    if (@PLAYTEST@ && !exhausted && !capture.fits(messages.length)) witness.seal();
  }
  if (@PLAYTEST@) trying = [keys, x, y];
  call("rend_advance", keys, x, y, watch || (@PREVIEW@ && input) ? RECORDING : demo ? SPECTATOR : PLAYER, ...session);
  if (@PLAYTEST@) trying = null;
  accept();
  if (@PRACTICE@ && flags & RESTART) return retry();
  if (flags & RESTART) {
    if (@TYPED@ && !seeded && !testing) seed = crypto.getRandomValues(new Uint32Array(1))[0];
    restart(saved);
    if (@TYPED@ && !demo) pace[TAPS] |= @AWAY@ ? keys & ~(@SCREEN@ ? AWAY | POINT : AWAY) : keys; // the press that asked for another run also begins it
    if (@KEYBOARD@ && !demo) board[TAPS] |= board[4];
    return;
  }
  // Practice is disposable, so the game never asks to record or save it.
  if (!@PRACTICE@ && flags & RECORD && !exhausted) {
    exhausted = !(@MESSAGES@ ? messages.append(capture, out[KEYS], x, y) : capture.append(out[KEYS], x, y));
  }
  if (@PICTURES@ && flags & RECORD) pictures.follow();
  if (@SCREEN@ && flags & RECORD) stage.consumed(messages.length);
  if (@FINGERS@) {
    if (flags & RECORD) fingers.consumed(messages.length, watch || input);
    else fingers.interrupt();
  }
  if (@AXES@ && flags & RECORD && messages.length) {
    game.rend_axes_heard(historyAt + 4 * (34 + project.messages.words), messages.length, axesAt, 9);
  }
  if (@MESSAGES@ && flags & RECORD && !demo && !watch && !input) {
    messages.consumed();
    if (@SERVER@ && !@PRACTICE@) server.consumed();
    if (@TYPING@) form.consumed();
    reportRest();
    if (!@PRACTICE@) { // practice never reaches a live service
      messages.start(); // the first live tick after a replay or demo
      if (!@BOUNDED@) messages.dispatch();
      if (@SERVER@) server.dispatch();
    }
  }
  if (@PLAYTEST@ && flags & RECORD && !exhausted) witness.played(@KEYBOARD@ && board[4] || (@AWAY@ ? out[KEYS] & ~AWAY : out[KEYS]) & ~POINT, !!(flags & (WON | LOST)));
  if (@PRACTICE@ && watch && played < watch.length) return; // skip effects while seeking or verifying
  if (@SAVES@ && flags & SAVE) save();
  if (@BOUNDED@ && checkpoints && flags & SAVE) checkpoints.record(new Uint32Array(buffer, historyAt, HISTORY));
  if (@AUDIO@ && !(@PREVIEW@ && input)) play(out[CUES], delay);
  if ((@SOUNDS@ || @VIBRATION@ && !watch && !demo) && flags & RECORD && !(@PREVIEW@ && input)) {
    call("rend_events", runAt, SPAN, paceAt + PACE * 4, HEARD);
    if (@SOUNDS@) ear.hear(events);
    if (@VIBRATION@ && !watch && !demo) vibration.read(events);
  }
  if (@MUSIC@ && flags & RECORD && !watch && !demo && !(@PREVIEW@ && input)) {
    music.want(game.rend_music(runAt, SPAN) >>> 0);
  }
  if (@READER@) {
    if (flags & RECORD && reader.read(game, runAt, out[ROUTE], !watch && !demo && !input)) dirty = true;
    if (deferred) {
      if (!reader.available(deferred.stagePoint)) pace[TAPS] &= ~deferred.again;
      deferred = null;
    }
  }
  if (@TYPING@ && flags & RECORD && !watch && !demo && form.read(game, runAt, out[ROUTE])) dirty = true;
  if (watch && played === watch.length) {
    if (worldHash(run) !== watch.finalHash) throw Error("Replay diverged from the recorded state.");
    takeOver();
    if (@TYPED@) rest();
  }
  ticks++;
  if (flags & RELEASE) release();
  if (flags & DIRTY) dirty = true;
  if (@PACE@) stopwatch.mark("tick");
}

// How much to draw and whether to keep still, as docs/drawing.md packs them. Only the picture hears of it.
let detail = 0, calm = 0;
// Until the player chooses, late pictures may lower the detail. Blood judges them and keeps its counts in `eased`.
let eased = 0, chosen = true, dial, seen = 0, drawn = 0;

function ease(tier) {
  detail = tier << 16;
  dial.value = 100 - 50 * tier;
  dirty = true;
}

function judge(gap) {
  // The card may answer for a picture one refresh later. A picture that stays the same says nothing about it.
  if (frames !== seen) drawn = 2;
  seen = frames;
  if (drawn-- <= 0) return;
  const next = game.rend_ease(eased, gap * 1000) >>> 0;
  if ((next ^ eased) & 3 << 16) ease(next >> 16 & 3);
  eased = next;
}

function packFrame(alpha) {
  // A list names its layout where a tick names the screen, which the reader and the form compare. Keep them apart.
  const scene = (@READER@ || @TYPING@) && out[ROUTE];
  call("rend_draw", runAt, SPAN, historyAt, HISTORY, previousAt, SPAN, artAt, artWords, wallAt, WALL,
    @DETAIL@ ? alpha | detail | calm : alpha, pixelsAt, @QUADS@ ? 1 : @FRAME@, outAt, OUTPUTS);
  if (@READER@ || @TYPING@) {
    packed = out[ROUTE];
    out[ROUTE] = scene;
  }
  if (@PIECES@) pieces.settle(pixelsAt, @FRAME@);
  if (@LIBRARY@) library.settle(pixelsAt, @FRAME@, surface.width, surface.height);
  if (@PACE@) stopwatch.mark("draw");
}

function draw(alpha) {
  packFrame(alpha);
  showFrame(alpha);
}

function showFrame(alpha) {
  // A shader in flight can keep the previous picture on screen. Keep its
  // hit targets too. The presenter requests a fresh frame when it can draw.
  let drew;
  if (@VARIANTS@ && (drew = presenter.draw(picture, shaderHint[0] === 1, resized && resizeSurface)) === null) {
    dirty = false;
    return;
  }
  loadedWall = (out[FLAGS] & BACKGROUND) !== 0;
  screen = @READER@ || @TYPING@ ? packed : out[ROUTE];
  if (@SCREEN@) stage.show(picture);
  if (@TYPING@ && !watch && !demo) form.show();
  if (@QUADS@) { if (!@VARIANTS@) drew = presenter.draw(picture); }
  else if (@PACKETS@) presenter.draw(picture, context);
  else context.putImageData(picture, 0, 0);
  if (@PACE@) stopwatch.mark("show");
  if (@QUADS@ && drew) display.drawn();
  shownAlpha = alpha;
  dirty = false;
  frames++;
}

let paused = @PREVIEW@ && option("paused") === "1";
let held = false, trying = null; // while a player marks a moment, and the input that a tick is working on
const reportRest = @MESSAGES@ && (() => {
  messages.rest(!failure.hidden || document.hidden || messages.lost || paused || held || !!(flags & (WAIT | WON | LOST)));
});

const lostPicture = @MESSAGES@ && (() => {
  messages.lost = true;
  interrupt();
  reportRest();
});

const restoredPicture = @MESSAGES@ && (() => {
  dirty = true;
  messages.lost = false;
  reportRest();
});

function hold(on) {
  held = on;
  if (on) {
    interrupt();
    if (@SOUNDS@) ear.follow(run, false);
  }
  if (@MESSAGES@) reportRest();
  last = -1;
}

function resizeSurface() {
  [surface.width, surface.height] = resized;
  resized = undefined;
}

const frame = guard((now) => {
  if (@MESSAGES@ && (document.hidden || messages.lost)) {
    last = -1;
    wait();
    return;
  }
  if (@PICTURES@) pictures.upload();
  if (@LIBRARY@) {
    // Both share the time of one frame.
    const begun = performance.now();
    if (@PIECES@) pieces.upload(now);
    library.upload(now, begun);
    if (@PACE@) stopwatch.uploaded(begun);
  } else if (@PIECES@) {
    const begun = @PACE@ && performance.now();
    pieces.upload(now);
    if (@PACE@) stopwatch.uploaded(begun);
  }
  // A new size empties the canvas, so it waits for the picture that fills it again.
  if (resized) {
    if (!@VARIANTS@) resizeSurface();
    dirty = true;
  }
  if (@PREVIEW@ && paused || @PLAYTEST@ && held) {
    if (dirty) draw(256);
    if (@READER@) reader.show(now);
    wait();
    return;
  }
  if (@PRACTICE@ && (practice.seeking || practice.loss)) {
    if (!practice.seeking) {
      if (dirty) draw(256);
      if (@READER@) reader.show(now);
    }
    if (@SOUNDS@) ear.follow(run, false);
    tellPractice();
    last = -1;
    wait();
    return;
  }
  const begun = performance.now();
  if (@PACE@ && stopwatch.picture(now, @QUADS@ ? picture[32] : 0) === false) {
    wait();
    return;
  }
  const elapsed = last < 0 ? 0 : Math.max(now - last, 0);
  last = now;
  if (@DETAIL@ && !@PACE@ && !chosen) judge(loadedWall ? 0 : elapsed);
  // A one-off decode counts towards simulation time. Leave it out of the
  // display cadence estimate so interpolation survives a room change. A display is as fast as its quick pictures, so a few
  // late ones hardly count.
  if (!loadedWall && elapsed > 0 && elapsed < 100) interval += (elapsed - interval) / (elapsed > interval ? 60 : 10);
  loadedWall = false;
  const pad = @PAD@ ? readPads() : 0;
  pace[TAPS] |= pad & ~padKeys;
  padKeys = pad;

  // Blood permits a whole tick up to a quarter period early. Only
  // use that window for the complete opening batch, never to split it.
  const opening = @VARIANTS@ && !watch && !demo && !(flags & WAIT) && interval >= SMOOTH_BELOW && pictures.openingReady();
  const count = @VARIANTS@ && @TYPED@ && !@CONTINUOUS@ && !watch && !demo && !capture.length &&
    (flags & (WAIT | WON | LOST)) === WAIT ?
    @KEYBOARD@ && board[TAPS] ? (game.rend_start(paceAt, PACE), 1) : ask("rend_take_waiting", elapsed / 1000, paceAt, PACE) :
    ask("rend_take", elapsed / 1000, opening, paceAt, PACE);
  if (@SCREEN@ && count && !pace[TAPS] && !(@KEYBOARD@ && board[TAPS]) && !deferred && !(@FINGERS@ && fingers.busy) &&
      !(@WHEEL@ && wheel.busy) && stage.resize(!watch && (!(flags & WAIT) || !capture.length))) {
    if (!capture.length) restart(saved, undefined, true);
    px = py = 0;
    if (@AWAY@) away = true;
    dirty = true;
  }
  for (let i = 0; i < count; i++) {
    const ran = @PRACTICE@ ? practiceStep(i / 60) : step(i / 60);
    if (@PICTURES@ && ran === false) break;
  }

  const alpha = ask("rend_blend", count, shownAlpha, flags & SMOOTH && interval < SMOOTH_BELOW, paceAt, PACE);
  if (dirty || alpha !== shownAlpha) draw(alpha);
  if (@READER@) reader.show(now);
  if (@PRACTICE@) tellPractice();
  else if (@TYPED@) {
    const waits = flags & WON ? "won" : flags & LOST ? "lost" : capture.length ? "rest" : "start";
    hints.tell(watch ? "replay" : flags & WAIT ? waits : null);
  }
  // Only at the five-tick limit can rend_take drop time. Two ticks are normal at 30 Hz.
  if (@VIBRATION@) vibration.show(count < 5 && focused);
  if (@SOUNDS@) ear.follow(run, !(flags & WAIT));
  if (@SETTINGS@) settings.show(!@TYPED@ || @CONTINUOUS@ || !!(flags & WAIT)); // some games never wait
  if (@MUSIC@) music.follow(!!(flags & WAIT), focused);
  workMs += performance.now() - begun;
  wait();
});

// Practice from a recorded loss of a typed world. Only ./rend replay --rematch asks for it and other pages drop it all.
//
// Verifying the recording leaves two copies, the world just before the chosen input and the loss itself. A retry
// restores the first and Escape the second. Only an earlier start plays the recording from its beginning again.

let practice; // set once the whole recording has been verified

function remember() {
  const kept = { at: played, run: run.slice(), previous: new Uint32Array(buffer, previousAt, WORDS).slice(),
    history: new Uint32Array(buffer, historyAt, HISTORY).slice(), output: out.slice() };
  if (@SCREEN@) kept.stage = stage.first();
  if (@AXES@) kept.axes = axes.slice(3, 5);
  if (@FINGERS@) {
    // The queue lists the recorded fingers that are still down here, each to be canceled. Keep them as down.
    messages.before(false);
    fingers.queue(messages);
    const from = 34 + project.messages.words;
    kept.contacts = new Uint32Array(buffer, historyAt, HISTORY).slice(from, from + messages.length);
    for (let i = 2; i < kept.contacts.length; i++) kept.contacts[i] = kept.contacts[i] & 0xfffffff | 1 << 28;
    messages.before(false);
  }
  return kept;
}

// The page's helpers write into the space for messages, so the memory of the session comes back after them.
function recall(kept) {
  const history = new Uint32Array(buffer, historyAt, HISTORY);
  if (@SCREEN@) {
    stage.open(kept.stage);
    stage.consumed(0); // the world already has this size
  }
  if (@FINGERS@) {
    fingers.reset();
    history.set(kept.contacts, 34 + project.messages.words);
    fingers.consumed(kept.contacts.length, true);
  }
  if (@AXES@) axes.set(kept.axes, 3);
  run.set(kept.run);
  new Uint32Array(buffer, previousAt, WORDS).set(kept.previous);
  history.set(kept.history);
  out.set(kept.output);
  if (@PICTURES@) pictures.follow();
  played = kept.at;
}

// Nothing pressed or heard before a change of place may go on after it.
function settle() {
  accept();
  down.clear();
  release();
  pace[TAPS] = 0;
  if (@WHEEL@) wheel.reset();
  if (@VIBRATION@) vibration.stop();
  if (@MUSIC@) music.pause();
  if (@READER@) {
    reader.reset(readerAt, buffer);
    reader.read(game, runAt, out[ROUTE], true, false);
  }
  if (@TYPING@) {
    form.reset(formAt, buffer);
    form.read(game, runAt, out[ROUTE]);
  }
  last = -1;
  dirty = true;
}

// The keys of the keyboard that were recorded with the first input are those of somebody else.
function withoutBoard(batch) {
  for (let i = 0; i < batch.length; i += 2 + batch[i + 1]) if (batch[i] === 9) return batch.filter((_, at) => at < i || at > i + 2);
  return batch;
}

function retry() {
  const { tape, start } = practice, [, x, y, batch] = tape.at(start.at);
  practice.loss = false;
  practice.first = batch && [0, 0, 0, @KEYBOARD@ ? withoutBoard(batch) : batch];
  recall(start);
  call("rend_practice", historyAt, HISTORY, outAt, OUTPUTS);
  if (@PAD@) out[HELD] = padKeys; // a stick that is still held is no new press
  settle();
  px = x;
  py = y;
  if (@AWAY@) away = true;
}

function showLoss() {
  practice.loss = true;
  recall(practice.end);
  settle();
}

// Yield between chunks on long recordings. During launch there is no frame loop to upload a picture.
async function playPrefix(until, checkpoint) {
  let start, length = until, since = performance.now();
  while (played < until) {
    // A script may keep sending inputs after the game ends. Verify that tail, but never practice it.
    if (played < length && flags & (WON | LOST)) length = played;
    if (played === checkpoint) start ??= remember();
    if (step(0) === false || (!(played & 255) && performance.now() - since > 8)) {
      if (@PICTURES@) pictures.upload();
      await new Promise(resolve => setTimeout(resolve, 0));
      since = performance.now();
    }
  }
  return { start, length };
}

async function seek(action) {
  const { tape, start, length } = practice, at = ask("rend_practice_at", length, action ? start.at : 0xffffffff, action);
  if (at !== start.at) {
    practice.seeking = true;
    watch = tape;
    if (at > start.at) recall(start);
    else restart(tape.profile);
    await playPrefix(at);
    practice.start = remember();
    watch = null;
    practice.seeking = false;
  }
  retry();
}

// The messages recorded with the first input arrive with the first press. Live ones follow a tick later.
function practiceStep(delay) {
  const { first } = practice;
  if (!first) return step(delay);
  const batch = first[3];
  if (@PICTURES@ && pictures.waiting(batch)) return false;
  if (@SCREEN@) for (let i = 0; i < batch.length; i += 2 + batch[i + 1]) if (batch[i] === project.screen.kind) {
    px = Math.min(px, batch[i + 2] - 1);
    py = Math.min(py, batch[i + 3] - 1);
  }
  step(delay, first, true);
  if (flags & RECORD) practice.first = null;
}

const practiceKeys = @PRACTICE@ && { KeyR: ["R", "Retry"], BracketLeft: ["[", "Earlier"], BracketRight: ["]", "Later"],
  Escape: ["Esc", "Loss"] };

function practiceKey(code) {
  if (practice.seeking) return;
  if (code === "KeyR") retry();
  else if (code === "Escape") showLoss();
  else seek(code === "BracketLeft" ? 1 : 2).catch(fail);
}

function practiceBar() {
  const bar = document.createElement("div"), label = document.createElement("span");
  bar.id = "practice";
  bar.style.cssText = "position:fixed;z-index:3;top:max(6px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);" +
    "display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:4px 6px;width:max-content;max-width:96vw;" +
    "padding:3px 8px;border-radius:8px;background:#050912c0;font-size:12px;pointer-events:none";
  label.setAttribute("role", "status");
  bar.append(label);
  for (const [code, [key, name]] of Object.entries(practiceKeys)) {
    const button = document.createElement("button");
    button.textContent = bindings[code] || @KEYBOARD@ && apart[code] ? name : `${name} ${key}`; // a key that the game uses stays with the game
    button.tabIndex = -1;
    button.style.cssText = "min-height:32px;padding:0 9px;border:1px solid #ffedcc55;border-radius:6px;background:#ffedcc18;" +
      "color:inherit;font:inherit;pointer-events:auto;touch-action:manipulation";
    listen(button, "mousedown", event => event.preventDefault()); // the keyboard stays with the game
    listen(button, "click", () => practiceKey(code));
    bar.append(button);
  }
  app.append(bar);
  return label;
}

function tellPractice() {
  const { label, start, length, loss, seeking } = practice;
  const state = seeking ? "Finding the moment" : loss ? "The recorded loss" : flags & WON ? "You made it" :
    flags & LOST ? "Lost again" : flags & WAIT ? "Press a control to play" : "Practice";
  if (practice.told === state && practice.toldAt === start.at) return;
  practice.told = state;
  practice.toldAt = start.at;
  label.textContent = `${state} · from ${start.at} of ${length}`;
}

async function openPractice(bytes) {
  const tape = watch, at = ask("rend_practice_at", tape.length, @PRACTICEAT@, 0);
  if (at >= tape.length) throw Error(`Choose an input from 0 to ${tape.length - 1}.`);
  const { start, length } = await playPrefix(tape.length, at);
  if (!(flags & LOST)) throw Error("Practice needs a recording that ends in a loss.");
  if (!length || (at >= length && @PRACTICEAT@ !== 0xffffffff)) throw Error("The run was already over before this input.");
  practice = { tape, bytes, start, length, end: remember(), first: null, loss: false, seeking: false, label: practiceBar() };
  for (const code in practiceKeys) navigatorKeys.add(code);
  if (at >= length) await seek(0);
  else retry();
  tellPractice();
}

// Preview only. The offline player drops these unused functions.

let opened; // what the session began with
let mixed; // the recording that a reload cut short

// Only the local preview imports this callback. Playback and single steps enter
// the same tick as an ordinary recording. Never read or write the player's save.
function control({ op, input, count, tape, hash, first, keyboard }) {
  if (persistent || demo || watch || !failure.hidden) throw Error("Start a seeded preview first.");
  if (op === "step" && !paused) throw Error("Pause before stepping.");
  if (op !== "status") {
    if (@VIBRATION@) vibration.stop();
    paused = op !== "resume";
    if (@FINGERS@ && paused) fingers.interrupt();
    if (@WHEEL@ && paused) wheel.reset();
    if (@MUSIC@ && paused) music.pause();
    if (@MESSAGES@) reportRest();
    last = -1;
    down.clear();
    release();
    if (op === "reset" || op === "restore") {
      const source = tape && openTape(Uint8Array.from(atob(tape), c => c.charCodeAt(0)));
      if (source && (source.seed !== seed || source.version !== project.tape.version)) throw Error("Different starting world.");
      restart(source?.profile || 0, source ? source.first ?? null : first);
      return replay(0);

      function replay(i) {
        if (source) for (; i < source.length; i++) {
          const input = source.at(i);
          if (@PICTURES@ && pictures.waiting(input[3])) return new Promise(requestAnimationFrame).then(() => replay(i));
          step(0, input, true);
        }
        if (op === "restore" && worldHash(run) !== hash) throw Error("Restore diverged.");
        draw(256);
        return status(op);
      }
    } else if (op === "step") {
      if (flags & DISPOSABLE) throw Error("Leave practice before stepping a recording.");
      for (let i = 0; i < count; i++) step(0, @KEYBOARD@ ? [...input, undefined, keyboard] : input);
    }
    if (paused) draw(256);
  }
  return status(op);
}

function status(op) {
  if (@TYPED@) hints.tell(null);
  const result = { paused, suspended: document.hidden, seed, practice: !!(flags & DISPOSABLE),
    inputs: capture.length, hash: worldHash(run) };
  if (op === "record" || op === "verify") {
    if (exhausted || mixed === capture || flags & DISPOSABLE) throw Error("Reset before recording after a reload, full tape or practice.");
    if (capture.length) result.tape = capture.encode(run);
    else if (@SCREEN@) result.first = stage.first();
  }
  if (op === "verify" || op === "capture") {
    result.width = stage.width;
    result.height = stage.height;
    // The page may show it larger than the game draws it.
    const shown = [surface.width, surface.height];
    [surface.width, surface.height] = [result.width, result.height];
    draw(256);
    result.image = @QUADS@ ? presenter.read() : context.getImageData(0, 0, WIDTH, HEIGHT).data;
    [surface.width, surface.height] = shown;
    draw(256);
  }
  return result;
}

function read() {
  if (!failure.hidden) throw Error("the game has stopped. Refresh the page");
  const access = persistent ? LIVE : watch ? REPLAY : demo ? DEMO : SEEDED;
  return { ...opened, access, game, run, output: out, history: new Uint32Array(buffer, historyAt, HISTORY),
    previous: new Uint32Array(buffer, previousAt, WORDS) };
}

function install({ game: next, at, size }, paths) {
  const clock = next.blood_alloc((PACE + HEARD) * 4, 16) >>> 0;
  if (!clock) throw Error("could not allocate the clock");
  new Uint32Array(next.memory.buffer, clock, PACE).set(pace);
  if (@AXES@) {
    axesAt = next.blood_alloc(axes.byteLength, 16) >>> 0;
    if (!axesAt) throw Error("Could not allocate the axes.");
    new Uint32Array(next.memory.buffer, axesAt, axes.length).set(axes);
  }
  if (@KEYBOARD@) {
    boardAt = next.blood_alloc(board.byteLength, 16) >>> 0;
    if (!boardAt) throw Error("Could not allocate the keyboard.");
    new Uint32Array(next.memory.buffer, boardAt, board.length).set(board);
  }
  if (@READER@) {
    const page = next.blood_alloc(reader.size * 4, 16) >>> 0;
    if (!page) throw Error("Could not allocate the screen reader list.");
    readerAt = page;
  }
  if (@TYPING@) {
    formAt = next.blood_alloc(form.size * 4, 16) >>> 0;
    if (!formAt) throw Error("Could not allocate the text fields.");
  }
  if (@PIECES@) {
    deskAt = next.blood_alloc(next.rend_desk_size(), 16) >>> 0;
    if (!deskAt) throw Error("Could not allocate the painted pieces.");
  }
  if (@LIBRARY@) {
    libraryAt = next.blood_alloc(library.size(next), 16) >>> 0;
    if (!libraryAt) throw Error("Could not allocate the library.");
  }
  game = next;
  [runAt, historyAt, previousAt, outAt, paceAt, wallAt, pixelsAt, artAt, artWords] =
    [at.run, at.history, at.previous, at.output, clock, at.wall, at.pixels, at.art, size.art];
  session = [runAt, SPAN, historyAt, HISTORY, previousAt, SPAN, outAt, OUTPUTS];
  if (@REELS@) reelAt = allocate(reelWords = game.rend_reel_size());
  look();
  if (@PIECES@) pieces.open(runAt, deskAt);
  if (@LIBRARY@) library.open(runAt);
  if (@PICTURES@) pictures.reload(paths);
  if (@READER@) {
    reader.reset(readerAt, buffer);
    guard(() => reader.read(game, runAt, out[ROUTE], false))();
  }
  if (@TYPING@) {
    form.reset(formAt, buffer);
    guard(() => form.read(game, runAt, out[ROUTE]))();
  }
  mixed = capture;
  exhausted = dirty = true;
  last = -1; // loading does not count as play
  if (audio) sounds = sounds.map((_, index) => readSound(index));
}

// Start and failure

const listeners = new AbortController();

function fail(cause) {
  if (@VARIANTS@) decoder?.close?.();
  if (@MUSIC@) music?.pause();
  if (@QUADS@) display.stop(raf);
  else cancelAnimationFrame(raf);
  listeners.abort();
  if (@VIBRATION@) vibration?.stop();
  console.error(cause);
  if (@PLAYTEST@) {
    try {
      // The input that stopped the game, so that a replay stops there too. Practice is on no recording.
      if (trying && !exhausted && !(flags & DISPOSABLE)) {
        if (@MESSAGES@) messages.append(capture, ...trying);
        else capture.append(...trying);
      }
      witness.stopped(cause);
    } catch { /* the message below matters more */ }
  }
  failure.textContent = cause?.plain ? cause.message : `${title} had to stop. ${cause?.message ?? cause}`;
  failure.hidden = false;
  if (@MESSAGES@) messages.rest(true);
}

function guard(work) {
  return (argument) => { try { work(argument); } catch (cause) { fail(cause); } };
}

function listen(target, types, work) {
  for (const type of types.split(" ")) target.addEventListener(type, guard(work), { signal: listeners.signal });
}

function attach() {
  if (@VIBRATION@) {
    navigatorKeys.add("KeyH");
    listen(window, "pointerdown", event => vibration.device(null, event.pointerType));
    listen(window, "gamepaddisconnected", () => vibration.device(null));
  }
  if (@AUDIO@) listen(window, "pointerdown pointerup keydown", unlock);
  if (@SOUNDS@) listen(window, "pointerup keydown", () => ear.unlock());
  if (@WHEEL@) canvas.addEventListener("wheel", guard(event => {
    if (watch || demo || paused || held || document.hidden || messages.lost || flags & (WAIT | WON | LOST)) return;
    wheel.move(event, stage);
  }), { passive: false, signal: listeners.signal });
  listen(canvas, "pointerdown pointermove pointerup", (event) => {
    if (@FINGERS@ && event.pointerType === "touch" && (paused || held || document.hidden || messages.lost)) return;
    if (event.type === "pointerdown") {
      iconPressed = 0;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    }
    const point = stage.locate(event);
    if (@TOUCH@ && isTouch(event)) touch(event, point);
    else mouse(event, point);
    if (@FINGERS@ && event.pointerType === "touch" && !watch && !demo) {
      fingers.point(event, point, reader);
    }
  });
  listen(canvas, "pointercancel lostpointercapture", (event) => {
    contacts.delete(event.pointerId);
    if (@FINGERS@) fingers.point(event);
    if (!isTouch(event)) { buttons = 0; pressing = false; }
  });
  // A finger leaves when it lifts. While the page holds on to a pressed mouse, its browser sends this only after the release.
  if (@AWAY@) listen(canvas, "pointerleave", (event) => { if (!(@TOUCH@ && isTouch(event))) away = true; });
  if (@AWAY@) listen(window, "resize", () => { away = true; }); // another pixel lies under a mouse at rest
  listen(canvas, "click", (event) => { // fullscreen needs a completed click on touch screens
    if (iconAt(stage.locate(event)) === iconPressed) pressIcon();
    iconPressed = 0;
  });
  listen(canvas, "contextmenu", (event) => event.preventDefault());
  if (@MESSAGES@) listen(canvas, "contextlost", lostPicture);
  listen(canvas, "contextrestored", @MESSAGES@ ? restoredPicture : () => { dirty = true; });

  // Windows and most browsers on a Mac report one release for two held Shift keys, so there it lets go of both. Linux
  // reports each side, but Chrome there calls Shift released with the first. Any other event tells whether a release got
  // lost, except for a finger, which never knows of the keyboard.
  if (@SHIFT@) listen(window, "keydown keyup pointerdown pointermove", ({ type, code, shiftKey, pointerType }) => {
    if (shiftKey || pointerType === "touch" || type === "keyup" && otherShift[code] && navigator.platform.startsWith("Linux")) return;
    for (const side in otherShift) down.delete(side);
  });
  if (@SAVER@) {
    const save = document.getElementById("save");
    listen(save, "mousedown", event => event.preventDefault()); // the keyboard stays with the game
    listen(save, "keydown", event => { if (/Enter|Space/.test(event.code)) event.stopPropagation(); });
    listen(save, "click", () => { save.blur(); download(); });
  }
  listen(window, "keydown", (event) => {
    if (@PLAYTEST@ && held) return;
    const { code, repeat } = event, key = @KEYBOARD@ && apart[code] || bindings[code], idle = demo || watch;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (@READER@ && reader.key(event)) return;
    if (!key && !navigatorKeys.has(code) && !(idle && code === "Escape")) return;
    if (!@CONTINUOUS@ && code === "Escape" && document.fullscreenElement) return; // leaving fullscreen already pauses
    event.preventDefault();
    if (repeat || down.has(code)) return;
    if (@PRACTICE@ && !key && practiceKeys[code]) return practiceKey(code);
    if (code === "KeyF" && !key) return toggleFullscreen();
    if (!@SAVER@ && code === "KeyV") return download();
    if (@SHIFT@ && idle && otherShift[code]) return; // it may begin a shortcut of the system
    if (@VIBRATION@ && code === "KeyH" && !key) return vibration.toggle();
    if (@VIBRATION@ && key) vibration.device(null);
    if (@MUSIC@ && code === "KeyM" && !key) { music.mute(); if (!@SOUNDS@) return; }
    if (@SOUNDS@ && code === "KeyM" && !key) return ear.mute();
    if (@TYPED@ && code === "Escape" && !key) return idle ? takeOver(true) : rest();
    if (@TYPED@ && idle) takeOver();
    else if (idle) {
      if ((key && key === confirm) || code === "Escape") takeOver(code === "Escape");
      return;
    }
    down.add(code);
    // The second Shift on a bit holds it on. As a new press it would let go of a chord for a tick.
    if (@KEYBOARD@ && apart[code]) board[TAPS] |= @SHIFT@ && down.has(otherShift[code]) ? key & ~apart[otherShift[code]] : key;
    else pace[TAPS] |= @SHIFT@ && down.has(otherShift[code]) ? key & ~bindings[otherShift[code]] : key;
  });
  if (@MUSIC@) listen(window, "pointerup keydown", () => {
    if (!watch && !demo) music.unlock();
  });
  listen(window, "keyup", (event) => {
    if (event.key === "Meta") down.clear(); // a Mac drops the other releases while Command is held
    down.delete(event.code);
  });

  listen(window, "blur", () => { focused = false; interrupt(); });
  listen(window, "focus", () => { focused = true; });
  listen(document, "fullscreenchange", () => { if (!document.fullscreenElement) interrupt(); });
  listen(document, "visibilitychange", () => {
    if (document.hidden) interrupt();
    if (@MESSAGES@) reportRest();
    last = -1; // hidden time does not count
    if (@AUDIO@) (document.hidden ? audio?.suspend() : audio?.resume())?.catch(() => {});
  });
}

// Draws at the resolution of the display. A test, like the game itself, counts in its own pixels.
function sharpen() {
  const observer = new ResizeObserver(([{ devicePixelContentBoxSize: exact }]) => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const ratio = window.devicePixelRatio || 1, scale = @QUADS@ ? ratio : Math.min(ratio, SHARPEST / Math.max(w, h));
    const size = [Math.round(w * scale), Math.round(h * scale)];
    // One pixel too few, and the browser would stretch the whole picture over the real ones. A browser that only
    // pretends to have another screen gives a size that does not belong to the ratio.
    const { inlineSize, blockSize } = @QUADS@ && exact?.[0] || {};
    const near = (one, other) => Math.abs(one - other * ratio) <= 1 + ratio / 2; // w and h are rounded to whole CSS pixels
    if (near(inlineSize, w) && near(blockSize, h)) size.splice(0, 2, inlineSize, blockSize);
    resized = size[0] === surface.width && size[1] === surface.height ? undefined : size;
  });
  // Safari does not know the exact size.
  try { observer.observe(canvas, @QUADS@ ? { box: "device-pixel-content-box" } : undefined); } catch { observer.observe(canvas); }
}

async function start() {
  if (@VARIANTS@) decoder.remove();
  // Pixel games send frames from the CPU. A test and a preview read the picture back.
  if (!@QUADS@) {
    context = canvas.getContext("2d", { alpha: false, willReadFrequently: !@PACKETS@ || testing || @PREVIEW@ });
    if (!context) throw new Error("This browser cannot draw to the canvas.");
  }
  if (typeof DecompressionStream === "undefined") throw new Error("This browser is too old to unpack the game.");
  const el = document.getElementById("bundle");
  // On a site every part is a file of its own. The code opens while the artwork is still on its way.
  const files = @ONLINE@ && JSON.parse(el.textContent), heard = @ONLINE@ && @SOUNDS@ && files.pop();
  const data = !@ONLINE@ && unpack(el.textContent, packedLength);
  const [code, images] = @ONLINE@ ? files.map(openFile) : [data.subarray(0, codeLength), data.subarray(codeLength, codeLength + imagesLength)];
  if (@ONLINE@) images?.catch(() => {}); // it fails where the start waits for it
  el.remove();
  const preserve = testing || @PREVIEW@, instantiate = bytes => WebAssembly.instantiate(bytes, {});
  // A new browser process answers the first request for a context only when its graphics process is up,
  // and the page stands still until then. An offline page has everything else done or compiling by that
  // time. A site opens it at once, so its first preview does not wait for the code to arrive.
  const module = @ONLINE@ ? code.then(inflate).then(instantiate) :
    @VARIANTS@ ? instantiate(await inflate(code)) : inflate(code).then(instantiate);
  const early = @VARIANTS@ && quadContext(surface, preserve);
  const mips = @VARIANTS@ && primePictures(project.pictures, decoder.worker, early, listeners.signal);
  const graphics = @VARIANTS@ ? early : @QUADS@ && quadContext(surface, preserve);
  game = (await module).instance.exports;
  game.__wasm_call_ctors();
  // The art comes last, so no later allocation can grow memory and detach or copy it.
  [runAt, historyAt, previousAt, outAt, paceAt, wallAt, pixelsAt] =
    [WORDS, HISTORY, WORDS, OUTPUTS, PACE + HEARD, WALL, @FRAME@].map((words) => allocate(Math.max(words, 1)));
  if (@REELS@) reelAt = allocate(reelWords = game.rend_reel_size());
  if (@AXES@) axesAt = allocate(9);
  if (@KEYBOARD@) boardAt = allocate(5);
  const scratch = @VARIANTS@ && allocate(40);
  session = [runAt, SPAN, historyAt, HISTORY, previousAt, SPAN, outAt, OUTPUTS];
  if (@READER@) {
    reader = createReader(project, stage, canvas, activate, guard);
    readerAt = allocate(reader.size);
  }
  if (@TYPING@) {
    form = createForm(project, stage, canvas, listen, () => { down.clear(); release(); });
    formAt = allocate(form.size);
  }
  if (@VARIANTS@) {
    if (decoder.failure) throw Error(decoder.failure);
    decoder.worker.onerror = event => fail(Error(event.message || "The picture decoder stopped"));
  }
  if (@PICTURES@) pictures = createPictures(project, listen, () => { dirty = true; presenter?.wake(); },
    @VARIANTS@ && { game, at:allocate(160), worker:decoder.worker, mips });
  if (@PIECES@) {
    pieces = createPieces(project.pieces, ask, () => { dirty = true; }, graphics);
    showPieces(pieces);
    deskAt = allocate(game.rend_desk_size() / 4);
  }
  if (@LIBRARY@) {
    library = createLibrary(project, ask, () => { dirty = true; }, graphics);
    showLibrary(library);
    libraryAt = allocate(library.size(game) / 4);
  }
  if (@SCREEN@) Object.assign(stage, followScreen(project, app, canvas, surface, listen, route));
  if (project.art) await unpackArt(await images);
  else artAt = allocate(1);
  look();
  if (@PIECES@) pieces.open(runAt, deskAt);
  if (@LIBRARY@) library.open(runAt);
  if (@PACKETS@) {
    const hooks = { display: project.display ?? title, lost: guard(@MESSAGES@ ? lostPicture : interrupt),
      restored: @MESSAGES@ ? guard(restoredPicture) : () => { dirty = true; }, fail };
    presenter = @QUADS@ ? quadPresenter(surface, { ...hooks, pictures, baked: @BAKED@, gl: graphics, preserve }, @MATERIALS@) : packetPresenter(WIDTH, HEIGHT, @SPRITES@, @LARGE@, hooks);
    if (!@VARIANTS@) (await presenter.prepare(new Uint8Array(buffer, artAt, artWords * 4))).commit();
    if (@SCREEN@ || !testing) sharpen();
  }
  if (@SOUNDS@) ear = createEventSound({ ...SOUNDS, reads: project.reads,
    recordings: async () => inflate(@ONLINE@ ? await openFile(heard) : data.subarray(codeLength + imagesLength)) });
  if (@SETTINGS@) settings = createSettings(project.name, project.settings);
  if (@MUSIC@) {
    music = createMusic(project.music, decode);
    settings.slider("Music", music.level);
  }
  if (@SOUNDS@ && @SETTINGS@) settings.slider("Sounds", ear.level);
  if (@VIBRATION@) vibration = createVibration(project.vibration, settings);
  if (@DETAIL@) {
    // Thirds of the slider, so that its ends are the ends.
    settings.slider("Detail", value => { detail = (value > 2 / 3 ? 0 : value > 1 / 3 ? 1 : 2) << 16; dirty = true; });
    dial = document.querySelector("#settings label:last-child input");
    dial.addEventListener("input", () => { chosen = true; });
    try { chosen = localStorage.getItem(`rend:${project.name}:Detail`) !== null; } catch { chosen = false; }
    // Nobody knows a phone's card before it has drawn, so it starts in the middle.
    if (!chosen && matchMedia("(pointer: coarse)").matches) ease(1), eased = 1 << 16;
    settings.toggle("Less motion", matchMedia("(prefers-reduced-motion: reduce)").matches, on => { calm = on ? 1 << 18 : 0; dirty = true; });
  }
  if (@TYPED@) hints = createHints(@SHIFT@ || @KEYBOARD@ ? { ...project, // Shift takes over no replay, so the words never name it
    bindings: Object.fromEntries(Object.entries(@KEYBOARD@ ? { ...bindings, ...apart } : bindings).filter(([code]) => !@SHIFT@ || !otherShift[code])) } : project);
  if (@BUTTONS@) {
    screenPad = createButtons({ keys: {}, change: guard(press) });
    createPads(project, screenPad);
  }
  if (@PACE@) stopwatch = createPace(surface, stage, () => @QUADS@ && { list: packets(), pixels: presenter.read() },
    () => watch && { ticks: played, hash: worldHash(run) }, () => ticks, @QUADS@ ? display.quick : undefined,
    @PIECES@ || @LIBRARY@ ? () => ({ pieces: @PIECES@ ? pieces.stats() : undefined, library: @LIBRARY@ ? library.stats() : undefined }) : undefined);
  if (@PLAYTEST@) witness = createWitness({ length: () => capture.length, encode: () => capture.encode(run),
    practicing: () => !!(flags & DISPOSABLE), hold: guard(hold) });
  pace.fill(0);
  if (@AXES@) axes.fill(0);
  if (@KEYBOARD@) board.fill(0);
  if (@TYPED@) run.fill(0); // Blood stops at a bool of 7, even to reset it
  game.rend_start(paceAt, PACE);
  call("rend_prepare", artAt, artWords, wallAt, WALL);
  let original;
  if (recording) {
    const bytes = await inflate(decode(recording));
    if (@PRACTICE@) original = bytes;
    watch = openTape(bytes);
    seed = watch.seed;
    demo = false;
  }
  if (@BOUNDED@ && persistent) checkpoints = await openCheckpoints(project.save, fail);
  restart(watch ? watch.profile : saved);
  if (@MESSAGES@ && !watch && !demo) messages.start();
  if (@PRACTICE@) await openPractice(original);
  else if ("@REMATCH@" === "1") {
    // Play the whole recording, so the game has its history before the first frame.
    while (watch) step(0);
    if (!(flags & REMATCH)) throw Error("The game offers no practice at the end of this replay.");
  }
  if (@VARIANTS@) {
    // The first list chooses the program and, for a small opaque picture,
    // can go straight to the surface while that program links.
    packFrame(256);
    const first = firstFrame(game, picture, scratch, () => { dirty = true; }, listeners.signal);
    const page = await presenter.prepare(new Uint8Array(buffer, artAt, artWords * 4), shaderHint[0] === 1, first);
    await page.commit();
    showFrame(256);
  } else draw(256);
  if (@READER@) reader.show(0);
  attach();
  if (testing) {
    // A capture can suppress GPU work between samples. Invalidate the cached quad list
    // when the harness requests a fresh picture, even at the same tick.
    if (@QUADS@) listen(canvas, "contextrestored", presenter.wake);
    // A valid project name can also be a browser property, such as history.
    window.rendTest = Object.freeze({
      ...(@TYPED@ ? { waiting: () => !!(flags & WAIT) } : {}),
      ...(@QUADS@ ? { pixels: () => presenter.read() } : {}),
      ...(@PACKETS@ ? { packets } : {}),
      snapshot: () => new Uint32Array(buffer, flags & DISPOSABLE ? historyAt + out[VISIBLE] * 4 : runAt, WORDS).slice(),
      stats: () => ({ frames, ticks, workMs, bytes: buffer.byteLength, interval, voices, demo,
        practicing: @PRACTICE@ ? !practice.loss && !practice.seeking : !!(flags & DISPOSABLE),
        recorded: capture.length, watching: !!watch, played, ...(@PRACTICE@ ? { practiceAt: practice.start.at } : {}) }),
    });
  }
  if (@PIECES@ && testing) window.rendPieces = pieces.stats;
  if (@LIBRARY@ && testing) window.rendLibrary = library.stats;
  wait();
  if (@SOUNDS@) ear.fetch(); // the first picture did not wait for them
  if (@PREVIEW@) import(location.origin + "/pixel-preview.mjs").then(({ connect }) => connect({ read, install, presenter, control }));
}

start().catch(fail);
