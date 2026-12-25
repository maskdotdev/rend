// Checks games that size their own stage (checkpoint schema 3) in the real web host, input code and renderer.
// Only the browser, its WebGL context and the game are fakes.
// Usage: node --test tests/preview-responsive.mjs
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender, readEvents } from "../platform/web/game.mjs";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, HELP = 5, SUSPEND = 6, RESUME = 7;
const DATA = 8, RESIZE = 9, SHORTCUT = 10;
const TICK = 1, HELD = 4, POINTER = 5, SUSPENDED = 10, TALL_FLAG = 20; // checkpoint words
const COMMAND = 34, STAGE = 36, EVENTS = 38;
const ANY = 0xffffffff;
const WIDE = [960, 540], TALL = [390, 844];
const RECT = [0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0];

// Replace only the download of the module.
let page;
globalThis.responsivePage = () => page;
const real = new URL("../platform/web/game.mjs", import.meta.url);
const stub = `export { frameHash } from "${real}"; export const loadGame = async (url) => responsivePage().game(url);`;
registerHooks({
  resolve: (name, context, next) => name === "./game.mjs"
    ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");

const FIXED = "uniform sampler2D uLake; uniform sampler2D uAtlas; uniform float uTime; uniform vec4 uMaterial;";
const DYNAMIC = FIXED + " uniform vec2 uStage;";
const SHADERS = { "/art/fixed.vert": FIXED, "/art/dynamic.vert": DYNAMIC, "/art/wrong.vert": FIXED + " uniform vec3 uStage;" };

function png(width, height) {
  const bytes = new Uint8Array(45), view = new DataView(bytes.buffer);
  const words = [[0, 0x89504e47], [4, 0x0d0a1a0a], [8, 13], [12, 0x49484452], [16, width], [20, height], [37, 0x49454e44]];
  for (const [at, word] of words) view.setUint32(at, word);
  return bytes;
}

/// Enough WebGL for renderer.mjs. Constants are their own names. Uniforms come from the vertex source.
function fakeGl(canvas, cap) {
  const types = { sampler2D: "SAMPLER_2D", float: "FLOAT", vec2: "FLOAT_VEC2", vec3: "FLOAT_VEC3", vec4: "FLOAT_VEC4" };
  const attributes = ["aRect", "aSource", "aStyle"];
  let used;
  const gl = {
    lost: false, drawn: null, draws: 0,
    isContextLost: () => gl.lost,
    get drawingBufferWidth() { return gl.lost ? 0 : Math.min(canvas.width, cap); },
    get drawingBufferHeight() { return gl.lost ? 0 : Math.min(canvas.height, cap); },
    getError: () => "NO_ERROR",
    getExtension: () => null,
    getParameter: () => 4096,
    createShader: () => ({}), createProgram: () => ({ uniforms: [] }), createTexture: () => ({}), createBuffer: () => ({}),
    shaderSource(shader, source) {
      shader.uniforms = Array.from(source.matchAll(/uniform (\w+) (\w+);/g), ([, type, name]) => ({ name, type: types[type], size: 1 }));
    },
    attachShader: (program, shader) => { program.uniforms.push(...shader.uniforms); },
    getProgramParameter: (program, name) => ({
      LINK_STATUS: true, ACTIVE_ATTRIBUTES: attributes.length, ACTIVE_UNIFORMS: program.uniforms.length,
    })[name],
    getActiveAttrib: (_, i) => ({ name: attributes[i], type: "UNSIGNED_INT_VEC4", size: 1 }),
    getAttribLocation: (_, name) => attributes.indexOf(name),
    getActiveUniform: (program, i) => program.uniforms[i],
    getUniformLocation: (_, name) => ({ name }),
    useProgram: (program) => { used = program; },
    viewport: (...box) => { gl.view = box; },
    uniform2f: (location, ...size) => { used[location.name] = size; },
    drawArraysInstanced() {
      gl.draws++;
      gl.drawn = { view: gl.view, stage: used.uStage };
    },
  };
  return new Proxy(gl, { get: (target, name) => target[name] ?? (/^[A-Z]/.test(name) ? name : () => {}) });
}

/// A game whose whole stage is one control. `rules` can break the contract or refuse a call.
function fakeGame(schema, calls, rules) {
  return {
    destroy() {},
    frame(input) {
      const [, ticks, op, x, y, pointer, , paused] = input;
      calls.push({ op, x, y, pointer, ticks, paused });
      const output = new Uint32Array(OUTPUT_WORDS);
      if (op !== NEW_GAME) output.set(input.subarray(8, 40));
      output[0] = schema;
      output[TICK] += ticks;
      const mine = output[POINTER] === pointer;
      if (op === DOWN && !output[HELD]) output.set([1, pointer], HELD);
      if ((op === UP && mine) || op === CANCEL || op === SUSPEND) output.fill(0, HELD, POINTER + 1);
      if (op === SUSPEND || op === RESUME) output[SUSPENDED] = op === SUSPEND ? 1 : 0;
      if (op === SHORTCUT) output[COMMAND] = x;
      if (op === RESIZE) {
        output[TALL_FLAG] = x < y ? 1 : 0;
        output.fill(0, HELD, POINTER + 1);
      }
      if (schema === 3) output.set(output[TALL_FLAG] ? TALL : WIDE, STAGE);
      output[32] = 1;
      output.set(RECT, 40);
      rules.change?.(output, input);
      checkOutput(output);
      checkRender(input, output);
      return output;
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));
const manifest = (vert, fields) => ({
  revision: "0123456789abcdef", game: "game", vert: `/art/${vert}.vert`, frag: "/art/stage.frag",
  lake: "/art/lake.png", atlas: "/art/atlas.png", material: [1, 1, 1, 1], ...fields,
});

/// A page of `width` x `height` CSS pixels with a loaded game.
async function open(t, { width, height, density = 1, cap = Infinity, schema = 3, paused = false, hidden = false } = {}) {
  const calls = [], reports = [], errors = [], rules = {};
  const box = { left: 0, top: 0, width, height };
  let pending = null, now = 1000, observe;
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl,
    getBoundingClientRect: () => box,
    setPointerCapture() {},
    toDataURL: () => "data:image/png;base64,",
  });
  const gl = fakeGl(canvas, cap);
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden, title: "", hasFocus: () => true });
  const navigator = { pads: [], getGamepads: () => navigator.pads };
  const art = (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith(".png")) return pathname.includes("atlas") ? png(1024, 512) : png(16, 16);
    return SHADERS[pathname] ?? "";
  };
  const globals = {
    window, document, navigator, devicePixelRatio: density,
    location: { search: "", href: "http://127.0.0.1/", origin: "http://127.0.0.1" },
    fetch: async (url) => new Response(art(url)),
    createImageBitmap: async (blob) => {
      const view = new DataView(await blob.arrayBuffer());
      return { width: view.getUint32(16), height: view.getUint32(20) };
    },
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

  page = { game: () => fakeGame(schema, calls, rules) };
  const app = start(canvas, (frame) => reports.push(frame), paused);
  t.after(() => {
    app.destroy();
    assert.deepEqual(errors, []);
  });
  const send = (target, type, fields) => {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    target.dispatchEvent(event);
    return event;
  };
  const self = {
    app, canvas, document, gl, navigator, reports, rules,
    errors: () => errors.splice(0),
    inputs: () => calls.splice(0).filter(({ op }) => op !== RENDER),
    calls: () => calls.splice(0),
    waiting: () => pending !== null,
    call: (fields) => app.call({
      id: 2, ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2, capture: 0, ...fields,
    }),
    state: async () => (await self.call({})).state,
    /// Changes the window. A real observer reports after the layout and before the paint.
    resize(cssWidth, cssHeight) {
      Object.assign(box, { width: cssWidth, height: cssHeight });
      observe([{ devicePixelContentBoxSize: [{ inlineSize: cssWidth * density, blockSize: cssHeight * density }] }]);
    },
    pointer: (type, pointerId, clientX, clientY) =>
      send(canvas, `pointer${type}`, { pointerId, button: 0, clientX, clientY }),
    key: (key, fields) => send(window, "keydown", { key, repeat: false, ...fields }),
    connect: () => send(window, "gamepadconnected"),
    show(on) {
      document.hidden = !on;
      send(document, "visibilitychange");
    },
    lose() {
      gl.lost = true;
      send(canvas, "webglcontextlost");
    },
    async restore() {
      gl.lost = false;
      send(canvas, "webglcontextrestored");
      for (let i = 0; i < 20; i++) await settled(); // the assets download again
    },
    frame(elapsed = 1000 / 60) {
      now += elapsed;
      const callback = pending;
      pending = null;
      callback?.(now);
    },
  };
  self.loaded = await app.load(manifest(schema === 3 ? "dynamic" : "fixed"), 1);
  return self;
}

