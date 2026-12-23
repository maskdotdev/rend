// Checks that an installed shell can restore a saved Wispwake game through the web host.
// The host and input code are real. The browser, the renderer and the game are small fakes.
// tests/preview-restore-web.mjs covers holds, and restores by the preview service.
// Usage: node --test tests/ota-web-restore.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender } from "../platform/web/game.mjs";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, SUSPEND = 6;
// Checkpoint words
const TICK = 1, SCORE = 2, HELD = 4, POINTER = 5, HELP = 6, PROGRESS = 8, NEXT = 9, SUSPENDED = 10, RESERVED = 15;
const COUNT = 32, ACTIVATED = 33, COMMAND = 34, PAUSE = 35, STAGE = 36, PACKETS = 40;
const ANY = 0xffffffff;
const RECT = [0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0];
const LEFT_X = 345, RIGHT_X = 615, TARGET_Y = 290;
const BASE = "0123456789abcdef", UPDATE = "2222222222222222";
const INSTALLED = { installed: true };
const ORIGIN = "http://127.0.0.1:4173";

let browser;
globalThis.installedBrowser = () => browser;
const real = (name) => new URL(`../platform/web/${name}`, import.meta.url);
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const STUBS = {
  "./game.mjs": stub(`export { frameHash } from "${real("game.mjs")}";
    export const loadGame = async () => installedBrowser().game;`),
  "./renderer.mjs": stub(`export { stageViewport } from "${real("renderer.mjs")}";
    export const createRenderer = () => installedBrowser().renderer;`),
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");

/// Two spirits split the stage. Tapping the next one scores. The real output checks apply.
function fakeGame(schema, calls, rules) {
  return {
    destroy() {},
    frame(input) {
      const [, ticks, op, x, , pointer] = input;
      calls.push({ op, ticks });
      const output = new Uint32Array(OUTPUT_WORDS);
      output.set(input.subarray(8, 40));
      if (output[RESERVED]) throw new Error("invalid checkpoint");
      if (!output[0]) output.set([schema, ...Array(8).fill(0), 1]);
      output[TICK] += ticks;
      const spirit = x < 480 ? 1 : 2;
      if (op === DOWN && !output[HELD]) output.set([spirit, pointer], HELD);
      if (op === UP && output[POINTER] === pointer) {
        if (output[HELD] === spirit) output[ACTIVATED] = output[COMMAND] = spirit;
        if (output[ACTIVATED] === output[NEXT]) {
          output[SCORE] += 100;
          output[PROGRESS]++;
          output[NEXT] = 3 - output[NEXT];
        }
      }
      if ([UP, CANCEL, SUSPEND].includes(op)) output.fill(0, HELD, POINTER + 1);
      if (op === SUSPEND) output[SUSPENDED] = 1;
      output[COUNT] = 1;
      if (schema === 3) output.set([960, 540], STAGE);
      output.set(RECT, PACKETS);
      rules.change?.(output);
      checkOutput(output);
      checkRender(input, output);
      return output;
    },
  };
}

/// An app with the base game loaded. `options` are the arguments of `start` after `startPaused`.
async function open(t, { options = [INSTALLED], schema = 1, paused = false } = {}) {
  const calls = [], reports = [], rules = {};
  const screen = { state: null, draws: 0 };
  const box = { left: 0, top: 0, width: 960, height: 540 };
  let pending = null, now = 1000, lost = false, lastId = 0;
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => ({ isContextLost: () => lost, drawingBufferWidth: 960, drawingBufferHeight: 540 }),
    getBoundingClientRect: () => box,
    setPointerCapture() {},
  });
  const document = Object.assign(new EventTarget(), { hidden: false, title: "", hasFocus: () => true });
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
    document, window: new EventTarget(), location: { search: "", origin: ORIGIN }, devicePixelRatio: 1,
    requestAnimationFrame: (callback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const logged = t.mock.method(console, "error", () => {});

  const app = start(canvas, (frame) => reports.push(frame), paused, ...options);
  t.after(() => {
    app.destroy();
    assert.deepEqual(logged.mock.calls.map(({ arguments: [, error] }) => error.message), []);
  });
  const fire = (type, fields) =>
    canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));

  const self = {
    app, screen, rules, document,
    load: (revision = BASE) => app.load({ revision, game: `blob:${ORIGIN}/${revision}` }, ++lastId),
    hold: (held = true) => app.hold({ id: ++lastId, held }),
    restore: (state, fields) =>
      app.restore({ id: ++lastId, state, paused: true, revision: BASE, ...fields }),
    calls: () => calls.splice(0),
    pointer: (type, x) => fire(`pointer${type}`, { pointerId: 1, button: 0, clientX: x, clientY: TARGET_Y }),
    /// Taps like a player and returns the receipt of the release.
    tap(x) {
      self.pointer("down", x);
      self.pointer("up", x);
      return reports.splice(0).at(-1);
    },
    async replaceContext() {
      lost = true;
      fire("webglcontextlost");
      lost = false;
      fire("webglcontextrestored");
      await new Promise(setImmediate);
    },
    waiting: () => pending !== null,
    frame(elapsed = 1000 / 60) {
      now += elapsed;
      const callback = pending;
      pending = null;
      callback?.(now);
    },
  };
  await self.load();
  self.calls();
  return self;
}

