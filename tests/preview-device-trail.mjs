// Checks that a browser's unsolicited receipts carry the device input behind them, and that the inputs
// with the ticks between them reproduce the game. The host and input code are real. The page, the
// renderer and the game are fakes.
// Usage: node --test tests/preview-device-trail.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender } from "../platform/web/game.mjs";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, HELP = 5, SUSPEND = 6, RESUME = 7;
const RESIZE = 9, SHORTCUT = 10;
const TICK = 1, HELD = 4, POINTER = 5, NEXT = 9, SUSPENDED = 10, TALL_FLAG = 20, SUM = 21; // checkpoint words
const COMMAND = 34, PAUSE = 35, STAGE = 36;
const ANY = 0xffffffff;
const WIDE = [960, 540], TALL = [390, 844];
const FINGER = 0x10001; // what the game sees for browser pointer 1
const FRAME_MS = 1000 / 60;
const OLD_FIELDS = ["type", "id", "revision", "paused", "state", "hash", "draws", "activated", "command"];

let page;
globalThis.trailPage = () => page;
const real = (name) => new URL(`../platform/web/${name}`, import.meta.url);
const stubs = {
  "./game.mjs": `export { frameHash } from "${real("game.mjs")}"; export const loadGame = async () => trailPage().game;`,
  "./renderer.mjs": `export { stageViewport } from "${real("renderer.mjs")}"; export const createRenderer = () => trailPage().renderer;`,
};
registerHooks({
  resolve: (name, context, next) => stubs[name] && !context.parentURL.startsWith("data:")
    ? { url: `data:text/javascript,${encodeURIComponent(stubs[name])}`, shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");

/// Every tick and input changes SUM, so a missing, extra or misplaced one shows.
function fakeGame(schema, rules = {}) {
  return {
    destroy() {},
    frame(input) {
      const [, ticks, op, x, y, pointer] = input;
      if (op === rules.refuse) throw new Error("refused");
      const output = new Uint32Array(OUTPUT_WORDS);
      if (op !== NEW_GAME) output.set(input.subarray(8, 40));
      output[0] = schema;
      output[NEXT] = 1;
      output[TICK] += ticks;
      for (let i = 0; i < ticks; i++) output[SUM] = Math.imul(output[SUM], 31) + 1;
      if (op) output[SUM] = Math.imul(output[SUM], 31) + op + x + y + pointer;
      if (op === DOWN) output.set([1, pointer], HELD);
      if ([UP, CANCEL, SUSPEND, RESIZE].includes(op)) output.fill(0, HELD, POINTER + 1);
      if (op === SUSPEND || op === RESUME) output[SUSPENDED] = op === SUSPEND ? 1 : 0;
      if (op === SHORTCUT) output[COMMAND] = x;
      if (op === HELP) output[PAUSE] = 1;
      if (op === RESIZE) output[TALL_FLAG] = x < y ? 1 : 0;
      if (schema === 3) output.set(output[TALL_FLAG] ? TALL : WIDE, STAGE);
      output[32] = 1;
      output.set([0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0], 40);
      checkOutput(output);
      checkRender(input, output);
      return output;
    },
  };
}

async function open(t, { schema = 3, paused = false } = {}) {
  const reports = [], errors = [], rules = {};
  const box = { left: 0, top: 0, width: WIDE[0], height: WIDE[1] };
  let pending = null, now = 1000, observe;
  const gl = {
    isContextLost: () => false,
    get drawingBufferWidth() { return canvas.width; },
    get drawingBufferHeight() { return canvas.height; },
  };
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl, getBoundingClientRect: () => box, setPointerCapture() {},
  });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false, title: "", hasFocus: () => true });
  const globals = {
    window, document, devicePixelRatio: 1, location: { search: "" },
    requestAnimationFrame: (callback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
    ResizeObserver: class {
      constructor(callback) { observe = callback; }
      observe() {}
      disconnect() {}
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.mock.method(console, "error", (_, error) => errors.push(error.message));
  page = {
    game: fakeGame(schema, rules),
    renderer: {
      draw() {}, destroy() {},
      prepare: async () => ({ dynamicStage: schema === 3, commit() {}, abort() {} }),
    },
  };
  const app = start(canvas, (frame) => reports.push(frame), paused);
  t.after(() => app.destroy());
  const send = (target, type, fields) => target.dispatchEvent(Object.assign(new Event(type), fields));
  const self = {
    rules,
    reports: () => reports.splice(0),
    inputs: () => reports.splice(0).map(({ input }) => input),
    errors: () => errors.splice(0),
    call: (fields) => app.call({
      id: 2, ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2, capture: 0, ...fields,
    }),
    pointer: (type, clientX, clientY) => send(canvas, `pointer${type}`, { pointerId: 1, button: 0, clientX, clientY }),
    key: (key) => send(window, "keydown", { key, repeat: false }),
    blur: () => send(window, "blur"),
    show(on) {
      document.hidden = !on;
      send(document, "visibilitychange");
    },
    resize(width, height) {
      Object.assign(box, { width, height });
      observe([{ devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }] }]);
    },
    frames(count) {
      for (let i = 0; i < count && pending; i++) {
        now += FRAME_MS;
        const callback = pending;
        pending = null;
        callback(now);
      }
    },
  };
  self.loaded = await app.load({ revision: "0123456789abcdef", game: "game" }, 1);
  return self;
}