const resizes = (inputs) => inputs.filter(({ op }) => op === RESIZE).map(({ x, y, pointer, ticks }) => [x, y, pointer, ticks]);
const ops = (inputs) => inputs.map(({ op }) => op);

// Headers

function header(fields = {}) {
  const output = new Uint32Array(OUTPUT_WORDS);
  output[0] = 3;
  output.set(TALL, STAGE);
  output[32] = 1;
  output.set(RECT, 40);
  for (const [word, value] of Object.entries(fields)) output[word] = value;
  return output;
}

test("a dynamic stage has its own header limits", () => {
  const opaque = Object.fromEntries([...Array(32).keys()].filter((i) => ![0, SUSPENDED].includes(i)).map((i) => [i, ANY]));
  for (const fields of [{}, opaque, { 10: 1 }, { 33: ANY }, { 34: 65535 }, { 35: 1 }, { 36: 1, 37: 4096 }, { 36: 4096, 37: 1 }]) {
    checkOutput(header(fields));
  }
  for (const [fields, message] of [
    [{ 0: 2 }, /restart required/], [{ 0: 5 }, /restart required/], [{ 10: 2 }, /suspended/], [{ 34: 65536 }, /command/],
    [{ 35: 2 }, /pause/], [{ 36: 0 }, /stage 0 x 844/], [{ 37: 0 }, /stage 390 x 0/], [{ 36: 4097 }, /stage/],
    [{ 37: ANY }, /stage/], [{ 38: 1 }, /reserved word 38/], [{ 39: 1 }, /reserved word 39/], [{ 32: 0 }, /draw count/],
  ]) assert.throws(() => checkOutput(header(fields)), message, JSON.stringify(fields));
});