/// A saved Wispwake game, two taps into its first round.
const saved = (fields = {}) => {
  const state = Array(32).fill(0);
  const words = { 0: 1, [TICK]: 900, [SCORE]: 200, 3: 2, [PROGRESS]: 2, [NEXT]: 2, 11: 1, 12: 1, 13: 40, 14: 2 };
  for (const [word, value] of Object.entries({ ...words, ...fields })) state[word] = value;
  return state;
};

test("a fixed stage restores only for a shell that asks to", async (t) => {
  for (const options of [[], [undefined], [{}], [{ installed: false }]]) {
    const page = await open(t, { options });
    await page.hold();
    page.calls();
    await assert.rejects(page.restore(saved()), { message: "this game does not support restore" });
    assert.deepEqual(page.calls(), []);
  }
});

for (const paused of [true, false]) {
  test(`a save comes back exactly, ${paused ? "paused" : "running"}, in one frame`, async (t) => {
    const page = await open(t, { paused: !paused });
    await page.hold();
    page.calls();
    const { draws } = page.screen;
    const state = saved({ [HELP]: paused ? 1 : 0 });
    const receipt = await page.restore(state, { paused });
    assert.deepEqual([receipt.type, receipt.revision, receipt.state, receipt.paused, receipt.activated, receipt.command],
      ["frame", BASE, state, paused, 0, 0]);
    assert.deepEqual(page.calls(), [{ op: RENDER, ticks: 0 }]);
    assert.deepEqual([page.screen.state, page.screen.draws], [state, draws + 1]);
    assert.equal(page.document.title, `Wispwake ${BASE}${paused ? " paused" : ""}`);

    await page.hold(false);
    page.frame(60_000); // the time away is not caught up
    page.frame();
    assert.equal(page.screen.state[TICK], paused ? 900 : 901);
    assert.equal(page.waiting(), !paused);
  });
}

test("the next tap after a restore gives the result it would have given before", async (t) => {
  const before = await open(t, { paused: true });
  const { state } = before.tap(LEFT_X);
  assert.equal(state[SCORE], 100);
  const expected = before.tap(RIGHT_X);
  assert.deepEqual([expected.activated, expected.command, expected.state[SCORE]], [2, 2, 200]);

  const after = await open(t, { paused: true });
  await after.hold();
  await after.restore(state);
  await after.hold(false);
  assert.deepEqual(after.tap(RIGHT_X), expected);
});

test("a restore needs a hold", async (t) => {
  const page = await open(t);
  const refused = { message: "restore needs a held preview" };
  await assert.rejects(page.restore(saved()), refused);
  await page.hold();
  await page.hold(false);
  await assert.rejects(page.restore(saved()), refused);
});

