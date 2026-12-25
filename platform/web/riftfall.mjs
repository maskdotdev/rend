// Runs Riftfall in a canvas. The rules, the interface and every pixel belong to the Blood module.
// This file owns its memory, the 60 Hz clock, input, sound and the local save.
//
// The data block contains a bare zlib stream for Wasm, then a 4-byte raw length
// followed by a zlib stream for the art. Only a saved replay adds a separate tape.
//
// Options, in the query or the hash: seed=N, demo, test. Seeded and test sessions are reproducible,
// so they neither read nor write the save. A demo starts from an empty profile and keeps nothing.
const packedLength = Number("@LENGTH@"), codeLength = Number("@CODE@");
const recording = "@TAPE@";

const WIDTH = 960, HEIGHT = 540, PIXELS = WIDTH * HEIGHT, WORDS = 16384;
const ART_MAGIC = 0x31544652, ART_VERSION = 5, ART_LIMIT = 6 * 1024 * 1024;
const SOUND_TABLE = 24, SOUND_COUNT = 12, SOUND_RATE = 22050, MAX_VOICES = 16;
const SAVE = "fractara.riftfall.profile";

// State words and modes
const MODE = 0, TIME = 3, AGE = 4, ROOM = 5, MUTE = 9, CUES = 12;
const HOME = 0, PLAY = 1, DRAFT = 2, PAUSE = 3, LOSS = 4, WIN = 5;

// Input bits
const LEFT = 1, RIGHT = 2, UPWARD = 4, DOWN = 8, STRIKE = 16, EVADE = 32, FLARE = 64, ENTER = 128, BACK = 256;
const ONE = 512, TWO = 1024, THREE = 2048, MOUSE = 4096, QUIET = 8192, BLUR = 65536, POINT = 131072;
const KEYS = {
  ArrowLeft: LEFT, KeyA: LEFT, ArrowRight: RIGHT, KeyD: RIGHT,
  ArrowUp: UPWARD, KeyW: UPWARD, ArrowDown: DOWN, KeyS: DOWN,
  KeyZ: STRIKE, KeyJ: STRIKE, KeyX: EVADE, KeyK: EVADE, Space: EVADE, KeyC: FLARE, KeyL: FLARE,
  Enter: ENTER, NumpadEnter: ENTER, Escape: BACK, KeyP: BACK, KeyM: QUIET, KeyR: 16384, KeyB: 32768,
  Digit1: ONE, Digit2: TWO, Digit3: THREE, Numpad1: ONE, Numpad2: TWO, Numpad3: THREE,
};

const TICKS_PER_MS = 60 / 1000;
const MAX_TICKS = 5; // per frame, the rest of a long stall is dropped
const START_PHASE = 5 / 12; // keeps tick boundaries away from common refresh rates
const SMOOTH_BELOW = 15; // ms between frames, slower displays show whole ticks
const DEMO_HOLD = 180; // ticks a demo stays on its result
const STICK_DEAD = 12, STICK_REACH = 56; // game pixels
const PAD_DEAD = 0.45, PAD_BUTTONS = 0xfff; // every button except the directional pad
const padLayout = (a, b, start) => [
  a, b, STRIKE, FLARE, FLARE, EVADE, FLARE, STRIKE, 0, start, 0, 0, UPWARD, DOWN, LEFT, RIGHT,
];
const PAD_PLAY = padLayout(EVADE, FLARE, BACK);
const PAD_MENU = padLayout(ENTER, BACK, ENTER);
const PAD_PAUSE = padLayout(ENTER, BACK, BACK);

const canvas = document.getElementById("game");
const failure = document.getElementById("failure");
const app = document.getElementById("app");