/// Plays a trail the way a recorder does: idle ticks from the tick difference, then the input.
function replays(loaded, receipts) {
  const game = fakeGame(3);
  let state = Uint32Array.from(loaded.state), paused = loaded.paused ? 1 : 0;
  const play = (ticks, op, x, y, pointer, mode) => {
    const output = game.frame(Uint32Array.of(2, ticks, op, x, y, pointer, ANY, mode, ...state));
    state = output.slice(0, 32);
    paused = mode ^ output[PAUSE];
  };
  for (const { input, state: after, paused: mode } of receipts) {
    // A new game restarts the tick count, and nothing before it matters.
    const idle = input[1] === NEW_GAME ? 0 : after[TICK] - state[TICK] - input[0];
    assert.ok(idle >= 0);
    for (let i = 0; i < idle; i++) play(1, RENDER, 0, 0, 0, paused);
    play(...input);
    assert.deepEqual([Array.from(state), paused], [after, mode ? 1 : 0], `after ${input}`);
  }
}

test("every kind of device input arrives as the request that was sent", async (t) => {
  const page = await open(t, { paused: true });
  const cases = [
    [() => page.pointer("down", 480, 270), [0, DOWN, 480, 270, FINGER, 1]],
    [() => page.pointer("up", -5, 270), [0, UP, ANY, ANY, FINGER, 1]], // released off the stage
    [() => page.key("b"), [0, SHORTCUT, 66, 0, 0, 1]],
    [() => page.key("."), [1, RENDER, 0, 0, 0, 1]],
    [() => page.key(" "), [0, RENDER, 0, 0, 0, 0]],
    [() => page.key(" "), [0, RENDER, 0, 0, 0, 1]],
    [() => page.resize(...TALL), [0, RESIZE, ...TALL, 0, 1]],
    [() => page.key("r"), [0, NEW_GAME, 0, 0, 0, 1]],
    [() => page.frames(1), [0, RESIZE, ...TALL, 0, 1]], // the new game was wide
    [() => page.show(false), [0, SUSPEND, 0, 0, 0, 1]],
    [() => { page.show(true); page.frames(1); }, [0, RESUME, 0, 0, 0, 1]],
  ];
  for (const [act, input] of cases) {
    act();
    assert.deepEqual(page.inputs(), [input]);
  }
  page.pointer("down", 10, 20);
  page.blur();
  assert.deepEqual(page.inputs(), [[0, DOWN, 10, 20, FINGER, 1], [0, CANCEL, 0, 0, 0, 1]]);
});

test("a pause the game asks for keeps the mode that was sent", async (t) => {
  const page = await open(t);
  page.key("h");
  page.key("h");
  assert.deepEqual(page.reports().map(({ input, paused }) => [input, paused]),
    [[[0, HELP, 0, 0, 0, 0], true], [[0, HELP, 0, 0, 0, 1], false]]);
});

test("inputs and the ticks between them reproduce every reported state", async (t) => {
  const page = await open(t);
  page.frames(4);
  page.pointer("down", 100, 100);
  page.frames(3);
  page.pointer("up", 100, 100);
  page.key("t");
  page.frames(7);
  page.resize(...TALL);
  page.frames(2);
  page.key(" ");
  page.frames(5);
  page.key(".");
  page.key("h"); // runs again
  page.frames(6);
  page.show(false);
  page.show(true);
  page.frames(9);
  page.key("r");
  page.frames(5);
  page.key("a");
  const receipts = page.reports();
  assert.equal(receipts.length, 12);
  assert.ok(receipts.at(-1).state[TICK] > 0);
  replays(page.loaded, receipts);
});

test("idle frames, scripted calls and loads report no input", async (t) => {
  const page = await open(t);
  assert.deepEqual(Object.keys(page.loaded), OLD_FIELDS);
  page.frames(30);
  assert.deepEqual(page.reports(), []);
  assert.deepEqual(Object.keys(await page.call({ op: SHORTCUT, x: 66 })), OLD_FIELDS);
  assert.deepEqual(page.reports(), []);
});

test("a refused input is not reported, the cancel that follows is", async (t) => {
  const page = await open(t);
  page.pointer("down", 5, 5);
  page.rules.refuse = UP;
  page.pointer("up", 5, 5);
  assert.deepEqual(page.errors(), ["refused"]);
  page.frames(1);
  assert.deepEqual(page.inputs(), [[0, DOWN, 5, 5, FINGER, 0], [0, CANCEL, 0, 0, 0, 0]]);
});

test("a fixed stage reports exactly what it always did", async (t) => {
  const page = await open(t, { schema: 1 });
  page.key("a"); // two requests, one receipt
  page.key(" ");
  page.key(".");
  page.pointer("down", 100, 100);
  const receipts = page.reports();
  assert.equal(receipts.length, 4);
  for (const receipt of receipts) assert.deepEqual(Object.keys(receipt), OLD_FIELDS);
});
