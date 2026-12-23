// Drives the real web host and its input code with fake devices, and checks what reaches the game.
// Usage: node --test tests/preview-input.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, SUSPEND = 6, RESUME = 7;
const HELD = 4, POINTER = 5, SUSPENDED = 10; // checkpoint words
const OFFSTAGE = 0xffffffff;
const LEFT = [345, 290], RIGHT = [615, 290];

// The host's game loader and renderer need WebAssembly and WebGL. Replace only those.
let fakes;
globalThis.previewFakes = () => fakes;
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  "./game.mjs": stub(`export const frameHash = () => "";
    export const loadGame = async () => previewFakes().game;`),
  "./renderer.mjs": stub("export const createRenderer = () => previewFakes().renderer;"),
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");

/// The capture rules of docs/preview-protocol.md, with one control covering the stage.
function fakeGame(calls) {
  return {
    destroy() {},
    frame(input) {
      const [, ticks, op, x, y, pointer, , paused] = input;
      calls.push({ op, x, y, pointer, ticks, paused });
      const output = new Uint32Array(12328);
      output.set(input.subarray(8, 40));
      output[0] = 1;
      output[1] += ticks;
      const mine = output[POINTER] === pointer;
      if (op === DOWN && !output[HELD] && !output[SUSPENDED] && x !== OFFSTAGE) {
        output[HELD] = 1;
        output[POINTER] = pointer;
      }
      if ((op === UP && mine) || (op === CANCEL && (mine || !pointer)) || op === SUSPEND) {
        output[HELD] = output[POINTER] = 0;
      }
      if (op === SUSPEND) output[SUSPENDED] = 1;
      if (op === RESUME) output[SUSPENDED] = 0;
      output[32] = 1;
      return output;
    },
  };
}

/// A page with a running game. `box` is the canvas in CSS pixels.
async function open(t, box = { left: 0, top: 0, width: 960, height: 540 }, density = 1) {
  const calls = [], errors = [], captured = [];
  let pending = null, now = 1000, state;
  fakes = {
    game: fakeGame(calls),
    renderer: {
      prepare: async () => ({ commit() {}, abort() {} }),
      draw: (output) => { state = output.slice(0, 32); },
      destroy() {},
    },
  };
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => ({ isContextLost: () => false }),
    getBoundingClientRect: () => box,
    setPointerCapture: (id) => captured.push(id),
  });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    hidden: false, title: "", focused: true, hasFocus: () => document.focused,
  });
  const navigator = { pads: [], getGamepads: () => navigator.pads };
  const globals = {
    window, document, navigator, location: { search: "" }, devicePixelRatio: density,
    requestAnimationFrame: (callback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.mock.method(console, "error", (...args) => errors.push(args));

  const app = start(canvas, () => {});
  t.after(() => {
    app.destroy();
    assert.deepEqual(errors, []);
  });
  await app.load({ revision: "0123456789abcdef", game: "game" }, 1);

  const send = (target, type, fields) => {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    target.dispatchEvent(event);
    return event;
  };
  return {
    app, canvas, captured, document, navigator,
    held: () => state[POINTER],
    suspended: () => state[SUSPENDED] === 1,
    /// Inputs the game received since the last look, without plain rendering.
    inputs: () => calls.splice(0).filter(({ op }) => op !== RENDER),
    calls: () => calls.splice(0),
    /// A pointer event, by default the main button or a finger at the canvas centre.
    pointer: (type, pointerId, fields) => send(canvas, `pointer${type}`, {
      pointerId, button: 0, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, ...fields,
    }),
    lostCapture: (pointerId) => send(canvas, "lostpointercapture", { pointerId }),
    key: (key, fields) => send(window, "keydown", { key, repeat: false, ...fields }),
    connect: () => send(window, "gamepadconnected"),
    focus(on) {
      document.focused = on;
      send(window, on ? "focus" : "blur");
    },
    show(on) {
      document.hidden = !on;
      send(document, "visibilitychange");
    },
    /// Runs one display frame, if the host asked for one.
    frame(elapsed = 1000 / 60) {
      now += elapsed;
      const callback = pending;
      pending = null;
      callback?.(now);
    },
  };
}

const ops = (inputs) => inputs.map(({ op }) => op);
const places = (inputs, op = DOWN) => inputs.filter((i) => i.op === op).map(({ x, y }) => [x, y]);
const pad = (...pressed) => ({
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })),
});

// Pointers