test("a restore replaces an earlier press, so the release cancels nothing", async (t) => {
  const page = await open(t, { paused: true });
  page.pointer("down", LEFT_X);
  await page.hold();
  await page.restore(saved());
  await page.hold(false);
  page.calls();
  page.pointer("up", LEFT_X);
  page.frame();
  assert.deepEqual(page.calls(), []);
  assert.deepEqual(page.screen.state, saved());
});

const refuse = (message) => () => { throw new Error(message); };
const REFUSALS = [
  ["a held press", { state: saved({ [HELD]: 1, [POINTER]: 1 }) }, /held press/],
  ["a pointer without a control", { state: saved({ [POINTER]: 1 }) }, /held press/],
  ["a control without a pointer", { state: saved({ [HELD]: 1 }) }, /held press/],
  ["a suspended game", { state: saved({ [SUSPENDED]: 1 }) }, /suspended/],
  ["a dynamic game's save", { state: saved({ 0: 3 }) }, /state schema/],
  ["a later schema", { state: saved({ 0: 2 }) }, /state schema/],
  ["a request for a new game", { state: Array(32).fill(0) }, /state schema/],
  ["a short state", { state: saved().slice(1) }, /invalid state/],
  ["a long state", { state: [...saved(), 0] }, /invalid state/],
  ["raw words", { state: Uint32Array.from(saved()) }, /invalid state/],
  ["an oversized word", { state: saved({ [SCORE]: ANY + 1 }) }, /invalid state/],
  ["a missing word", { state: saved({ [SCORE]: undefined }) }, /invalid state/],
  ["a numeric pause", { paused: 1 }, /invalid paused/],
  ["another revision's save", { revision: UPDATE }, /another revision/],
  ["no revision", { revision: undefined }, /another revision/],
  ["no id", { id: undefined }, /invalid id/],
  ["a help flag of 2", { state: saved({ [HELP]: 2 }) }, /help flag is 2/],
  ["a state the game refuses", { state: saved({ [RESERVED]: 1 }) }, /invalid checkpoint/],
  ["a game that changes the score", {}, /render changed state word 2/, { change: (output) => { output[SCORE]++; } }],
  ["a game that activates a control", {}, /activated a control/, { change: (output) => { output[ACTIVATED] = 1; } }],
  ["a game that asks for a pause", {}, /requested a pause/, { change: (output) => { output[PAUSE] = 1; } }],
  ["a game that issues a command", {}, /pending command/, { change: (output) => { output[COMMAND] = 1; } }],
  ["a failed draw", {}, /cannot draw/, { draw: refuse("cannot draw") }],
];
test("a refused restore keeps the working game, its pause mode, the picture and the hold", async (t) => {
  const page = await open(t);
  page.tap(LEFT_X);
  const { state } = await page.hold();
  assert.equal(state[SCORE], 100);
  const { draws } = page.screen;
  for (const [name, fields, message, rules = {}] of REFUSALS) {
    Object.assign(page.rules, rules);
    await assert.rejects(page.restore(saved(), fields), message, name);
    delete page.rules.change;
    delete page.rules.draw;
    assert.equal(page.screen.draws, draws, name);
    assert.ok(!page.waiting(), name);
  }
  const after = await page.hold();
  assert.deepEqual([after.state, after.paused], [state, false]);
  assert.deepEqual((await page.restore(saved())).state, saved());
});

test("a save survives an update and a lost context", async (t) => {
  const page = await open(t);
  await page.hold();
  await page.restore(saved());
  assert.deepEqual((await page.load(UPDATE)).state, saved());
  await assert.rejects(page.restore(saved()), /another revision/);
  const later = saved({ [TICK]: 1200 });
  assert.deepEqual((await page.restore(later, { revision: UPDATE })).state, later);

  await page.replaceContext();
  assert.deepEqual(page.screen.state, later);
  assert.ok(!page.waiting()); // still held
});

test("an installed dynamic game still takes only its own saves", async (t) => {
  const page = await open(t, { schema: 3 });
  await page.hold();
  await assert.rejects(page.restore(saved()), /state schema/);
  const state = saved({ 0: 3 });
  assert.deepEqual((await page.restore(state)).state, state);
});
