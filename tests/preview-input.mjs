// Drives the real web host and its input code with fake devices, and checks what reaches the game.
// Usage: node --test tests/preview-input.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, SUSPEND = 6, RESUME = 7;
const HELD = 4, POINTER = 5, SUSPENDED = 10; // checkpoint words
const OFFSTAGE = 0xffffffff;
const LEFT = [345, 290], RIGHT = [615, 290];

// The host's game loader and renderer need WebAssembly and WebGL. Replace only those,
// and keep the renderer's own viewport.
let fakes;
globalThis.previewFakes = () => fakes;
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  "./game.mjs": stub(`export const frameHash = () => "";
    export const loadGame = async () => previewFakes().load();`),
  "./renderer.mjs": stub(`export { stageViewport } from "${new URL("../platform/web/renderer.mjs", import.meta.url)}";
    export const createRenderer = () => ({ ...previewFakes().renderer });`),
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");
const { stageViewport } = await import("../platform/web/renderer.mjs");

/// The capture rules of docs/preview-protocol.md, with one control covering the stage.
function fakeGame(calls) {
  return {
    destroy() {},
    frame(input) {
      fakes.refuse();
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

/// A page with a running game. `box` is the canvas in CSS pixels, `cap` the browser's framebuffer limit.
async function open(t, box = { left: 0, top: 0, width: 960, height: 540 }, density = 1, cap = Infinity) {
  const calls = [], errors = [], captured = [];
  let pending = null, now = 1000, state;
  fakes = {
    load: () => fakeGame(calls),
    refuse() {}, // throws to make the game reject a call
    renderer: {
      prepare: async () => ({ commit() {}, abort() {} }),
      draw: (output) => { state = output.slice(0, 32); },
      destroy() {},
    },
  };
  const gl = {
    lost: false,
    isContextLost: () => gl.lost,
    get drawingBufferWidth() { return gl.lost ? 0 : Math.min(canvas.width, cap); },
    get drawingBufferHeight() { return gl.lost ? 0 : Math.min(canvas.height, cap); },
  };
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl,
    toDataURL: () => "data:image/png;base64,",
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
    app, canvas, captured, document, errors, fakes, navigator,
    /// True when the host has asked for another display frame.
    waiting: () => pending !== null,
    call: (fields) => app.call({
      id: 2, ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: OFFSTAGE, paused: 2, capture: 0, ...fields,
    }),
    lose() {
      gl.lost = true;
      send(canvas, "webglcontextlost");
    },
    async restore() {
      gl.lost = false;
      send(canvas, "webglcontextrestored");
      await settled();
    },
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

const settled = () => new Promise((resolve) => setImmediate(resolve));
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
    // The stage covers whole framebuffer pixels, so it can end a fraction short of the ideal letterbox.
    const { width, height } = page.canvas;
    const scale = Math.min(width / 960, height / 540);
    const stageWidth = Math.floor(960 * scale), stageHeight = Math.floor(540 * scale);
    const barX = Math.floor((width - stageWidth) / 2), barY = Math.floor((height - stageHeight) / 2);
    // The middle of a stage pixel, in CSS pixels.
    const at = (x, y) => ({
      clientX: box.left + (barX + (x + 0.5) * stageWidth / 960) * box.width / width,
      clientY: box.top + (barY + (y + 0.5) * stageHeight / 540) * box.height / height,
    });
    const click = (x, y) => {
      page.pointer("down", 1, at(x, y));
      page.pointer("up", 1, at(x, y));
      return page.inputs().map((input) => [input.x, input.y]);
    };
    for (const spot of [[0, 0], [959, 0], [0, 539], [959, 539], LEFT, RIGHT]) {
      assert.deepEqual(click(...spot), [spot, spot]);
    }
    for (const spot of [[-1, 270], [960, 270], [480, -1], [480, 540]]) {
      assert.deepEqual(click(...spot), [], `${spot} is in the bars`);
    }
    assert.equal(page.captured.length, 6); // the bars capture nothing either
  });
}

// CSS width and height, density, framebuffer cap, then the stage in framebuffer pixels.
const FITS = [
  [412, 915, 1, Infinity, { left: 0, top: 342, width: 412, height: 231 }],
  [412, 915, 2.625, Infinity, { left: 0, top: 897, width: 1082, height: 608 }],
  [961, 541, 1, Infinity, { left: 0, top: 0, width: 961, height: 540 }], // spare row below
  [964, 541, 1, Infinity, { left: 1, top: 0, width: 961, height: 541 }], // spare column right
  [2000, 1000, 4, 4096, { left: 0, top: 848, width: 4096, height: 2304 }], // capped in width only
];
for (const [width, height, density, cap, stage] of FITS) {
  test(`${width} x ${height} at density ${density} presses exactly the drawn pixels`, async (t) => {
    const box = { left: 7.3, top: 11.7, width, height };
    const page = await open(t, box, density, cap);
    const bufferWidth = Math.min(page.canvas.width, cap), bufferHeight = Math.min(page.canvas.height, cap);
    assert.deepEqual(stageViewport(bufferWidth, bufferHeight), stage);
    const press = (column, row) => {
      const at = {
        clientX: box.left + column * width / bufferWidth, clientY: box.top + row * height / bufferHeight,
      };
      page.pointer("down", 1, at);
      page.pointer("up", 1, at);
      return places(page.inputs())[0];
    };
    const { left, top } = stage, right = left + stage.width, bottom = top + stage.height;
    const stageSpot = (column, row) =>
      [Math.floor(column * 960 / stage.width), Math.floor(row * 540 / stage.height)];
    // The very corner of a pixel, then its middle.
    for (const inset of [0, 0.5]) {
      assert.deepEqual(press(left + inset, top + inset), stageSpot(inset, inset));
      assert.deepEqual(press(right - 1 + inset, bottom - 1 + inset),
        stageSpot(stage.width - 1 + inset, stage.height - 1 + inset));
      for (const [column, row] of [[left - 1, top], [right, top], [left, top - 1], [left, bottom]]) {
        assert.equal(press(column + inset, row + inset), undefined, `${column}, ${row} is in the bars`);
      }
    }
  });
}

test("the left edge of a 412 pixel wide screen is on the stage", async (t) => {
  for (const density of [1, 2.625]) {
    const page = await open(t, { left: 0, top: 0, width: 412, height: 915 }, density);
    for (const clientY of [350, 457.5, 560]) {
      page.pointer("down", 1, { clientX: 0, clientY });
      assert.equal(places(page.inputs())[0]?.[0], 0);
      page.pointer("up", 1, { clientX: 0, clientY });
      page.inputs();
    }
  }
});

test("a press on the bars cannot slide onto the stage", async (t) => {
  const page = await open(t, { left: 0, top: 0, width: 412, height: 915 });
  assert.ok(page.pointer("down", 1, { clientY: 10 }).defaultPrevented);
  page.pointer("up", 1);
  assert.deepEqual(page.inputs(), []);
});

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

test("a hidden page asks for no frames, even with a gamepad", async (t) => {
  const page = await open(t);
  page.connect();
  page.navigator.pads = [pad()];
  page.frame();
  assert.ok(page.waiting());
  page.show(false); // the document can still report focus
  assert.ok(!page.waiting());
  page.connect();
  page.key("h");
  page.call({ ticks: 1 });
  assert.ok(!page.waiting());

  page.navigator.pads = [pad(0)]; // pressed while hidden, so it must be released first
  page.show(true);
  page.inputs();
  page.frame();
  page.frame();
  assert.deepEqual(ops(page.inputs()), [RESUME]);
  assert.ok(page.waiting());
});

test("a suspend scripted while hidden stays when the page is shown", async (t) => {
  const page = await open(t);
  page.show(false);
  page.call({ op: SUSPEND });
  page.show(true);
  page.frame();
  assert.ok(page.suspended());
});

test("a refused suspend is not resumed, but still drops the press", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  const refuse = t.mock.method(page.fakes, "refuse", () => { throw new Error("refused"); });
  page.show(false);
  refuse.mock.restore();
  assert.equal(page.errors.splice(0).length, 1);
  assert.ok(!page.suspended());
  assert.ok(!page.waiting());
  page.inputs();
  page.show(true);
  page.frame();
  assert.deepEqual(ops(page.inputs()), [CANCEL]);
  assert.equal(page.held(), 0);
});

