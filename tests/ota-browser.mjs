// Checks installs, rollbacks and blob URL lifetimes in the browser's update host.
// The web host, its input code, the material check and the blob URLs are real. The browser, renderer
// and game are fakes.
// Usage: node --test tests/ota-browser.mjs
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender } from "../platform/web/game.mjs";

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, SUSPEND = 6, RESUME = 7;
const TICK = 1, HELD = 4, POINTER = 5, SUSPENDED = 10; // checkpoint words
const SCHEMA = 3; // the web host restores this one in any mode
const RECT = [0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0];

let page;
globalThis.otaPage = () => page;
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const real = (name) => new URL(`../platform/web/${name}`, import.meta.url);
const STUBS = {
  "./game.mjs": stub(`export { frameHash } from "${real("game.mjs")}";
    export const loadGame = (url) => otaPage().loadGame(url);`),
  "./renderer.mjs": stub(`export { stageViewport } from "${real("renderer.mjs")}";
    export const createRenderer = () => otaPage().createRenderer();`),
};
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});
const { browserHost } = await import("../platform/updates/browser.mjs");

const encode = (value) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
// Browser blob URLs carry their origin. Node labels its blobs with nodedata instead.
const origin = "https://installed.test";
const prefix = "blob:" + origin + "/";
const read = async (url) => (await fetch(url.slice(prefix.length))).text();

/// `game` holds the fake game's rules: `traps` refuses everything, `limit` refuses later ticks.
function bundle(revision, { game = {}, lake = "lake", atlas = "atlas", hue = 0 } = {}) {
  const files = {
    game: encode(game), lake: encode(lake), atlas: encode(atlas),
    material: encode({ hue, exposure: 1, glow: 2, water: 3 }), // not in the order of a load
  };
  const describe = (bytes) => ({ sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length });
  return {
    revision: revision.repeat(16), files,
    manifest: { files: Object.fromEntries(Object.entries(files).map(([role, bytes]) => [role, describe(bytes)])) },
  };
}

function fakeGame({ traps, limit = Infinity }) {
  return {
    destroy() { page.games--; },
    frame(input) {
      const [, ticks, op, , , pointer] = input;
      const output = new Uint32Array(OUTPUT_WORDS);
      output.set(input.subarray(8, 40));
      output[0] = SCHEMA;
      output[TICK] += ticks;
      if (traps || output[TICK] > limit) throw new Error("game refused");
      if (op === DOWN) output.set([1, pointer], HELD);
      if ([UP, CANCEL, SUSPEND].includes(op)) output.fill(0, HELD, POINTER + 1);
      if (op === SUSPEND || op === RESUME) output[SUSPENDED] = op === SUSPEND ? 1 : 0;
      output.set([960, 540], 36);
      output[32] = 1;
      output.set(RECT, 40);
      checkOutput(output);
      checkRender(input, output);
      return output;
    },
  };
}

