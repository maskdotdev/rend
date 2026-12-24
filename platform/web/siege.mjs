// Runs The Siege of Emberfall in a canvas. The rules, hit testing and every pixel belong to the Blood
// module. This file owns its memory, the 60 Hz clock and browser input. Like game.mjs it accepts only a
// module without imports, and like host.mjs it stops the clock whenever nothing is moving.
//
// The page builder strips the one module keyword below and inlines the rest as a classic script, so
// everything stays inside this function. The page's CSP needs `wasm-unsafe-eval` for the game.
//
// `canvas` is focusable, 16:9 and has no border or padding. The byte arrays are only read, and only until
// the promise settles. It rejects if the game cannot start. A later failure stops the game on its last
// picture and is rethrown, so the page can show it from the window's "error" event.
//
// Optional onPresent(state, smooth) runs after drawing (including the first frame) and when smooth
// motion changes. Treat the Wasm view as read-only. Do not retain it or call back into the player.
// press(key) accepts a single normalized key from KEYS. Its boolean signals a recognized input,
// even if the battle ignores it. suspend(true) freezes the host clock and input for a page dialog.
// suspend(false) resumes without a catch-up burst. Neither changes the battle or camera.
// snapshot() copies the state and picture. Pass { pixels: false } to skip the image and any pending
// draw. error reports a failure. destroy() releases the buffers.
// The offline page deflates its module and supplies the exact uncompressed size. The streaming
// edition passes a raw module, no codeBytes and a field with { words, readInto(destination) }.
export async function startSiege(canvas, wasmBytes, field, recording, codeBytes, onPresent) {
  "use strict";
  const WIDTH = 1536, HEIGHT = 864;
  const legion = canvas.dataset?.legion !== undefined;
  const grand = canvas.dataset?.grand !== undefined;
  const STATE_WORDS = grand ? 301056 : legion ? 32768 : 16384;
  const CACHE_WORDS = 11 * STATE_WORDS, ART_LIMIT = 512 * 1024, PIXEL_WORDS = WIDTH * HEIGHT;
  const RESULT = 3, MODE = 20, SELECTED = 21; // state words
  const PLAYING = 1;
  const seed = canvas.dataset?.seed;
  if (seed !== undefined && (recording != null || !/^\d+$/.test(seed) || Number(seed) > 0xffffffff)) {
    throw new Error("invalid siege seed");
  }
  const OFFSTAGE = 0xffffffff;
  const ARITIES = {
    siege_reset: 3, siege_prepare: 3, siege_tick: 5, siege_draw: 10, siege_between: 8, siege_event: 7, blood_alloc: 2, blood_free: 2,
  };

  const CLICK = 0, PAUSE = 6, ZOOM = 10, DEMO = 15, HUD = 16, TRACK = 17, LIGHT = 18;
  const SMOOTH = -1; // handled here, never sent to the module
  const KEYS = new Map([
    ["1", 1], ["q", 1], ["2", 2], ["w", 2], ["3", 3], ["e", 3],
    [" ", 4], ["enter", 4], ["p", 4],
    ["r", 5], ["escape", PAUSE], [".", 7], ["a", 8], ["z", 9], ["f", SMOOTH],
  ]);
  if (legion) {
    KEYS.set("v", ZOOM);
    KEYS.set("t", TRACK);
    KEYS.set("h", HUD);
    KEYS.set("l", LIGHT);
    KEYS.set("d", DEMO);
    ["arrowleft", "arrowright", "arrowup", "arrowdown"].forEach((key, i) => KEYS.set(key, 11 + i));
  }
  const EDITABLE = "input, select, textarea, [contenteditable]"; // these keep every key
  const PRESSABLE = "button, a, summary"; // these keep Space and Enter

  const TICKS_PER_MS = 60 / 1000;
  const MAX_BACKLOG = 5; // ticks, the rest of a long stall is dropped
  const START_PHASE = 5 / 12; // keeps tick boundaries away from common refresh rates, see host.mjs

  // Memory

  // Blood already paints the entire image in Wasm. Request a CPU-friendly backing
  // store on the first call. Use ?canvas=auto to measure the browser's default.
  const options = { alpha: false };
  if (new URLSearchParams(window.location?.search).get("canvas") !== "auto") options.willReadFrequently = true;
  const context = canvas.getContext("2d", options);
  if (!context) throw new Error("this browser cannot draw to the canvas");
  const streamed = typeof field.readInto === "function";
  if ((!streamed || codeBytes !== undefined) && typeof DecompressionStream === "undefined") {
    throw new Error("this browser is too old to unpack the game");
  }

  if (codeBytes !== undefined) {
    if (!Number.isInteger(codeBytes) || codeBytes < 8 || codeBytes > 512 * 1024) throw new Error("invalid module size");
    const raw = new Uint8Array(codeBytes);
    await unpack(wasmBytes, raw, "module");
    wasmBytes = raw;
  }
  const module = await WebAssembly.compile(wasmBytes);
  wasmBytes = null;
  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) throw new Error(`game must import nothing, found ${imports[0].module}.${imports[0].name}`);
  let game = (await WebAssembly.instantiate(module, {})).exports; // null once released
  if (!(game.memory instanceof WebAssembly.Memory)) throw new Error("game has no memory");
  for (const [name, arity] of Object.entries(ARITIES)) {
    if (game[name]?.length !== arity) throw new Error(`game has no ${name} with ${arity} parameters`);
  }

  const blocks = []; // [address, bytes] of each buffer
  let error = null;
  let stateAt, artAt, artWords, pixelsAt, cacheAt;
  let buffer, state, image; // the game's memory and our views of it

  function allocate(words) {
    const bytes = words * 4;
    const at = game.blood_alloc(bytes, 16) >>> 0;
    if (at === 0) throw new Error(`game could not allocate ${bytes} bytes`);
    if (at % 16 !== 0 || at + bytes > game.memory.buffer.byteLength) {
      throw new Error(`game placed a buffer at ${at}, unaligned or outside memory`);
    }
    blocks.push([at, bytes]);
    return at;
  }

  function release(cause) {
    // A trap leaves the allocator in an unknown state. The whole instance goes away regardless.
    if (!(cause instanceof WebAssembly.RuntimeError)) {
      for (const [at, bytes] of blocks) game.blood_free(at, bytes);
    }
    game = buffer = state = image = null;
  }

  // Growing memory detaches every earlier view, so look again after each call.
  function look() {
    if (game.memory.buffer === buffer) return;
    buffer = game.memory.buffer;
    state = new Uint32Array(buffer, stateAt, STATE_WORDS);
    image = new ImageData(new Uint8ClampedArray(buffer, pixelsAt, PIXEL_WORDS * 4), WIDTH, HEIGHT);
  }

  function check(name, status) {
    look();
    if (status !== 1) throw new Error(`${name} returned ${status}`);
  }

  // Fill a bounded buffer directly. Small slices keep the decoder from queueing the whole atlas.
  async function unpack(packed, target, name) {
    const SLICE = 65536;
    let from = 0;
    const slices = new ReadableStream({
      pull(controller) {
        if (from >= packed.length) return controller.close();
        controller.enqueue(packed.subarray(from, from + SLICE));
        from += SLICE;
      },
    });
    const reader = slices.pipeThrough(new DecompressionStream("deflate")).getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > target.length) {
        reader.cancel().catch(() => {});
        throw new Error(`${name} is larger than ${target.length} bytes`);
      }
      target.set(value, size);
      size += value.length;
    }
    if (size !== target.length) throw new Error(`${name} has ${size} bytes, expected ${target.length}`);
  }

  // Clock

  let raf = 0;
  let last = -1; // time of the last running frame, or -1 to start without elapsed time
  let phase = START_PHASE; // ticks owed, including a fraction
  let dirty = true; // the canvas is behind the state or the pointer
  let aimX = OFFSTAGE, aimY = OFFSTAGE;
  let smooth = grand, halfway = false, suspended = false;
  const title = document.title;
  if (smooth) document.title = title + " · Smooth";

  const running = () => state[MODE] === PLAYING && state[RESULT] === 0;

  function wake() {
    if (!running()) {
      last = -1;
      halfway = false;
      phase = START_PHASE;
    }
    if (!raf && !suspended && (dirty || running())) raf = requestAnimationFrame(frame);
  }

  function advance(now) {
    if (last < 0) last = now;
    phase += Math.max(now - last, 0) * TICKS_PER_MS;
    last = now;
    // Cap whole ticks only. Clamping the fraction causes the clock to drift at exactly 12 Hz.
    const due = Math.floor(phase);
    if (due === 0) {
      // A fast display gets at most one extra pose. The next whole tick is always authoritative.
      if (smooth && !halfway && phase >= START_PHASE + 0.25) {
        halfway = true;
        dirty = true;
      }
      return;
    }
    halfway = false;
    phase -= due;
    const ticks = Math.min(due, MAX_BACKLOG);
    check("siege_tick", game.siege_tick(ticks, stateAt, STATE_WORDS, cacheAt, CACHE_WORDS));
    dirty = true;
  }

  function draw() {
    if (halfway) {
      check("siege_between", game.siege_between(stateAt, STATE_WORDS, artAt, artWords,
        aimX, aimY, pixelsAt, PIXEL_WORDS));
    } else {
      check("siege_draw", game.siege_draw(stateAt, STATE_WORDS, artAt, artWords,
        state[MODE], state[SELECTED], aimX, aimY, pixelsAt, PIXEL_WORDS));
    }
    context.putImageData(image, 0, 0);
    dirty = false;
    onPresent?.(state, smooth);
  }

  const listeners = new AbortController();

  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
    listeners.abort();
  }

  // Wraps everything that runs after the start. The first failure ends the game.
  const guard = (work) => (argument) => {
    try {
      work(argument);
    } catch (cause) {
      error = cause;
      stop();
      throw cause;
    }
  };

  const frame = guard((now) => {
    raf = 0;
    if (running()) advance(now);
    if (dirty) draw();
    wake();
  });

  // Input

  function send(kind, x = 0, y = 0) {
    if (suspended) return;
    const status = game.siege_event(kind, x, y, stateAt, STATE_WORDS, cacheAt, CACHE_WORDS);
    if (status === 2) { // valid, with nothing to do
      look();
    } else {
      check("siege_event", status);
      dirty = true;
    }
    wake();
  }

  function act(kind) {
    if (kind === SMOOTH) {
      smooth = !smooth;
      document.title = smooth ? title + " · Smooth" : title;
      if (halfway) { halfway = false; dirty = true; wake(); }
      onPresent?.(state, smooth);
      return;
    }
    if ((kind === ZOOM || kind === TRACK) && aimX !== OFFSTAGE) send(kind, aimX, aimY);
    else send(kind);
  }

  const pressKey = guard(act);

  function aim(x, y) {
    if (x === aimX && y === aimY) return;
    aimX = x;
    aimY = y;
    if (!running()) return; // Menus and intermissions have no target marker.
    dirty = true;
    wake();
  }

  // Aims at the pointer. Returns whether it is on the stage, which a captured touch can leave.
  function follow(event) {
    const box = canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX - box.left) * WIDTH / box.width);
    const y = Math.floor((event.clientY - box.top) * HEIGHT / box.height);
    const inside = x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
    if (inside) aim(x, y);
    else aim(OFFSTAGE, OFFSTAGE);
    return inside;
  }

  // The letter a key types, or the key's position when the layout has no such letter or digit there.
  function keyName({ key, code }) {
    if (code === "Period" && key > "\u007f") return ".";
    if (/^Digit[123]$/.test(code) || key > "\u007f") return code.replace(/^(Key|Digit)/, "").toLowerCase();
    return key.toLowerCase();
  }

  function attach() {
    const listen = (target, type, handler) =>
      target.addEventListener(type, guard(handler), { signal: listeners.signal });

    // Presses count on the way down. Nothing is ever held, so a lost pointer only clears the aim.
    // Extra fingers are not primary. Control-click is the secondary button on a Mac.
    listen(canvas, "pointerdown", (event) => {
      if (suspended || !event.isPrimary) return;
      if (legion && (event.button === 2 || (event.button === 0 && event.ctrlKey))) {
        event.preventDefault();
        if (follow(event)) send(ZOOM, aimX, aimY);
        return;
      }
      if (event.button !== 0 || event.ctrlKey) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true }); // takes Space and Enter back from a page button
      if (follow(event)) send(CLICK, aimX, aimY);
    });
    listen(canvas, "pointermove", (event) => { if (!suspended && event.isPrimary) follow(event); });
    for (const type of ["pointerleave", "pointercancel", "lostpointercapture"]) {
      listen(canvas, type, (event) => { if (event.isPrimary) aim(OFFSTAGE, OFFSTAGE); });
    }
    listen(canvas, "contextmenu", (event) => event.preventDefault()); // also a long press

    listen(window, "keydown", (event) => {
      if (suspended || event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest?.(EDITABLE)) return;
      const kind = KEYS.get(keyName(event));
      if (kind === undefined) return;
      if ((event.key === " " || event.key === "Enter") && event.target.closest?.(PRESSABLE)) return;
      event.preventDefault();
      if (event.repeat && (kind <= ZOOM || kind >= DEMO)) return;
      act(kind);
    });

    const pause = () => { if (running()) send(PAUSE); };
    listen(window, "blur", pause);
    listen(document, "visibilitychange", () => { if (document.hidden) pause(); });

    // The browser may lose the picture while the game is idle.
    listen(canvas, "contextrestored", () => {
      dirty = true;
      wake();
    });
  }

  // Start

  try {
    if (!streamed && field.byteLength <= 4) throw new Error("truncated art header");
    artWords = streamed ? field.words : new DataView(field.buffer, field.byteOffset, 4).getUint32(0, true);
    if (!Number.isInteger(artWords) || artWords < 1 || artWords > ART_LIMIT) throw new Error("invalid art size");
    game.__wasm_call_ctors?.();
    stateAt = allocate(STATE_WORDS);
    artAt = allocate(artWords);
    pixelsAt = allocate(PIXEL_WORDS);
    cacheAt = allocate(CACHE_WORDS);
    new Uint32Array(game.memory.buffer, cacheAt, CACHE_WORDS).fill(0);
    look();
    const target = new Uint8Array(game.memory.buffer, artAt, artWords * 4);
    if (streamed) await field.readInto(target);
    else await unpack(field.subarray(4), target, "art");
    field = null;
    check("siege_prepare", game.siege_prepare(artAt, artWords, 0)); // Canvas displays RGBA.
    check("siege_reset", game.siege_reset(Number(seed ?? 1234), stateAt, STATE_WORDS));
    if (recording != null) {
      if (!(recording instanceof Uint8Array) || recording.length < 12 || recording.length > 372 || recording.length % 4) {
        throw new Error("invalid replay length");
      }
      const tape = allocate(recording.length / 4);
      new Uint8Array(game.memory.buffer, tape, recording.length).set(recording);
      check("siege_watch", game.siege_watch(tape, recording.length / 4, stateAt, STATE_WORDS));
    }
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    canvas.style.touchAction = "none"; // otherwise a drag scrolls the page and cancels the touch
    if (canvas.dataset?.demo !== undefined) {
      if (!legion || recording != null) throw new Error("the demo needs a fresh Legion battle");
      send(DEMO);
    }
    draw();
    attach();
  } catch (cause) {
    stop();
    release(cause);
    throw cause;
  }

  return {
    get error() { return error; },

    snapshot({ pixels = true } = {}) {
      if (!game) throw new Error("the siege was destroyed");
      if (!pixels) { look(); return { state: state.slice() }; }
      if (dirty && !error) guard(draw)(); // so that the pixels belong to the state
      look();
      return { state: state.slice(), pixels: new Uint8Array(buffer, pixelsAt, PIXEL_WORDS * 4).slice() };
    },

    press(key) {
      const kind = KEYS.get(key);
      if (kind === undefined || suspended || listeners.signal.aborted) return false;
      pressKey(kind);
      return true;
    },

    suspend(on) {
      if (suspended === !!on || listeners.signal.aborted) return;
      suspended = !!on;
      cancelAnimationFrame(raf);
      raf = 0;
      last = -1; // time spent suspended does not count
      wake();
    },

    destroy() {
      if (!game) return;
      stop();
      if (smooth) document.title = title;
      release(error);
    },
  };
}
