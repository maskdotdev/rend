// Checks the service's hold and restore messages from the event stream to the posted receipt.
// The page, host and input code are real. The browser, the renderer and the game are fakes.
// Usage: node --test tests/preview-restore-web.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender } from "../platform/web/game.mjs";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, SUSPEND = 6, RESUME = 7, RESIZE = 9, SHORTCUT = 10;
const TICK = 1, HELD = 4, POINTER = 5, PENDING = 8, SUSPENDED = 10, MOTES = 20, TALL_FLAG = 31; // checkpoint words
const COUNT = 32, ACTIVATED = 33, COMMAND = 34, PAUSE = 35, STAGE = 36, PACKETS = 40;
const ANY = 0xffffffff;
const WIDE = [960, 540], TALL = [390, 844];
const RECT = [0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0];
const START_BUTTON = 9;
const REVISION = "0123456789abcdef", NEXT_REVISION = "2222222222222222";

let browser;
globalThis.restoreBrowser = () => browser;
const real = (name) => new URL(`../platform/web/${name}`, import.meta.url);
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  "./game.mjs": stub(`export { frameHash } from "${real("game.mjs")}";
    export const loadGame = async () => restoreBrowser().game;`),
  "./renderer.mjs": stub(`export { stageViewport } from "${real("renderer.mjs")}";
    export const createRenderer = () => restoreBrowser().renderer;`),
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});

/// A game whose whole stage is one control. `rules.change` can break the contract or refuse a call.
function fakeGame(schema, calls, rules) {
  return {
    destroy() {},
    frame(input) {
      const [, ticks, op, x, y, pointer, , paused] = input;
      calls.push({ op, ticks, paused });
      const output = new Uint32Array(OUTPUT_WORDS);
      output.set(input.subarray(8, 40));
      output[0] = schema;
      output[TICK] += ticks;
      if (op === DOWN && !output[HELD]) output.set([1, pointer], HELD);
      if ((op === UP && output[POINTER] === pointer) || [CANCEL, SUSPEND, RESIZE].includes(op)) {
        output.fill(0, HELD, POINTER + 1);
      }
      if (op === SUSPEND || op === RESUME) output[SUSPENDED] = op === SUSPEND ? 1 : 0;
      if (op === SHORTCUT) output[PENDING] = 1;
      if (op === RESIZE) output[TALL_FLAG] = x < y ? 1 : 0;
      output[COUNT] = 1;
      output[COMMAND] = output[PENDING];
      if (schema === 3) output.set(output[TALL_FLAG] ? TALL : WIDE, STAGE);
      output.set(RECT, PACKETS);
      rules.change?.(output, input);
      checkOutput(output);
      checkRender(input, output);
      return output;
    },
  };
}

const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};
const pad = (...pressed) => ({
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })),
});

let pages = 0;