function open(t, options = {}) {
  const urls = new Set(), inputs = [], closes = [], errors = [];
  const { createObjectURL, revokeObjectURL } = URL;
  t.mock.method(URL, "createObjectURL", (blob) => {
    const url = prefix + createObjectURL(blob);
    urls.add(url);
    return url;
  });
  t.mock.method(URL, "revokeObjectURL", (url) => {
    urls.delete(url);
    revokeObjectURL(url.slice(prefix.length));
  });
  t.mock.method(console, "error", (_, error) => errors.push(error.message));

  const box = { left: 0, top: 0, width: 960, height: 540 };
  const gl = { lost: false, isContextLost: () => gl.lost, drawingBufferWidth: 960, drawingBufferHeight: 540 };
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl, getBoundingClientRect: () => box, setPointerCapture() {},
  });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false, title: "", hasFocus: () => true });
  let pending = null, now = 1000;
  page = {
    games: 0, renderers: 0, shown: null, failCommit: false,
    async loadGame(url) {
      const game = fakeGame(JSON.parse(await read(url)));
      page.games++;
      return game;
    },
    createRenderer() {
      page.renderers++;
      return {
        async prepare({ vert, frag, lake, atlas, material }) {
          const pieces = await Promise.all([vert, frag, lake, atlas].map(read));
          return {
            dynamicStage: true, abort() {},
            commit() {
              if (page.failCommit) throw new Error("commit failed");
              page.shown = [...pieces, ...material];
            },
          };
        },
        draw() {},
        destroy() { page.renderers--; },
      };
    },
  };
  const globals = {
    window, document, navigator: { getGamepads: () => [] }, location: { search: "", origin }, devicePixelRatio: 1,
    requestAnimationFrame: (callback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const fire = (target, type, fields) =>
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));

  const host = browserHost({
    canvas, vert: encode("vert"), frag: encode("frag"),
    onInput: (frame) => inputs.push(frame), onClose: (reason) => closes.push(reason), ...options,
  });
  t.after(async () => {
    await host.close();
    assert.deepEqual([urls.size, page.games, page.renderers], [0, 0, 0], "leaked URLs, games or renderers");
    assert.deepEqual(errors, []);
  });
  return {
    host, urls, inputs, closes, gl,
    errors: () => errors.splice(0),
    call: (fields) => host.call({
      ticks: 0, op: RENDER, x: 0, y: 0, pointer: 0, expected: 0xffffffff, paused: 2, capture: 0, ...fields,
    }),
    running: () => pending !== null,
    frames(count) {
      for (let i = 0; i < count; i++) {
        const callback = pending;
        pending = null;
        callback?.(now += 1000 / 60);
      }
    },
    press: () => fire(canvas, "pointerdown", { pointerId: 1, button: 0, clientX: 480, clientY: 270 }),
    show(on) {
      document.hidden = !on;
      fire(document, "visibilitychange");
    },
    leave: (persisted) => fire(window, "pagehide", { persisted }),
    lose() {
      gl.lost = true;
      fire(canvas, "webglcontextlost");
    },
    async recover() {
      gl.lost = false;
      page.shown = null;
      fire(canvas, "webglcontextrestored");
      for (let i = 0; i < 100 && !page.shown; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    },
  };
}

const save = (tick, paused = false) => {
  const state = Array(32).fill(0);
  state[0] = SCHEMA;
  state[TICK] = tick;
  return { state, paused };
};
const shows = (frame, saved, { revision }) =>
  assert.deepEqual([frame.state, frame.paused, frame.revision], [saved.state, saved.paused, revision]);

test("a first install restores the exact save and stays held until the release", async (t) => {
  const { host, running, frames, press, inputs, call } = open(t);
  const base = bundle("a"), saved = save(900);
  shows(await host.install(base, saved), saved, base);
  assert.deepEqual(page.shown, ["vert", "frag", "lake", "atlas", 3, 2, 1, 0]);
  assert.ok(!running());
  press();
  assert.deepEqual(inputs, []);

  await host.release();
  frames(3);
  assert.equal((await call()).state[TICK], 902);
  press();
  assert.deepEqual(inputs.map(({ id, revision, state }) => [id, revision, state[HELD]]), [[0, base.revision, 1]]);
});

for (const paused of [false, true]) {
  test(`a new game starts ${paused ? "paused" : "running"} on request`, async (t) => {
    const { host, running } = open(t, { paused });
    shows(await host.install(bundle("a"), null), save(0, paused), bundle("a"));
    assert.ok(!running());
    await host.release();
    assert.equal(running(), !paused);
  });
}

test("an update keeps the game, reuses unchanged files and frees replaced ones", async (t) => {
  const { host, urls, call } = open(t);
  await host.install(bundle("a"), save(5));
  const before = new Set(urls);
  assert.equal(before.size, 5);
  await host.release();
  await call({ ticks: 2, paused: 1 });

  const { state, paused } = await host.hold();
  const next = bundle("b", { lake: "new lake", hue: -1 });
  shows(await host.install(next, { state, paused }), save(7, true), next);
  assert.deepEqual(page.shown, ["vert", "frag", "new lake", "atlas", 3, 2, 1, -1]);
  assert.equal(urls.size, 5);
  assert.equal(urls.intersection(before).size, 4);
  assert.deepEqual([page.games, page.renderers], [1, 1]);
});

test("roles with the same content share one URL", async (t) => {
  const { host, urls } = open(t);
  await host.install(bundle("a", { lake: "same", atlas: "same" }), null);
  assert.equal(urls.size, 4);
});

for (const [name, changes, message] of [
  ["traps", { game: { traps: true } }, /game refused/],
  ["refuses the save", { game: { limit: 6 } }, /game refused/],
  ["has an invalid material", { hue: 9 }, /material hue must be a number/],
]) {
  test(`an update that ${name} leaves the old game held and frees its own files`, async (t) => {
    const { host, urls, running, call } = open(t);
    const base = bundle("a"), saved = save(7);
    await host.install(base, saved);
    const before = new Set(urls);
    await assert.rejects(host.install(bundle("b", { lake: "new lake", ...changes }), saved), message);
    assert.deepEqual(urls, before);
    assert.ok(!running());
    shows(await call(), saved, base);
    shows(await host.install(base, saved), saved, base); // the controller's rollback
    await host.release();
    assert.ok(running());
  });
}