test("schema 4 adds events in the last two header words", () => {
  const packed = (events) => events.reduce((words, [id, level], slot) => {
    words[EVENTS + (slot >> 2)] += ((id << 3) | level) * 2 ** ((slot & 3) * 8);
    return words;
  }, { 0: 4, [EVENTS]: 0, [EVENTS + 1]: 0 });
  const eight = Array.from({ length: 8 }, (_, i) => [31 - i, i]);
  for (const count of [0, 1, 3, 4, 5, 8]) {
    const output = header(packed(eight.slice(0, count)));
    checkOutput(output);
    assert.deepEqual(readEvents(output), eight.slice(0, count).map(([id, level]) => ({ id, level })));
  }
  for (const events of [[[0, 3]], [[2, 1], [2, 5]], [[0, 0], [1, 0]], [...eight.slice(0, 3), [0, 0], [1, 0]], [...eight.slice(0, 5), [0, 0], [1, 0]]]) {
    assert.throws(() => checkOutput(header(packed(events))), /malformed events/, JSON.stringify(events));
  }
  assert.deepEqual(readEvents(header({ [EVENTS]: 9 })), []);
  const before = header({ 0: 4 }).slice(0, 32);
  const input = (ticks) => Uint32Array.of(2, ticks, RENDER, 0, 0, 0, ANY, 2, ...before);
  checkRender(input(0), header({ 0: 4 }));
  checkRender(input(1), header(packed([[1, 0]])));
  assert.throws(() => checkRender(input(0), header(packed([[1, 0]]))), /render reported events/);
});