// Lost contexts

test("hiding during a loss cancels the press and resumes nothing", async (t) => {
  const page = await open(t);
  page.pointer("down", 1);
  page.lose();
  page.show(false);
  page.inputs();
  await page.restore();
  assert.ok(!page.waiting());
  page.show(true);
  page.frame();
  assert.deepEqual(ops(page.inputs()), [CANCEL]);
  assert.equal(page.held(), 0);
  page.frame();
  assert.equal(page.calls().at(-1).ticks, 1);
});

for (const [name, back] of [
  ["before", async (page) => { await page.restore(); page.show(true); }],
  ["after", async (page) => { page.show(true); assert.ok(!page.waiting()); await page.restore(); }],
]) {
  test(`a context restored ${name} the page is shown resumes the game once`, async (t) => {
    const page = await open(t);
    page.show(false);
    page.lose();
    page.inputs();
    await back(page);
    page.frame(60_000);
    page.frame(0);
    const calls = page.calls();
    assert.deepEqual(ops(calls).filter((op) => op !== RENDER), [RESUME]);
    assert.ok(calls.every(({ ticks }) => ticks === 0));
    assert.ok(!page.suspended());
  });
}

test("showing the page retries a restore that failed in the background", async (t) => {
  const page = await open(t);
  const prepare = t.mock.method(page.fakes.renderer, "prepare", async () => { throw new Error("offline"); });
  page.show(false);
  page.lose();
  await page.restore();
  assert.equal(page.errors.splice(0).length, 1);
  assert.ok(page.suspended());

  // The host copied the failing method, so make that copy work again.
  prepare.mock.mockImplementation(async () => ({ commit() {}, abort() {} }));
  page.show(true);
  await settled();
  page.frame();
  assert.ok(!page.suspended());
});