/// A connected page with a loaded game.
async function open(t, { size = WIDE, schema = 3, paused = false } = {}) {
  const calls = [], posts = [], errors = [], rules = {};
  const box = { left: 0, top: 0 };
  let pending = null, now = 1000, observe, events, lastId = 0;
  [box.width, box.height] = size;

  const gl = {
    lost: false,
    isContextLost: () => gl.lost,
    get drawingBufferWidth() { return gl.lost ? 0 : canvas.width; },
    get drawingBufferHeight() { return gl.lost ? 0 : canvas.height; },
  };
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl,
    getBoundingClientRect: () => box,
    setPointerCapture() {},
    toDataURL: () => "data:image/png;base64,",
  });
  const notice = {};
  const elements = { "#stage": canvas, "#notice": notice, "#loading": {} };
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    hidden: false, title: "", hasFocus: () => true, querySelector: (name) => elements[name],
  });
  const navigator = { pads: [], getGamepads: () => navigator.pads };
  const screen = { state: null, draws: 0 };
  browser = {
    game: fakeGame(schema, calls, rules),
    renderer: {
      prepare: async () => ({ dynamicStage: schema === 3, commit() {}, abort() {} }),
      draw(output) {
        rules.draw?.();
        screen.state = Array.from(output.subarray(0, 32));
        screen.draws++;
      },
      destroy() {},
    },
  };
  const globals = {
    window, document, navigator, location: { search: "" }, devicePixelRatio: 1,
    requestAnimationFrame: (callback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
    ResizeObserver: class {
      constructor(callback) { observe = callback; }
      observe() {}
      disconnect() {}
    },
    EventSource: class {
      constructor() { events = this; }
      close() {}
    },
    fetch: async (_url, { body }) => {
      posts.push(JSON.parse(body));
      return new Response("{}");
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.mock.method(console, "error", (_, error) => errors.push(error.message));

  const fire = (target, type, fields) =>
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
  const deliver = (message) => events.onmessage({ data: JSON.stringify(message) });

  await import(`../platform/web/app.mjs?page=${++pages}`);
  t.after(() => {
    fire(window, "pagehide");
    assert.deepEqual(errors, []);
  });

  const self = {
    rules, screen, notice, navigator, document, deliver,
    /// Sends one service message and returns its receipt.
    async request(type, fields) {
      const id = ++lastId;
      deliver({ type, id, ...fields });
      await settled();
      const replies = posts.filter((post) => post.id === id);
      assert.equal(replies.length, 1, `${type} was answered ${replies.length} times`);
      return replies[0];
    },
    load: (revision = REVISION) => self.request("load", { revision, game: "game", paused }),
    call: (fields) => self.request("call", {
      ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2, capture: 0, ...fields,
    }),
    hold: (held = true) => self.request("hold", { held }),
    restore: (state, fields) => self.request("restore", { state, paused: true, revision: REVISION, ...fields }),
    calls: () => calls.splice(0),
    /// Calls that could change the game.
    changes: () => calls.splice(0).filter(({ op, ticks }) => op !== RENDER || ticks),
    errors: () => errors.splice(0),
    /// Receipts posted since the last look, as [id, operation of the input].
    async posted() {
      await settled();
      return posts.splice(0).map(({ id, input }) => [id, input?.[1]]);
    },
    waiting: () => pending !== null,
    pointer: (type, pointerId = 1) => fire(canvas, `pointer${type}`, {
      pointerId, button: 0, clientX: box.width / 2, clientY: box.height / 2,
    }),
    key: (key) => fire(window, "keydown", { key, repeat: false }),
    connect: () => fire(window, "gamepadconnected"),
    blur: () => fire(window, "blur"),
    show(on) {
      document.hidden = !on;
      fire(document, "visibilitychange");
    },
    resize([width, height]) {
      Object.assign(box, { width, height });
      observe([{ devicePixelContentBoxSize: [{ inlineSize: width, blockSize: height }] }]);
    },
    lose() {
      gl.lost = true;
      fire(canvas, "webglcontextlost");
    },
    async recover() {
      gl.lost = false;
      fire(canvas, "webglcontextrestored");
      await settled();
    },
    async disconnect() {
      events.onerror();
      await settled();
    },
    frame(elapsed = 1000 / 60) {
      now += elapsed;
      const callback = pending;
      pending = null;
      callback?.(now);
    },
  };
  deliver({ type: "hello", key: "page" });
  assert.equal((await self.load()).type, "frame");
  self.calls();
  return self;
}

/// A checkpoint that differs from a new game in opaque words too.
const checkpoint = (fields = {}) => {
  const state = Array(32).fill(0);
  for (const [word, value] of Object.entries({ 0: 3, [TICK]: 900, [MOTES]: ANY, ...fields })) state[word] = value;
  return state;
};

const rejects = (receipt, message) => {
  assert.equal(receipt.type, "rejected");
  assert.match(receipt.error, message);
  assert.equal(receipt.revision, REVISION);
};

// Hold

test("a hold stops the clock and every device, and a release starts the clock afresh", async (t) => {
  const page = await open(t);
  page.frame();
  page.frame();
  const before = page.screen.state;
  assert.equal(before[TICK], 1);
  page.calls();

  const held = await page.hold();
  assert.deepEqual([held.type, held.state, held.paused, held.activated], ["frame", before, false, 0]);
  assert.deepEqual(page.calls(), [{ op: RENDER, ticks: 0, paused: 0 }]);
  await page.posted();

  page.connect();
  page.navigator.pads = [pad(START_BUTTON)];
  for (const key of ["b", "h", "r", " ", "."]) page.key(key);
  page.pointer("down");
  page.pointer("up");
  page.pointer("down", 2);
  page.pointer("cancel", 2);
  page.blur();
  assert.ok(!page.waiting());
  page.frame(1000);
  assert.deepEqual(page.calls(), []);
  assert.deepEqual(await page.posted(), []);

  const released = await page.hold(false);
  assert.deepEqual([released.state, released.paused], [before, false]);
  page.calls();
  page.frame(60_000);
  assert.deepEqual(page.changes(), []); // the held time is not caught up
  page.frame();
  assert.deepEqual(page.changes(), [{ op: RENDER, ticks: 1, paused: 0 }]);
  page.key("h");
  assert.equal(page.changes().length, 1);
});

test("holding twice or releasing twice changes nothing", async (t) => {
  const page = await open(t, { paused: true });
  for (const held of [false, true, true, false, false]) {
    const { type, state, paused } = await page.hold(held);
    assert.deepEqual([type, state, paused], ["frame", page.screen.state, true]);
  }
  assert.deepEqual(page.changes(), []);

  page.pointer("down");
  await page.hold(false); // nothing to release, so the finger keeps its press
  page.pointer("up");
  assert.deepEqual(page.changes().map(({ op }) => op), [DOWN, UP]);
});

test("the service can still play and change the pause mode of a held game", async (t) => {
  const page = await open(t);
  await page.hold();
  page.calls();
  assert.equal((await page.call({ ticks: 3 })).state[TICK], 3);
  assert.equal((await page.call({ paused: 1 })).paused, true);
  assert.equal((await page.hold()).paused, true);
  assert.equal((await page.call({ paused: 0 })).paused, false);
  assert.ok(!page.waiting()); // running, but still held
  assert.deepEqual(page.changes(), [{ op: RENDER, ticks: 3, paused: 0 }]);
  await page.hold(false);
  assert.ok(page.waiting());
});

test("a malformed hold is refused and changes nothing", async (t) => {
  const page = await open(t);
  for (const held of [undefined, null, 1, "true"]) rejects(await page.request("hold", { held }), /invalid held/);
  assert.ok(page.waiting());
  await page.hold();
  rejects(await page.request("hold", { held: 0 }), /invalid held/);
  assert.ok(!page.waiting());
});

// Presses across a hold

for (const lifted of ["during", "after"]) {
  test(`a press that ends ${lifted} the hold is cancelled once, after the release`, async (t) => {
    const page = await open(t, { paused: true });
    page.pointer("down");
    const held = await page.hold();
    assert.equal(held.state[HELD], 1); // the receipt is exact
    if (lifted === "during") page.pointer("up");
    await page.posted();
    page.calls();
    const { id, state } = await page.hold(false);
    assert.deepEqual(state, held.state);
    page.frame();
    if (lifted === "after") page.pointer("up");
    page.frame();
    assert.deepEqual(page.changes().map(({ op }) => op), [CANCEL]);
    assert.deepEqual(await page.posted(), [[id, undefined], [0, CANCEL]]);
    page.pointer("down");
    assert.equal(page.screen.state[HELD], 1);
  });
}

test("a press that begins during a hold never reaches the game", async (t) => {
  const page = await open(t, { paused: true });
  await page.hold();
  page.pointer("down");
  await page.hold(false);
  await page.posted();
  page.calls();
  page.pointer("up");
  page.frame();
  assert.deepEqual(page.calls(), []);
  assert.deepEqual(await page.posted(), []);
});

test("a restore replaces an earlier press, so the release cancels nothing", async (t) => {
  const page = await open(t, { paused: true });
  page.pointer("down");
  await page.hold();
  await page.restore(checkpoint());
  await page.hold(false);
  page.calls();
  page.pointer("up");
  page.frame();
  assert.deepEqual(page.calls(), []);
});

test("a scripted press outlives a hold", async (t) => {
  const page = await open(t, { paused: true });
  await page.hold();
  await page.call({ op: DOWN, pointer: 0x10001 }); // a replayed finger, not one on this screen
  await page.hold(false);
  page.frame();
  assert.equal(page.screen.state[POINTER], 0x10001);
});

test("a gamepad button pressed during a hold must be released first", async (t) => {
  const page = await open(t, { paused: true });
  await page.hold();
  page.navigator.pads = [null, pad(START_BUTTON)]; // it connects by being pressed
  page.connect();
  await page.hold(false);
  page.calls();
  page.frame();
  assert.deepEqual(page.calls(), []);
  page.navigator.pads = [null, pad()];
  page.frame();
  page.navigator.pads = [null, pad(START_BUTTON)];
  page.frame();
  assert.deepEqual(page.calls(), [{ op: RENDER, ticks: 0, paused: 0 }]);
});

// The window during a hold

test("turning a held window only redraws, and the release fits the stage", async (t) => {
  const page = await open(t, { paused: true });
  const { state } = await page.hold();
  await page.posted();
  const { draws } = page.screen;
  page.resize(TALL);
  assert.equal(page.screen.draws, draws + 1); // resizing cleared the canvas
  assert.deepEqual((await page.call()).state, state);
  assert.deepEqual((await page.hold()).state, state);
  assert.deepEqual(page.changes(), []);
  await page.posted();

  const released = await page.hold(false);
  assert.deepEqual(released.state, state);
  page.frame();
  assert.deepEqual(page.changes().map(({ op }) => op), [RESIZE]);
  assert.deepEqual(await page.posted(), [[released.id, undefined], [0, RESIZE]]);
});

test("a hold right after a tall load leaves the pending turn for the release", async (t) => {
  const page = await open(t, { size: TALL });
  assert.equal((await page.hold()).state[TALL_FLAG], 0);
  assert.equal((await page.call()).state[TALL_FLAG], 0);
  await page.hold(false);
  page.frame();
  assert.equal(page.screen.state[TALL_FLAG], 1);
});

test("hiding and showing a held page neither suspends nor resumes the game", async (t) => {
  const page = await open(t);
  const { state } = await page.hold();
  await page.posted();
  page.calls();
  page.show(false);
  page.show(true);
  page.show(false);
  assert.deepEqual(page.calls(), []);
  assert.deepEqual(await page.posted(), []);
  assert.deepEqual((await page.hold(false)).state, state);
  assert.ok(!page.waiting()); // still hidden
  page.show(true);
  page.frame(60_000);
  page.frame();
  assert.deepEqual(page.changes(), [{ op: RENDER, ticks: 1, paused: 0 }]);
});

for (const restored of [false, true]) {
  test(`a page hidden before the hold ${restored ? "needs no resume after a restore" : "resumes after the release"}`, async (t) => {
    const page = await open(t, { paused: true });
    page.show(false);
    assert.equal((await page.hold()).state[SUSPENDED], 1);
    page.show(true);
    if (restored) assert.equal((await page.restore(checkpoint())).type, "frame");
    page.calls();
    await page.hold(false);
    page.frame();
    assert.deepEqual(page.changes().map(({ op }) => op), restored ? [] : [RESUME]);
    assert.equal(page.screen.state[SUSPENDED], 0);
  });
}

test("a new revision loads into a held game, which stays held", async (t) => {
  const page = await open(t);
  await page.hold();
  assert.equal((await page.load(NEXT_REVISION)).revision, NEXT_REVISION);
  assert.ok(!page.waiting());
  assert.equal((await page.restore(checkpoint(), { revision: NEXT_REVISION })).revision, NEXT_REVISION);
  assert.match((await page.restore(checkpoint())).error, /another revision/);
});

// Restore

test("a restore draws the exact checkpoint once and play continues from it", async (t) => {
  const page = await open(t);
  await page.call({ ticks: 5 });
  await page.hold();
  page.calls();
  const saved = checkpoint();
  const paused = await page.restore(saved);
  assert.deepEqual([paused.type, paused.state, paused.paused, paused.revision, paused.activated, paused.command],
    ["frame", saved, true, REVISION, 0, 0]);
  assert.deepEqual(page.calls(), [{ op: RENDER, ticks: 0, paused: 1 }]);
  assert.deepEqual(page.screen.state, saved);
  assert.match(page.document.title, /paused$/);

  assert.equal((await page.call({ ticks: 2 })).state[TICK], 902);
  const running = await page.restore(saved, { paused: false }); // back again, now running
  assert.deepEqual([running.state, running.paused], [saved, false]);
  assert.ok(!page.waiting());
  page.calls();
  await page.hold(false);
  page.frame(60_000);
  page.frame();
  assert.equal(page.screen.state[TICK], 901);
});

test("a restore needs a hold", async (t) => {
  const page = await open(t, { paused: true });
  rejects(await page.restore(checkpoint()), /needs a held preview/);
  await page.hold();
  await page.hold(false);
  page.calls();
  rejects(await page.restore(checkpoint()), /needs a held preview/);
  assert.deepEqual(page.calls(), []);
});

test("a game with a fixed stage can be held but not restored", async (t) => {
  const page = await open(t, { schema: 1, paused: true });
  assert.equal((await page.hold()).type, "frame");
  rejects(await page.restore(checkpoint()), /does not support restore/);
  rejects(await page.restore(checkpoint({ 0: 1 })), /does not support restore/);
});

const refuse = (message) => () => { throw new Error(message); };
const REFUSALS = [
  ["a held press", { state: checkpoint({ [HELD]: 1, [POINTER]: 1 }) }, /held press/],
  ["a pointer without a control", { state: checkpoint({ [POINTER]: 1 }) }, /held press/],
  ["a suspended game", { state: checkpoint({ [SUSPENDED]: 1 }) }, /suspended/],
  ["a pending command", { state: checkpoint({ [PENDING]: 2 }) }, /pending command/],
  ["another schema", { state: checkpoint({ 0: 1 }) }, /state schema/],
  ["a request for a new game", { state: Array(32).fill(0) }, /state schema/],
  ["a short state", { state: checkpoint().slice(1) }, /invalid state/],
  ["a long state", { state: [...checkpoint(), 0] }, /invalid state/],
  ["no state", { state: undefined }, /invalid state/],
  ["a negative word", { state: checkpoint({ [MOTES]: -1 }) }, /invalid state/],
  ["an oversized word", { state: checkpoint({ [MOTES]: ANY + 1 }) }, /invalid state/],
  ["a fraction", { state: checkpoint({ [MOTES]: 0.5 }) }, /invalid state/],
  ["a missing word", { state: checkpoint({ [MOTES]: null }) }, /invalid state/],
  ["a numeric pause", { paused: 1 }, /invalid paused/],
  ["another revision", { revision: NEXT_REVISION }, /another revision/],
  ["no revision", { revision: undefined }, /another revision/],
  ["a state the game refuses", {}, /bad checkpoint/, { change: refuse("bad checkpoint") }],
  ["a render that changes the state", {}, /render changed state word 1/, { change: (output) => { output[TICK]++; } }],
  ["a render that activates a control", {}, /activated a control/, { change: (output) => { output[ACTIVATED] = 1; } }],
  ["a render that asks for a pause", {}, /requested a pause/, { change: (output) => { output[PAUSE] = 1; } }],
  ["an invalid draw list", {}, /draw count/, { change: (output) => { output[COUNT] = 0; } }],
  ["a failed draw", {}, /cannot draw/, { draw: refuse("cannot draw") }],
];
test("a refused restore keeps the state, pause mode, picture and hold", async (t) => {
  const page = await open(t);
  const { state } = await page.call({ ticks: 5 });
  await page.hold();
  for (const [name, fields, message, rules = {}] of REFUSALS) {
    const { draws } = page.screen;
    Object.assign(page.rules, rules);
    rejects(await page.restore(checkpoint(), fields), message);
    delete page.rules.change;
    delete page.rules.draw;
    assert.equal(page.screen.draws, draws, name);
    const after = await page.call();
    assert.deepEqual([after.state, after.paused], [state, false], name);
    assert.ok(!page.waiting(), name);
  }
  assert.equal((await page.restore(checkpoint())).type, "frame");
});

// Failures around a hold

test("a context lost during a hold comes back held, with the restored state", async (t) => {
  const page = await open(t);
  await page.hold();
  const { state } = await page.restore(checkpoint());
  page.lose();
  rejects(await page.restore(checkpoint({ [TICK]: 1 })), /context lost/);
  await page.recover();
  assert.deepEqual(page.screen.state, state);
  assert.ok(!page.waiting());
  assert.deepEqual((await page.hold()).state, state);
});

test("a hold that cannot draw is not taken, a release that cannot draw still counts", async (t) => {
  const page = await open(t);
  page.lose();
  rejects(await page.hold(), /context lost/);
  await page.recover();
  assert.ok(page.waiting());

  await page.hold();
  page.lose();
  rejects(await page.hold(false), /context lost/);
  await page.recover();
  assert.ok(page.waiting());
});

for (const [name, end] of [
  ["a lost connection", (page) => page.disconnect()],
  ["a stopped service", async (page) => { page.deliver({ type: "stop" }); await settled(); }],
]) {
  test(`${name} ends the hold, so the page stays playable`, async (t) => {
    const page = await open(t);
    await page.hold();
    page.calls();
    await end(page);
    page.frame();
    page.frame();
    assert.deepEqual(page.calls(), [{ op: RENDER, ticks: 1, paused: 0 }]);
    assert.match(page.notice.textContent, /preview/i);
  });
}