test("only a schema 4 backdrop carries values for its shader", () => {
  const backdrop = (schema, effect, extra) =>
    header({ 0: schema, ...Object.fromEntries([2, ...RECT.slice(1, 10), effect, extra].map((word, i) => [40 + i, word])) });
  checkOutput(backdrop(3, 0, 0));
  checkOutput(backdrop(4, 1000, 1000));
  for (const [schema, effect, extra] of [[3, 1, 0], [3, 0, 1], [4, 1001, 0], [4, 0, 1001]]) {
    assert.throws(() => checkOutput(backdrop(schema, effect, extra)), /draw 0: effect/, `${schema} ${effect} ${extra}`);
  }
});

test("a fixed stage gains none of the new freedom", () => {
  const fixed = { 0: 1, 36: 0, 37: 0 };
  checkOutput(header(fixed));
  for (const [fields, message] of [
    [{ 6: 2 }, /help/], [{ 34: 3 }, /command/], [{ 36: 960 }, /reserved word 36/], [{ 37: 540 }, /reserved word 37/],
  ]) assert.throws(() => checkOutput(header({ ...fixed, ...fields })), message);
});

test("a resize only turns the stage and cancels a press", () => {
  const before = header({ [TICK]: 9, [HELD]: 2, [POINTER]: 7 }).slice(0, 32);
  const input = (op, ticks = 0) => Uint32Array.of(2, ticks, op, ...TALL, 0, ANY, 1, ...before);
  const after = (fields) => header({ [TICK]: 9, [HELD]: 2, [POINTER]: 7, ...fields });
  checkRender(input(RESIZE), after({ [TALL_FLAG]: 1 }));
  checkRender(input(RESIZE), after({ [TALL_FLAG]: 1, [HELD]: 0, [POINTER]: 0 }));
  for (const [fields, message] of [
    [{ [TICK]: 10 }, /word 1 from 9 to 10/], [{ [SUSPENDED]: 1 }, /word 10/], [{ [HELD]: 3 }, /held press/],
    [{ [HELD]: 0 }, /held press/], [{ 33: 1 }, /activated/], [{ 34: 1 }, /command/], [{ 35: 1 }, /pause/],
  ]) assert.throws(() => checkRender(input(RESIZE), after(fields)), message, JSON.stringify(fields));
  assert.throws(() => checkRender(input(RENDER), after({ [TALL_FLAG]: 1 })), /render changed state word 20/);
  for (const op of [RENDER, NEW_GAME, RESIZE]) {
    assert.throws(() => checkRender(input(op, 1), after({ 0: 1 })), /restart required: checkpoint schema changed from 3 to 1/);
  }
});

// Loading

test("a wide window keeps the wide stage and names the game", async (t) => {
  const page = await open(t, { width: 1280, height: 720, paused: true });
  assert.ok(!page.waiting());
  assert.deepEqual(page.inputs(), []);
  assert.deepEqual(page.gl.drawn, { view: [0, 0, 1280, 720], stage: WIDE });
  assert.match(page.document.title, /^Fractara \| Rend \| 0123456789abcdef paused$/);
  assert.match(page.canvas.ariaLabel, /^Fractara/);
});

for (const paused of [true, false]) {
  test(`a tall window turns the stage before the first paint, ${paused ? "paused" : "running"}`, async (t) => {
    const page = await open(t, { width: 390, height: 844, density: 3, paused });
    // The load answers with exactly what it rendered. The resize then reports itself.
    assert.equal(page.loaded.id, 1);
    assert.equal(page.loaded.state[TALL_FLAG], 0);
    assert.deepEqual(page.reports, []);
    page.frame();
    assert.deepEqual(resizes(page.inputs()), [[...TALL, 0, 0]]);
    assert.deepEqual(page.reports.map(({ id, paused, state }) => [id, paused, state[TICK], state[TALL_FLAG]]), [[0, paused, 0, 1]]);
    assert.deepEqual(page.gl.drawn, { view: [0, 0, 1170, 2532], stage: TALL });
    assert.equal(page.waiting(), !paused); // a paused page goes back to sleep
  });
}