const query = new URLSearchParams(location.search), hash = new URLSearchParams(location.hash.slice(1));
const option = (name) => query.get(name) ?? hash.get(name);
const seedText = option("seed") ?? "";
const seeded = /^\d+$/.test(seedText) && Number(seedText) <= 0xffffffff;
let seed = seeded ? Number(seedText) : crypto.getRandomValues(new Uint32Array(1))[0];
const testing = option("test") !== null;
let demo = option("demo") !== null || "@DEMO@" === "1";
const persistent = !seeded && !testing && !demo && !recording;
let watch, capture, played = 0;
let exhausted = false;
const navigatorKeys = new Set(["KeyF", "KeyV"]);

// Memory

let context, game, artWords;
let stateAt, previousAt, artAt, wallAt, pixelsAt;
let runAt, journalAt, journalWords, run, fork;
let buffer, state, previous, picture; // the game's memory and our views of it
let light = 0; // rf_light packs a rewind generation, history length and practice mode.
const waiting = () => (light & 255) === 2;

function allocate(words) {
  const at = game.blood_alloc(words * 4, 16) >>> 0;
  if (at === 0 || at % 16 !== 0) throw new Error(`could not allocate ${words * 4} bytes`);
  return at;
}

// Growing memory detaches every earlier view, so look again after each call.
function look() {
  if (game.memory.buffer === buffer) return;
  buffer = game.memory.buffer;
  run = new Uint32Array(buffer, runAt, WORDS);
  fork = new Uint32Array(buffer, journalAt + WORDS * 4, WORDS);
  state = stateAt === runAt ? run : fork;
  previous = new Uint32Array(buffer, previousAt, WORDS);
  picture = new ImageData(new Uint8ClampedArray(buffer, pixelsAt, PIXELS * 4), WIDTH, HEIGHT);
}

function ask(name, ...values) {
  const result = game[name](...values) >>> 0;
  look();
  return result;
}

function call(name, ...values) {
  const status = ask(name, ...values);
  if (status !== 1) throw new Error(`${name} returned ${status}`);
}