test("a rollback works from a state that the old game would refuse", async (t) => {
  const { host, call } = open(t);
  const base = bundle("a", { game: { limit: 10 } }), saved = save(9);
  await host.install(base, saved);
  await host.install(bundle("b", { atlas: "new atlas" }), saved);
  assert.equal((await call({ ticks: 8 })).state[TICK], 17); // a probe
  shows(await host.install(base, saved), saved, base);
  assert.deepEqual(page.shown.slice(2, 4), ["lake", "atlas"]);
});

test("a failed first install leaves nothing behind and can be retried", async (t) => {
  const { host, urls } = open(t);
  await assert.rejects(host.hold(), /no game installed/);
  await assert.rejects(host.install(bundle("b", { game: { traps: true } }), save(3)), /game refused/);
  assert.equal(urls.size, 2); // the shaders
  shows(await host.install(bundle("a"), save(3)), save(3), bundle("a"));
});

test("a save refused after the load leaves nothing half installed", async (t) => {
  const { host, urls } = open(t);
  const base = bundle("a"), saved = save(3);
  await host.install(base, saved);
  await assert.rejects(host.install(bundle("b"), { ...saved, paused: "no" }), /invalid paused/);
  assert.equal(urls.size, 2);
  await assert.rejects(host.hold(), /no game installed/);
  shows(await host.install(base, saved), saved, base);
});

test("a failed swap that also breaks the old picture can be rolled back", async (t) => {
  const { host, errors } = open(t);
  const base = bundle("a"), saved = save(3);
  await host.install(base, saved);
  page.failCommit = true;
  await assert.rejects(host.install(bundle("b"), saved), /commit failed/);
  assert.deepEqual(errors(), ["commit failed"]); // the web host could not redraw either
  page.failCommit = false;
  shows(await host.install(base, saved), saved, base);
});

test("a hold abandoned while hidden does not resume the game twice", async (t) => {
  const { host, inputs, show, frames } = open(t);
  await host.install(bundle("a"), save(3));
  await host.release();
  show(false);
  await host.hold(); // the hold itself already resumed the checkpoint
  await host.release(); // the installer ran out of disk before a trial could begin
  const before = inputs.length;
  show(true);
  frames(2);
  assert.equal(inputs.length, before);
});

test("a hold ends a press and a suspension, so its frame can be restored", async (t) => {
  const { host, press, show, running } = open(t);
  await host.install(bundle("a"), save(3));
  await host.release();
  press();
  let frame = await host.hold();
  shows(frame, save(3), bundle("a"));
  await host.release();

  show(false);
  frame = await host.hold();
  shows(frame, save(3), bundle("a"));
  shows(await host.install(bundle("b"), frame), save(3), bundle("b"));
  await host.release();
  assert.ok(!running()); // still hidden
  show(true);
  assert.ok(running());
});

test("a lost context refuses installs, then comes back from the active files", async (t) => {
  const { host, lose, recover, call, running } = open(t);
  const base = bundle("a", { lake: "old lake" }), next = bundle("b"), saved = save(3);
  await host.install(base, saved);
  await host.install(next, saved);
  lose();
  await assert.rejects(host.install(base, saved), /WebGL context lost/);
  await recover();
  assert.deepEqual(page.shown, ["vert", "frag", "lake", "atlas", 3, 2, 1, 0]);
  shows(await call(), saved, next);
  assert.ok(!running());
});

test("leaving the page closes the host once, but the back button's cache does not", async (t) => {
  const { host, leave, closes, call, urls } = open(t);
  await host.install(bundle("a"), null);
  leave(true);
  assert.equal((await call()).type, "frame");
  leave(false);
  leave(false);
  assert.deepEqual([closes, urls.size], [["page closed"], 0]);
  await assert.rejects(host.install(bundle("a"), null), /host is closed/);
  await assert.rejects(host.hold(), /host is closed/);
});

test("closing during an install frees everything without a close report", async (t) => {
  const { host, closes, urls } = open(t);
  const first = host.install(bundle("a"), null);
  await host.close();
  await assert.rejects(first, /closed/);
  assert.deepEqual([closes, urls.size, page.games, page.renderers], [[], 0, 0, 0]);
});