test("a scripted call right after a tall load sees the turned stage, even in a hidden page", async (t) => {
  const page = await open(t, { width: 390, height: 844, hidden: true });
  assert.ok(!page.waiting());
  assert.equal((await page.state())[TALL_FLAG], 1);
  assert.deepEqual(page.reports.map(({ id }) => id), [0]);
  await page.state();
  assert.equal(resizes(page.inputs()).length, 1);
});

test("the shaders and the game must agree on the stage", async (t) => {
  const dynamic = await open(t, { width: 960, height: 540, paused: true });
  const draws = dynamic.gl.draws;
  await assert.rejects(dynamic.app.load(manifest("fixed", { revision: "1111111111111111" }), 2), /uStage is missing/);
  await assert.rejects(dynamic.app.load(manifest("wrong", { revision: "1111111111111111" }), 3), /uStage has the wrong type/);
  assert.equal(dynamic.app.revision, "0123456789abcdef");
  assert.equal(dynamic.gl.draws, draws); // refused before anything was replaced
  dynamic.app.destroy();

  const fixed = await open(t, { width: 960, height: 540, schema: 1, paused: true });
  await assert.rejects(fixed.app.load(manifest("dynamic", { revision: "1111111111111111" }), 2),
    /unexpected uniform uStage, the host cannot supply it/);
  assert.equal(fixed.app.revision, "0123456789abcdef");
});

test("a reload keeps the tall stage without another resize", async (t) => {
  const page = await open(t, { width: 390, height: 844, paused: true });
  page.frame();
  const before = await page.state();
  page.calls();
  const { state } = await page.app.load(manifest("dynamic", { revision: "2222222222222222", game: "next" }), 2);
  assert.deepEqual(state, before);
  assert.ok(!page.waiting());
  assert.deepEqual(page.inputs(), []);
  assert.deepEqual(page.gl.drawn.stage, TALL);
});

// Resizing

test("resizing without turning only redraws a paused game", async (t) => {
  const page = await open(t, { width: 1280, height: 720, paused: true });
  page.pointer("down", 1, 640, 360);
  const before = await page.state();
  page.reports.length = 0;
  page.calls();
  for (const [width, height] of [[1000, 700], [2000, 500], [600, 600]]) { // a square window is wide
    const draws = page.gl.draws;
    page.resize(width, height);
    assert.equal(page.gl.draws, draws + 1);
    assert.deepEqual(page.calls().map(({ op, ticks, paused }) => [op, ticks, paused]), [[RENDER, 0, 1]]);
  }
  assert.deepEqual(page.reports, []);
  assert.deepEqual(await page.state(), before);
  assert.deepEqual(page.gl.drawn, { view: [0, 132, 600, 337], stage: WIDE });
  page.resize(600, 600); // no change at all
  assert.equal(page.calls().length, 1); // only the inspection above
});

test("turning a paused game cancels its press and changes nothing else, then input works", async (t) => {
  const page = await open(t, { width: 844, height: 390, density: 2, paused: true });
  await page.call({ ticks: 5 });
  page.pointer("down", 1, 422, 195);
  const before = await page.state();
  assert.equal(before[HELD], 1);
  page.inputs();
  page.reports.length = 0;

  page.resize(390, 844);
  assert.deepEqual(resizes(page.inputs()), [[...TALL, 0, 0]]);
  assert.deepEqual(page.reports.map(({ id }) => id), [0]);
  const after = await page.state();
  assert.deepEqual(after, before.with(HELD, 0).with(POINTER, 0).with(TALL_FLAG, 1));
  assert.deepEqual(page.gl.drawn, { view: [0, 0, 780, 1688], stage: TALL });

  page.pointer("up", 1, 10, 10); // the finger that was down during the turn
  assert.deepEqual(await page.state(), after);
  page.inputs();
  page.pointer("down", 2, 389.5, 843.5);
  page.pointer("up", 2, 0, 0);
  assert.deepEqual(page.inputs().map(({ op, x, y }) => [op, x, y]), [[DOWN, 389, 843], [UP, 0, 0]]);

  page.resize(844, 390);
  assert.deepEqual(resizes(page.inputs()), [[...WIDE, 0, 0]]);
  assert.deepEqual(await page.state(), before.with(HELD, 0).with(POINTER, 0));
});