function decode(text) {
  const binary = atob(text), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function inflate(packed) {
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unpackArt(packed) {
  const size = packed.length > 4 ? new DataView(packed.buffer, packed.byteOffset).getUint32(0, true) : 0;
  const smallest = (SOUND_TABLE + 2 * SOUND_COUNT) * 4;
  if (size < smallest || size > ART_LIMIT || size % 4 !== 0) throw new Error("invalid art size");
  const raw = await inflate(packed.subarray(4));
  if (raw.length !== size) throw new Error(`art has ${raw.length} bytes, expected ${size}`);
  const [magic, words, version] = new Uint32Array(raw.buffer, 0, 3);
  if (magic !== ART_MAGIC || words !== size / 4 || version !== ART_VERSION) throw new Error("invalid art header");
  return raw;
}

// Save

function load() {
  if (!persistent) return 0;
  try {
    const profile = Number(localStorage.getItem(SAVE));
    return Number.isInteger(profile) && profile >= 0 && profile <= 0xffffffff ? profile : 0;
  } catch { return 0; } // storage may be blocked, for example on file://
}

let saved = load();

function save() {
  if (demo || watch) return;
  const profile = ask("rf_profile", runAt, WORDS);
  if (profile === saved) return;
  saved = profile;
  if (persistent) try { localStorage.setItem(SAVE, String(profile)); } catch { /* play on without a save */ }
}

// Sound

let audio = null, volume, sounds = [], voices = 0;

function readSound(index) {
  const art = new Uint32Array(game.memory.buffer, artAt, artWords);
  const offset = art[SOUND_TABLE + 2 * index], count = art[SOUND_TABLE + 1 + 2 * index];
  if (count === 0 || offset + Math.ceil(count / 2) > artWords) return null;
  const samples = new Int16Array(art.buffer, artAt + offset * 4, count);
  const sound = audio.createBuffer(1, count, SOUND_RATE);
  const output = sound.getChannelData(0);
  for (let i = 0; i < count; i++) output[i] = samples[i] / 32768;
  return sound;
}

// Browsers only start sound from a gesture. A device without sound must not stop the game.
function unlock() {
  try {
    if (!audio) {
      audio = new (window.AudioContext ?? window.webkitAudioContext)();
      volume = audio.createGain();
      volume.gain.value = 0.6;
      volume.connect(audio.destination);
      sounds = Array.from({ length: SOUND_COUNT }, (_, index) => readSound(index));
    }
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch { audio = null; }
}

function play(cues, delay) {
  if (!audio || state[MUTE]) return;
  for (let i = 0; i < SOUND_COUNT; i++) {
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
const contacts = new Map(); // fingers in combat, by pointer id
let tapped = 0; // presses the game has not seen yet, even if already released
let sent = 0; // bits of the last tick
let px = 0, py = 0, buttons = 0, striking = false;
let iconPressed = false, focused = true;
let padKeys = 0, padLock = PAD_BUTTONS; // locked buttons do nothing until released

// Forgets presses made for another screen, so that a menu click never becomes a strike.
function release() {
  contacts.clear();
  striking = false;
  tapped = 0;
  padLock = PAD_BUTTONS;
}

function interrupt() {
  down.clear();
  release();
  last = -1;
  if (!demo && !watch && state[MODE] === PLAY) tapped = BLUR;
}

// Eight directions, or 0 inside the dead zone.
function heading(x, y, dead) {
  if (Math.hypot(x, y) < dead) return 0;
  const across = Math.abs(y) * Math.SQRT2 - Math.abs(y), along = Math.abs(x) * Math.SQRT2 - Math.abs(x);
  return (x < -across ? LEFT : x > across ? RIGHT : 0) | (y < -along ? UPWARD : y > along ? DOWN : 0);
}

function readPads() {
  if (demo || watch || !focused) return 0;
  let pads, pressed = 0, keys = 0;
  try { pads = navigator.getGamepads?.(); } catch { return 0; }
  if (!pads) return 0;
  for (const pad of pads) {
    if (!pad?.connected || pad.mapping !== "standard") continue;
    for (let i = 0; i < 16; i++) if (pad.buttons[i]?.pressed) pressed |= 1 << i;
    keys |= heading(pad.axes[0], pad.axes[1], PAD_DEAD);
  }
  padLock &= pressed;
  pressed &= ~padLock;
  if (!pressed) return keys;
  const map = state[MODE] === PLAY ? PAD_PLAY : state[MODE] === PAUSE ? PAD_PAUSE : PAD_MENU;
  for (let i = 0; i < map.length; i++) if (pressed >> i & 1) keys |= map[i];
  return keys;
}

// A second press of a bit the game still sees as held needs one tick without it.
function nextKeys() {
  let held = padKeys | (striking ? MOUSE : 0);
  for (const code of down) held |= KEYS[code];
  for (const contact of contacts.values()) held |= contact.keys;
  const again = tapped & sent & ~POINT;
  sent = (held | tapped) & ~again;
  tapped = again;
  return sent;
}

function locate(event) {
  const box = canvas.getBoundingClientRect();
  const scale = Math.min(box.width / WIDTH, box.height / HEIGHT);
  const x = Math.floor((event.clientX - box.left - (box.width - WIDTH * scale) / 2) / scale);
  const y = Math.floor((event.clientY - box.top - (box.height - HEIGHT * scale) / 2) / scale);
  return {
    x: Math.min(Math.max(x, 0), WIDTH - 1),
    y: Math.min(Math.max(y, 0), HEIGHT - 1),
    inside: x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT,
  };
}

const onFullscreenIcon = ({ x, y }) => state[MODE] === HOME && x >= 900 && y < 60;

function toggleFullscreen() {
  const change = document.fullscreenElement ? document.exitFullscreen() : app.requestFullscreen?.();
  change?.catch(() => {});
}

// Returns whether the press belongs to the game.
function click(point) {
  iconPressed = onFullscreenIcon(point);
  if (iconPressed) return false;
  px = point.x;
  py = point.y;
  tapped |= MOUSE | POINT;
  return true;
}

// While one button is held, the others arrive as moves with a button number.
function mouse(event) {
  const fresh = event.button < 0 ? 0 : event.buttons & ~buttons;
  buttons = event.buttons;
  if (!(buttons & 1)) striking = false;
  const point = locate(event);
  if (!point.inside && !striking) return;
  if (demo || watch) { if (fresh) takeOver(); return; }
  if (point.x !== px || point.y !== py) {
    px = point.x;
    py = point.y;
    tapped |= POINT;
  }
  if (fresh & 2 || (fresh & 1 && event.ctrlKey)) tapped |= FLARE; // control-click on a Mac
  else if (fresh & 1) striking = click(point);
}

function touch(event) {
  const point = locate(event), { x, y } = point;
  if (event.type === "pointermove") {
    const contact = contacts.get(event.pointerId);
    if (!contact?.stick) return;
    const dx = x - contact.x, dy = y - contact.y, length = Math.hypot(dx, dy);
    contact.keys = heading(dx, dy, STICK_DEAD);
    if (length > STICK_REACH) { // the center follows, so turning back is immediate
      contact.x = x - dx * STICK_REACH / length;
      contact.y = y - dy * STICK_REACH / length;
    }
  } else if (event.type === "pointerup") {
    contacts.delete(event.pointerId);
  } else if (point.inside) {
    if (demo || watch) return takeOver();
    if (state[MODE] !== PLAY || (x >= 901 && y < 66) ||
        (state === fork && x >= 664 && x < 940 && y >= 484 && y < 526)) return click(point);
    const onButtons = Math.abs(x - 480) <= 85 && Math.abs(y - 484) <= 34;
    const stick = !onButtons && x < WIDTH / 2;
    const keys = onButtons ? [STRIKE, EVADE, FLARE][Math.round((x - 423) / 57)] : stick ? 0 : STRIKE;
    tapped |= keys;
    contacts.set(event.pointerId, { x, y, stick, keys });
  }
}

// Clock

let raf = 0, last = -1, phase = START_PHASE; // ticks owed, including a fraction
let interval = 1000 / 60; // smoothed ms between frames
let dirty = true, unseen = 0, shownAlpha = 256, shownWall = -1, loadedWall = false;
let frames = 0, ticks = 0, workMs = 0, wholeAtTick = -1;

function restart(profile) {
  light = 0;
  stateAt = runAt;
  state = run;
  const version = watch?.version ?? 2;
  call("rf_log_reset", version, journalAt, journalWords);
  call("rf_reset", seed, profile, stateAt, WORDS);
  previous.set(state);
  played = sent = 0;
  exhausted = false;
  capture = new Tape(seed, ask("rf_profile", stateAt, WORDS), version);
  dirty = true;
}

function takeOver(home = false) {
  demo = false;
  watch = null;
  if (home) restart(saved);
  down.clear();
  release();
  sent = state[11];
}

function download() {
  if (exhausted) {
    window.alert("This session exceeded the one-hour replay limit. Reopen the game to start another recording.");
    return;
  }
  if (!capture?.length) return;
  const blob = new Blob([capture.encode(run)], { type: "application/octet-stream" });
  const link = document.createElement("a");
  link.download = "Riftfall-" + seed + "-" + capture.length + ".rfr";
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function step(delay) {
  const over = state[MODE] === LOSS || state[MODE] === WIN;
  if (demo && over && state[AGE] >= DEMO_HOLD) return restart(0);
  const before = light, wasMuted = state[MUTE];
  if (!waiting()) previous.set(state);
  let keys, x = 0, y = 0;
  if (watch) {
    [keys, x, y] = watch.at(played++);
  } else if (demo) {
    // Let a spectator see each choice, without slowing headless runs.
    const reading = state[MODE] === DRAFT && state[AGE] < 95;
    keys = reading || over ? 0 : ask("rf_agent", stateAt, WORDS, 6); // duelist
  } else {
    keys = nextKeys();
    x = px;
    y = py;
  }
  const result = ask("rf_live", keys, x, y, Number(!watch && !demo), runAt, WORDS, journalAt, journalWords);
  if (result < 1 || result > 3) throw Error("The game refused an input.");
  // Only a real tick advances the recording and profile. A practice world
  // is disposable even when the player wins the entire run there.
  state = result === 2 ? fork : run;
  stateAt = state.byteOffset;
  light = result === 2 ? ask("rf_light", journalAt, journalWords) : 0;
  if (result === 1 && !exhausted) exhausted = !capture.append(keys, x, y);
  if (watch && played === watch.length) {
    if (worldHash(state) !== watch.finalHash) throw Error("Replay diverged from the recorded state.");
    takeOver();
  }
  ticks++;
  if (volume && state[MUTE] !== wasMuted) volume.gain.value = state[MUTE] ? 0 : 0.6;
  if (result !== 3) play(state[CUES], delay);
  // Even two positions in the same room can belong to unrelated timelines.
  const jumped = (light === 0) !== (before === 0) || (before >>> 16) !== (light >>> 16);
  const moved = jumped || state[MODE] !== previous[MODE];
  if (jumped) previous.set(state);
  if (moved) release();
  if (moved || (!waiting() && keys !== 0)) dirty = true;
}

function draw(alpha) {
  const wall = ask("rf_room", stateAt, WORDS);
  if (wall !== shownWall) {
    call("rf_wall", wall, artAt, artWords, wallAt, PIXELS);
    loadedWall = true;
  }
  shownWall = wall;
  call("rf_screen", stateAt, WORDS, previousAt, WORDS, artAt, artWords, wallAt, PIXELS, alpha,
    journalAt, journalWords, pixelsAt, PIXELS);
  context.putImageData(picture, 0, 0);
  shownAlpha = alpha;
  unseen = 0;
  dirty = false;
  frames++;
}

const frame = guard((now) => {
  const begun = performance.now();
  const elapsed = last < 0 ? 0 : Math.max(now - last, 0);
  last = now;
  // A one-off decode counts towards simulation time. Leave it out of the
  // display cadence estimate so interpolation survives a room change.
  if (!loadedWall && elapsed > 0 && elapsed < 100) interval += (elapsed - interval) / 10;
  loadedWall = false;
  const pad = readPads();
  tapped |= pad & ~padKeys;
  padKeys = pad;

  phase += elapsed * TICKS_PER_MS;
  const due = Math.floor(phase), count = Math.min(due, MAX_TICKS);
  phase -= due;
  for (let i = 0; i < count; i++) step(i / 60);
  if (count > 0 && state === run) save();
  unseen += count;

  const fighting = state[MODE] === PLAY;
  const smooth = fighting && interval < SMOOTH_BELOW && previous[MODE] === PLAY
    && previous[ROOM] === state[ROOM] && state[TIME] - previous[TIME] === 1;
  // A display can move between refresh rates. Never re-interpolate a tick
  // that has already been shown at its final position.
  const alpha = smooth && ticks !== wholeAtTick ? Math.floor(phase * 256) : 256;
  if (alpha === 256) wholeAtTick = ticks;
  if (dirty || (!waiting() && (fighting ? count > 0 || alpha !== shownAlpha : unseen >= 2))) draw(alpha);
  workMs += performance.now() - begun;
  raf = requestAnimationFrame(frame);
});

// Start and failure

const listeners = new AbortController();

function fail(cause) {
  cancelAnimationFrame(raf);
  listeners.abort();
  console.error(cause);
  failure.textContent = `Riftfall had to stop. ${cause?.message ?? cause}`;
  failure.hidden = false;
}

function guard(work) {
  return (argument) => { try { work(argument); } catch (cause) { fail(cause); } };
}

function attach() {
  const listen = (target, types, work) => {
    for (const type of types.split(" ")) target.addEventListener(type, guard(work), { signal: listeners.signal });
  };
  listen(window, "pointerdown pointerup keydown", unlock);
  listen(canvas, "pointerdown pointermove pointerup", (event) => {
    if (event.type === "pointerdown") {
      iconPressed = false;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    }
    if (event.pointerType === "touch") touch(event);
    else mouse(event);
  });
  listen(canvas, "pointercancel lostpointercapture", (event) => {
    contacts.delete(event.pointerId);
    if (event.pointerType !== "touch") { buttons = 0; striking = false; }
  });
  listen(canvas, "click", (event) => { // fullscreen needs a completed click on touch screens
    if (iconPressed && onFullscreenIcon(locate(event))) toggleFullscreen();
    iconPressed = false;
  });
  listen(canvas, "contextmenu", (event) => event.preventDefault());
  listen(canvas, "contextrestored", () => { dirty = true; });

  listen(window, "keydown", (event) => {
    const { code, repeat } = event, key = KEYS[code];
    if (event.ctrlKey || event.metaKey || event.altKey || (!key && !navigatorKeys.has(code))) return;
    if (code === "Escape" && document.fullscreenElement) return; // leaving fullscreen already pauses
    event.preventDefault();
    if (repeat || down.has(code)) return;
    if (code === "KeyF") return toggleFullscreen();
    if (code === "KeyV") return download();
    if (demo || watch) {
      if (key === ENTER || code === "Escape") takeOver(code === "Escape");
      return;
    }
    down.add(code);
    tapped |= key;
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
    last = -1; // hidden time does not count
    (document.hidden ? audio?.suspend() : audio?.resume())?.catch(() => {});
  });
}

async function start() {
  context = canvas.getContext("2d", { alpha: false, willReadFrequently: true }); // frames come from the CPU
  if (!context) throw new Error("This browser cannot draw to the canvas.");
  if (typeof DecompressionStream === "undefined") throw new Error("This browser is too old to unpack the game.");
  const el = document.getElementById("bundle");
  const data = unpack(el.textContent, packedLength);
  el.remove();
  const [code, art] = await Promise.all([inflate(data.subarray(0, codeLength)), unpackArt(data.subarray(codeLength))]);
  game = (await WebAssembly.instantiate(code, {})).instance.exports;
  game.__wasm_call_ctors();
  artWords = art.length / 4;
  journalWords = game.rf_log_words();
  [runAt, previousAt, artAt, wallAt, pixelsAt, journalAt] =
    [WORDS, WORDS, artWords, PIXELS, PIXELS, journalWords].map(allocate);
  stateAt = runAt;
  look();
  new Uint8Array(buffer, artAt, art.length).set(art);
  call("rf_prepare", artAt, artWords, wallAt, PIXELS);
  if (recording) {
    watch = openTape(await inflate(decode(recording)));
    seed = watch.seed;
    demo = false;
  }
  restart(watch ? watch.profile : demo ? 0 : saved);
  if ("@REMATCH@" === "1") {
    // Reproduce the loss including its input journal, before the first frame.
    while (watch) step(0);
    if (state[MODE] !== LOSS) throw Error("Last Light requires a defeat.");
  }
  draw(256);
  attach();
  if (testing) {
    window.riftfall = Object.freeze({
      snapshot: () => state.slice(),
      stats: () => ({ frames, ticks, workMs, bytes: buffer.byteLength, interval, voices, demo,
        practicing: state === fork, recorded: capture.length, watching: !!watch, played, mode: state[MODE], combat: state[TIME], room: state[ROOM] }),
    });
  }
  raf = requestAnimationFrame(frame);
}

start().catch(fail);