const BOXES = [
  ["wide", { left: 10.5, top: 3.25, width: 1279.5, height: 501.5 }, 2],
  ["tall", { left: 0, top: 47, width: 375, height: 667 }, 3],
  ["fractional", { left: 0.5, top: 0, width: 853.5, height: 480.5 }, 2],
];
for (const [name, box, density] of BOXES) {
  test(`a ${name} letterbox at density ${density} maps to stage pixels`, async (t) => {
    const page = await open(t, box, density);
    const scale = Math.min(box.width / 960, box.height / 540);
    const barX = (box.width - 960 * scale) / 2, barY = (box.height - 540 * scale) / 2;
    // The middle of a stage pixel, in CSS pixels.
    const at = (x, y) => ({
      clientX: box.left + barX + (x + 0.5) * scale, clientY: box.top + barY + (y + 0.5) * scale,
    });
    const click = (x, y) => {
      page.pointer("down", 1, at(x, y));
      page.pointer("up", 1, at(x, y));
      return page.inputs().map((input) => [input.x, input.y]);
    };
    for (const spot of [[0, 0], [959, 0], [0, 539], [959, 539], LEFT, RIGHT]) {
      assert.deepEqual(click(...spot), [spot, spot]);
    }
    const bar = [OFFSTAGE, OFFSTAGE];
    for (const spot of [[-1, 270], [960, 270], [480, -1], [480, 540]]) {
      assert.deepEqual(click(...spot), [bar, bar], `${spot} is in the bars`);
    }
  });
}

test("a captured press is released even outside the canvas", async (t) => {
  const page = await open(t);
  assert.ok(page.pointer("down", 1).defaultPrevented);
  assert.deepEqual(page.captured, [1]);
  assert.notEqual(page.held(), 0);
  page.pointer("up", 1, { clientX: -500, clientY: 9000 });
  assert.deepEqual(places(page.inputs(), UP), [[OFFSTAGE, OFFSTAGE]]);
  assert.equal(page.held(), 0);
});

test("a refused capture does not lose the press", async (t) => {
  const page = await open(t);
  page.canvas.setPointerCapture = () => { throw new Error("NotFoundError"); };
  page.pointer("down", 1);
  page.pointer("up", 1);
  assert.deepEqual(ops(page.inputs()), [DOWN, UP]);
});

test("only the main mouse button presses, and hovering does nothing", async (t) => {
  const page = await open(t);
  for (const button of [1, 2]) {
    page.pointer("down", 1, { button });
    page.pointer("up", 1, { button });
  }
  page.pointer("move", 1, { button: -1 });
  page.pointer("up", 1);
  page.pointer("cancel", 1);
  assert.deepEqual(page.inputs(), []);
});

test("a chord ends with the last mouse button", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  page.pointer("up", 1, { button: 2 }); // browsers send one pointerup, for the last button
  assert.equal(page.held(), 0);
});

test("losing capture after a release is not a cancel", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  page.pointer("up", 1);
  page.lostCapture(1);
  assert.deepEqual(ops(page.inputs()), [DOWN, UP]);
});

for (const [name, lose] of [
  ["pointercancel", (page) => { page.pointer("cancel", 1); page.lostCapture(1); }],
  ["lost capture", (page) => page.lostCapture(1)],
]) {
  test(`${name} cancels a press once and a late release is ignored`, async (t) => {
    const page = await open(t);
    page.pointer("down", 1);
    lose(page);
    assert.equal(page.held(), 0);
    page.pointer("up", 1);
    assert.deepEqual(ops(page.inputs()), [DOWN, CANCEL]);
  });
}

test("each finger keeps its own positive pointer", async (t) => {
  const page = await open(t);
  const ids = [0, 1, 2, 0x7fffffff];
  for (const id of ids) page.pointer("down", id);
  const down = page.inputs().map(({ pointer }) => pointer);
  assert.equal(new Set(down).size, ids.length);
  assert.ok(down.every((pointer) => pointer > 0));
  assert.equal(page.held(), down[0]);

  for (const id of ids) page.pointer("up", id);
  assert.deepEqual(page.inputs().map(({ pointer }) => pointer), down);
});

test("another finger cannot end the held press", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  const held = page.held();
  page.pointer("down", 2);
  page.pointer("cancel", 2);
  assert.equal(page.held(), held);
  page.pointer("down", 3);
  page.pointer("up", 3);
  assert.equal(page.held(), held);
  page.pointer("up", 1);
  assert.equal(page.held(), 0);
});

// Focus and background

test("blur cancels a press once and a new press works", async (t) => {
  const page = await open(t);
  page.focus(false);
  assert.deepEqual(page.inputs(), []);
  page.pointer("down", 1);
  page.focus(false);
  assert.equal(page.held(), 0);
  page.pointer("up", 1);
  assert.deepEqual(ops(page.inputs()), [DOWN, CANCEL]);

  page.focus(true);
  page.pointer("down", 1);
  assert.notEqual(page.held(), 0);
});

test("a hidden page suspends, then resumes without the lost time", async (t) => {
  const page = await open(t);
  page.frame();
  page.pointer("down", 1);
  page.show(false);
  assert.ok(page.suspended());
  assert.equal(page.held(), 0);
  page.pointer("cancel", 1);
  page.calls();
  page.frame();
  assert.deepEqual(page.calls(), []);

  page.show(true);
  page.frame(60_000);
  assert.ok(!page.suspended());
  const resumed = page.calls();
  assert.deepEqual(ops(resumed), [RESUME]);
  assert.equal(resumed[0].ticks, 0);
  page.pointer("down", 1);
  assert.notEqual(page.held(), 0);
});