test("the capped framebuffer decides the orientation, not the CSS size", async (t) => {
  const page = await open(t, { width: 500, height: 600, density: 2, cap: 800, paused: true });
  assert.deepEqual([page.gl.drawingBufferWidth, page.gl.drawingBufferHeight], [800, 800]);
  assert.ok(!page.waiting());
  assert.deepEqual(page.inputs(), []);
});

test("a refused turn redraws the old stage and keeps the game playing", async (t) => {
  const page = await open(t, { width: 960, height: 540 });
  page.rules.change = (_, input) => { if (input[2] === RESIZE) throw new Error("not now"); };
  page.frame();
  page.resize(390, 844);
  assert.deepEqual(page.errors(), ["not now"]);
  assert.deepEqual(page.gl.drawn, { view: [0, 313, 390, 219], stage: WIDE }); // 312 rows above, the spare one below
  page.pointer("down", 1, 389.9, 312.5 + 219 - 1); // still mapped to the wide stage
  assert.deepEqual(page.inputs().filter(({ op }) => op === DOWN).map(({ x, y }) => [x, y]), [[959, 538]]);
  page.frame();
  page.frame();
  assert.ok(page.calls().some(({ ticks }) => ticks === 1));
  assert.equal(page.waiting(), true);
});

for (const [name, restart] of [["R", (page) => page.key("r")], ["a scripted reset", (page) => page.call({ op: NEW_GAME })]]) {
  test(`a new game from ${name} fits a tall window`, async (t) => {
    const page = await open(t, { width: 390, height: 844, paused: true });
    page.frame();
    page.inputs();
    await restart(page);
    page.frame();
    assert.deepEqual(ops(page.inputs()), [NEW_GAME, RESIZE]);
    assert.deepEqual(page.gl.drawn.stage, TALL);
    assert.ok(!page.waiting());
  });
}

test("a suspended game that refused to turn does so when it resumes", async (t) => {
  const page = await open(t, { width: 960, height: 540, paused: true });
  page.rules.change = (output, input) => {
    if (input[2] === RESIZE && output[SUSPENDED]) throw new Error("suspended");
  };
  await page.call({ op: SUSPEND });
  page.resize(390, 844);
  assert.deepEqual(page.errors(), ["suspended"]);
  page.frame();
  await page.call({ op: RESUME });
  page.frame();
  assert.deepEqual(page.gl.drawn.stage, TALL);
});

test("a window turned during a context loss recovers in portrait", async (t) => {
  const page = await open(t, { width: 960, height: 540, paused: true });
  const before = await page.state();
  page.lose();
  page.resize(390, 844);
  assert.deepEqual(resizes(page.inputs()), []);
  await page.restore();
  page.frame();
  assert.deepEqual(resizes(page.inputs()), [[...TALL, 0, 0]]);
  assert.deepEqual(page.gl.drawn, { view: [0, 0, 390, 844], stage: TALL });
  assert.deepEqual(await page.state(), before.with(TALL_FLAG, 1));
});

// Pointers

for (const [width, height, density, stage] of [
  [390, 844, 3, TALL], [412, 915, 2.625, TALL], [375, 667, 2, TALL], [844, 390, 3, WIDE], [1279, 503, 1.5, WIDE],
]) {
  test(`${width} x ${height} at density ${density} presses exactly the drawn pixels`, async (t) => {
    const page = await open(t, { width, height, density, paused: true });
    page.frame();
    page.inputs();
    const { view: [left, bottom, viewWidth, viewHeight], stage: drawn } = page.gl.drawn;
    assert.deepEqual(drawn, stage);
    const bufferWidth = page.canvas.width, bufferHeight = page.canvas.height;
    const top = bufferHeight - bottom - viewHeight; // GL counts from the bottom
    const press = (column, row) => {
      page.pointer("down", 1, (column + 0.5) * width / bufferWidth, (row + 0.5) * height / bufferHeight);
      page.pointer("up", 1, 0, 0);
      return page.inputs().filter(({ op }) => op === DOWN).map(({ x, y }) => [x, y])[0];
    };
    const last = [Math.floor((viewWidth - 0.5) * stage[0] / viewWidth), Math.floor((viewHeight - 0.5) * stage[1] / viewHeight)];
    assert.deepEqual(press(left, top), [0, 0]);
    assert.deepEqual(press(left + viewWidth - 1, top + viewHeight - 1), last);
    for (const [column, row] of [[left - 1, top], [left + viewWidth, top], [left, top - 1], [left, top + viewHeight]]) {
      assert.equal(press(column, row), undefined, `${column}, ${row} is off the stage`);
    }
  });
}