// Clock

const TICK = 1000 / 60;
const ticked = (page) => page.calls().reduce((sum, { ticks }) => sum + ticks, 0);

test("a new game starts its clock afresh", async (t) => {
  const page = await open(t);
  for (const restart of [() => page.key("r"), () => page.call({ op: NEW_GAME })]) {
    restart();
    page.frame();
    page.calls();
    page.frame(0.4 * TICK); // almost a whole tick, from the starting phase
    restart();
    page.frame(1000);
    page.frame(0.4 * TICK);
    assert.equal(ticked(page), 0);
    page.frame(0.2 * TICK);
    assert.equal(ticked(page), 1);
  }
});

test("captures and exact steps are not caught up, other calls keep the clock", async (t) => {
  const page = await open(t);
  page.frame();
  for (const [fields, own] of [[{ capture: 1 }, 0], [{ ticks: 3 }, 3]]) {
    page.calls();
    page.call(fields);
    page.frame(500);
    assert.equal(ticked(page), own);
    page.frame();
    assert.equal(ticked(page), 1);
  }
  page.call({ op: DOWN, pointer: 1 });
  page.frame();
  assert.equal(ticked(page), 1);
});

const JITTER = [0.5, -0.5, 0.2, -0.3, 0.4, -0.1, -0.4]; // ms, an odd count so it slides over even cadences

/// Ticks of each display frame after the first, from timestamps rounded to 0.1 ms like a browser's.
function play(page, hz, seconds, jitter = [0]) {
  const stamp = (i) => Math.round((i * 1000 / hz + jitter[i % jitter.length]) * 10) / 10;
  page.frame();
  page.calls();
  return Array.from({ length: hz * seconds }, (_, i) => {
    page.frame(stamp(i + 1) - stamp(i));
    return ticked(page);
  });
}

for (const hz of [60, 120, 180, 240]) {
  for (const [name, jitter] of [["rounded", [0]], ["early", JITTER], ["late", JITTER.map((ms) => -ms)]]) {
    test(`${hz} Hz with ${name} timestamps draws one tick every ${hz / 60} frames`, async (t) => {
      const ticks = play(await open(t), hz, 10, jitter);
      const drawn = ticks.flatMap((count, i) => count ? [i] : []);
      const intervals = new Set(drawn.slice(1).map((frame, i) => frame - drawn[i]));
      assert.deepEqual([...intervals], [hz / 60]);
      assert.equal(Math.max(...ticks), 1);
      assert.equal(drawn.length, 600);
    });
  }
}

for (const hz of [30, 50, 59.94, 75, 90, 100, 119.88, 144, 165]) {
  test(`${hz} Hz keeps real time without uneven bunching`, async (t) => {
    let total = 0;
    for (const [i, count] of play(await open(t), hz, 60, JITTER).entries()) {
      total += count;
      assert.ok(Math.abs(total - (i + 1) * 60 / hz) < 1, `frame ${i}: ${total} ticks`);
      assert.ok(count <= Math.ceil(60 / hz), `frame ${i}: ${count} at once`);
    }
  });
}

// Loading

test("a stalled game download gives way to the next revision", async (t) => {
  const page = await open(t);
  const limit = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => limit.signal);
  const load = page.fakes.load;
  let arrive, destroyed = 0;
  page.fakes.load = () => new Promise((resolve) => { arrive = resolve; });
  const refused = assert.rejects(page.app.load({ revision: "1111111111111111", game: "slow" }, 2), /timed out/);
  await settled();
  timeout.mock.restore();
  page.fakes.load = load;
  const next = page.app.load({ revision: "2222222222222222", game: "next" }, 3);
  limit.abort();
  await refused;
  assert.equal((await next).revision, "2222222222222222");
  arrive({ destroy: () => { destroyed++; } });
  await settled();
  assert.equal(destroyed, 1);
  assert.equal(page.app.revision, "2222222222222222");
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