test("showing the page leaves a scripted suspend alone", async (t) => {
  const page = await open(t);
  page.app.call({
    id: 2, ticks: 0, op: SUSPEND, x: 0, y: 0, pointer: 0, expected: OFFSTAGE, paused: 2, capture: 0,
  });
  page.show(false);
  page.show(true);
  page.frame();
  assert.ok(page.suspended());
});

// Keys

test("keys tap a spirit once, however long they are held", async (t) => {
  const page = await open(t);
  for (const [key, spirit] of [["a", LEFT], ["A", LEFT], ["ArrowLeft", LEFT],
    ["d", RIGHT], ["D", RIGHT], ["ArrowRight", RIGHT]]) {
    page.key(key);
    for (let i = 0; i < 3; i++) assert.ok(page.key(key, { repeat: true }).defaultPrevented);
    const inputs = page.inputs();
    assert.deepEqual(ops(inputs), [DOWN, UP], key);
    assert.deepEqual([places(inputs), places(inputs, UP)], [[spirit], [spirit]], key);
    assert.equal(inputs[0].pointer, inputs[1].pointer);
  }
});

test("browser shortcuts and other keys are left to the browser", async (t) => {
  const page = await open(t);
  for (const modifier of ["ctrlKey", "metaKey", "altKey"]) {
    for (const key of ["r", "d", "ArrowLeft"]) {
      assert.ok(!page.key(key, { [modifier]: true }).defaultPrevented);
    }
  }
  assert.ok(!page.key("Tab").defaultPrevented);
  assert.deepEqual(page.inputs(), []);
});

test("space pauses once per press and keeps a held contact", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  const held = page.held();
  page.calls();
  page.key(".");
  assert.deepEqual(page.calls(), []); // stepping needs a pause

  page.key(" ");
  page.key(" ", { repeat: true });
  assert.equal(page.calls().at(-1).paused, 1);
  page.key(".");
  assert.deepEqual(page.calls().map(({ op, ticks, paused }) => [op, ticks, paused]), [[RENDER, 1, 1]]);
  assert.equal(page.held(), held);
  page.key(" ");
  assert.equal(page.calls().at(-1).paused, 0);
});

// Gamepads

test("a held gamepad button taps once, and again after a release", async (t) => {
  const page = await open(t);
  page.connect();
  const poll = (...pads) => {
    page.navigator.pads = pads;
    page.frame();
    return places(page.inputs());
  };
  assert.deepEqual(poll(pad()), []);
  assert.deepEqual(poll(pad(0)), [LEFT]);
  assert.deepEqual(poll(pad(0)), []);
  assert.deepEqual(poll(pad(0, 1)), [RIGHT]);
  assert.deepEqual(poll(pad()), []);
  assert.deepEqual(poll(pad(0)), [LEFT]);
  assert.deepEqual(poll({ buttons: [] }), []); // a pad with fewer buttons
});

test("Start toggles pause once per press, and pads work while paused", async (t) => {
  const page = await open(t);
  page.connect();
  const poll = (...pressed) => {
    page.navigator.pads = [pad(...pressed)];
    page.calls();
    page.frame();
    return page.calls();
  };
  poll();
  assert.equal(poll(9).at(-1).paused, 1);
  assert.deepEqual(poll(9), []);
  assert.deepEqual(places(poll(0)), [LEFT]);
  assert.equal(poll(9)[0].paused, 0);
});

test("a disconnected gamepad stops, its neighbour does not", async (t) => {
  const page = await open(t);
  const poll = (...pads) => {
    page.navigator.pads = pads;
    page.frame();
    return places(page.inputs());
  };
  page.connect();
  poll(pad(), pad());
  assert.deepEqual(poll(pad(0), pad()), [LEFT]);
  assert.deepEqual(poll(null, pad()), []);
  assert.deepEqual(poll(null, pad(1)), [RIGHT]);
  assert.deepEqual(poll(null, null), []);
  assert.deepEqual(poll(), []);
  page.connect();
  assert.deepEqual(poll(pad()), []);
  assert.deepEqual(poll(pad(0)), [LEFT]);
});

test("a gamepad button held across a blur must be released first", async (t) => {
  const page = await open(t);
  const poll = (...pressed) => {
    page.navigator.pads = [pad(...pressed)];
    page.frame();
    return places(page.inputs());
  };
  page.connect();
  poll();
  page.focus(false);
  assert.deepEqual(poll(0), []); // meant for another window
  page.focus(true);
  assert.deepEqual(poll(0), []);
  assert.deepEqual(poll(), []);
  assert.deepEqual(poll(0), [LEFT]);
});

test("a closed preview ignores every device", async (t) => {
  const page = await open(t);
  page.connect();
  page.navigator.pads = [pad(0)];
  page.app.destroy();
  page.calls();
  assert.ok(!page.pointer("down", 1).defaultPrevented);
  assert.ok(!page.key("a").defaultPrevented);
  page.focus(false);
  page.show(false);
  page.frame();
  assert.deepEqual(page.calls(), []);
});