// Keys, gamepads and scripted calls

test("shortcut keys reach the game once as uppercase ASCII", async (t) => {
  const page = await open(t, { width: 960, height: 540, paused: true });
  const codes = { b: 66, B: 66, a: 65, p: 80, i: 73, c: 67, t: 84, 1: 49, 2: 50, Escape: 27, Enter: 13 };
  for (const [key, code] of Object.entries(codes)) {
    assert.ok(page.key(key).defaultPrevented);
    page.key(key, { repeat: true });
    assert.deepEqual(page.inputs(), [{ op: SHORTCUT, x: code, y: 0, pointer: 0, ticks: 0, paused: 1 }], key);
    assert.deepEqual(page.reports.splice(0).map(({ id, command }) => [id, command]), [[0, code]]);
  }
  for (const key of ["d", "ArrowLeft", "ArrowRight", "3", "Tab"]) assert.ok(!page.key(key).defaultPrevented, key);
  assert.ok(!page.key("a", { metaKey: true }).defaultPrevented);
  assert.deepEqual(page.calls(), []);

  page.key("h");
  page.key("r");
  page.key(".");
  page.key(" ");
  assert.deepEqual(page.calls().map(({ op, ticks, paused }) => [op, ticks, paused]),
    [[HELP, 0, 1], [NEW_GAME, 0, 1], [RENDER, 1, 1], [RENDER, 0, 0]]);
});

test("gamepad buttons do not tap fixed positions, Start still pauses", async (t) => {
  const page = await open(t, { width: 960, height: 540, paused: true });
  const pad = (...pressed) => ({ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })) });
  page.connect();
  page.navigator.pads = [pad(0, 1, 9)];
  page.calls();
  page.frame();
  assert.deepEqual(page.calls().map(({ op, paused }) => [op, paused]), [[RENDER, 0]]);
});

test("scripts may send every operation, but nothing past the last", async (t) => {
  const page = await open(t, { width: 960, height: 540, paused: true });
  await page.call({ op: DATA, x: 7, y: ANY, pointer: 9 });
  await page.call({ op: SHORTCUT, x: 66 });
  assert.deepEqual(page.inputs().map(({ op, x, y, pointer }) => [op, x, y, pointer]), [[DATA, 7, ANY, 9], [SHORTCUT, 66, 0, 0]]);
  await assert.rejects(page.call({ op: 11 }), /invalid op/);
});

test("Wispwake keeps its stage, keys, title and operations in any window", async (t) => {
  const page = await open(t, { width: 390, height: 844, schema: 1, paused: true });
  assert.ok(!page.waiting());
  assert.equal(page.document.title, "Wispwake 0123456789abcdef paused");
  assert.match(page.canvas.ariaLabel, /^Wispwake/);
  assert.deepEqual(page.gl.drawn, { view: [0, 313, 390, 219], stage: undefined });
  page.resize(844, 390);
  page.resize(390, 844);
  assert.deepEqual(page.inputs(), []);
  page.key("a");
  page.key("Escape");
  assert.deepEqual(page.inputs().map(({ op, x }) => [op, x]), [[DOWN, 345], [UP, 345], [HELP, 0]]);
  for (const key of ["b", "Enter", "1"]) assert.ok(!page.key(key).defaultPrevented);
  for (const op of [DATA, RESIZE, SHORTCUT]) await assert.rejects(page.call({ op }), /invalid op/);
  assert.deepEqual(page.inputs(), []);
});

test("the page names no game before one is loaded", () => {
  const html = readFileSync(new URL("../platform/web/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /wispwake|fractara/i);
  assert.match(html, /<title>Rend<\/title>/);
});
