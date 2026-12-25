// Checks where an installed shell may load a game from: its own blobs, and nowhere else.
// The host, input and renderer code are real. The browser, its WebGL context and the game are small fakes.
// Usage: node --test tests/ota-web-assets.mjs
import { strict as assert } from "node:assert";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { OUTPUT_WORDS, checkOutput, checkRender } from "../platform/web/game.mjs";

const ORIGIN = "http://127.0.0.1:4173";
const ART = ["vert", "frag", "lake", "atlas"];
const BASE = "0123456789abcdef", UPDATE = "2222222222222222";
const INSTALLED = { installed: true };

// Replace only the module itself. Its URL still has to exist.
const game = {
  destroy() {},
  frame(input) {
    const output = new Uint32Array(OUTPUT_WORDS);
    output.set(input.subarray(8, 40));
    output[0] = 1;
    output[1] += input[1];
    output[32] = 1;
    output.set([0, 0, 0, 10, 10, 0, 0, 0, 0, 0xff, 0, 0], 40);
    checkOutput(output);
    checkRender(input, output);
    return output;
  },
};
globalThis.assetGame = () => game;
const real = new URL("../platform/web/game.mjs", import.meta.url);
const stub = `export { frameHash } from "${real}";
  export const loadGame = async (url) => { await fetch(url); return assetGame(); };`;
registerHooks({
  resolve: (name, context, next) => name === "./game.mjs"
    ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : next(name, context),
});
const { start } = await import("../platform/web/host.mjs");
const { createRenderer } = await import("../platform/web/renderer.mjs");

function png(width, height) {
  const bytes = new Uint8Array(45), view = new DataView(bytes.buffer);
  const words = [[0, 0x89504e47], [4, 0x0d0a1a0a], [8, 13], [12, 0x49484452], [16, width], [20, height], [37, 0x49454e44]];
  for (const [at, word] of words) view.setUint32(at, word);
  return bytes;
}
const FILES = { game: "", vert: "", frag: "", lake: png(16, 16), atlas: png(1024, 512) };

/// Enough WebGL for renderer.mjs to accept any shaders. Constants are their own names.
function fakeGl() {
  const attributes = ["aRect", "aSource", "aStyle"];
  const uniforms = Object.entries({ uLake: "SAMPLER_2D", uAtlas: "SAMPLER_2D", uTime: "FLOAT", uMaterial: "FLOAT_VEC4" });
  const gl = {
    lost: false, draws: 0, drawingBufferWidth: 960, drawingBufferHeight: 540,
    isContextLost: () => gl.lost,
    getError: () => "NO_ERROR",
    getExtension: () => null,
    getParameter: () => 4096,
    getProgramParameter: (_, name) => ({ LINK_STATUS: true, ACTIVE_ATTRIBUTES: 3, ACTIVE_UNIFORMS: 4 })[name],
    getActiveAttrib: (_, i) => ({ name: attributes[i], type: "UNSIGNED_INT_VEC4", size: 1 }),
    getAttribLocation: (_, name) => attributes.indexOf(name),
    getActiveUniform: (_, i) => ({ name: uniforms[i][0], type: uniforms[i][1], size: 1 }),
    getUniformLocation: (_, name) => ({ name }),
    drawArraysInstanced: () => { gl.draws++; },
  };
  for (const kind of ["Shader", "Program", "Texture", "Buffer"]) gl[`create${kind}`] = () => ({});
  return new Proxy(gl, { get: (target, name) => target[name] ?? (/^[A-Z]/.test(name) ? name : () => {}) });
}

/// A page at ORIGIN. `files` maps each URL that exists to its bytes. `fetched` returns the new requests.
function browser() {
  const files = new Map(), requests = [];
  const gl = fakeGl();
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => gl,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 540 }),
  });
  const globals = {
    window: new EventTarget(), devicePixelRatio: 1,
    document: Object.assign(new EventTarget(), { hidden: false, title: "", hasFocus: () => true }),
    location: { search: "", href: `${ORIGIN}/`, origin: ORIGIN },
    HTMLImageElement: class {},
    fetch: async (url) => {
      const { href } = new URL(url, ORIGIN);
      requests.push(href);
      if (!files.has(href)) throw new TypeError("Failed to fetch");
      return new Response(files.get(href));
    },
    createImageBitmap: async (blob) => {
      const view = new DataView(await blob.arrayBuffer());
      return { width: view.getUint32(16), height: view.getUint32(20) };
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const publish = (revision, prefix) => {
    const manifest = { revision, material: [1, 1, 1, 1] };
    for (const [name, bytes] of Object.entries(FILES)) {
      manifest[name] = `${prefix}${revision}-${name}`;
      files.set(new URL(manifest[name], ORIGIN).href, bytes);
    }
    return manifest;
  };
  return {
    canvas, gl, files,
    fetched: () => requests.splice(0).sort(),
    blobs: (revision = BASE) => publish(revision, `blob:${ORIGIN}/`),
    served: (revision = BASE) => publish(revision, "/art/"),
    async replaceContext() {
      gl.lost = true;
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      gl.lost = false;
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      for (let i = 0; i < 20; i++) await new Promise(setImmediate); // the assets load again
    },
  };
}

const urls = (manifest, names) => names.map((name) => new URL(manifest[name], ORIGIN).href).sort();

const FOREIGN = [
  "blob:http://127.0.0.1:41730/id", "blob:http://127.0.0.1/id", "blob:https://127.0.0.1:4173/id",
  "blob:http://127.0.0.1:4173@example.com/id", "blob:null/id", "https://example.com/art/id",
  `${ORIGIN}0/art/id`, `${ORIGIN}/id`, "/art/../id", "data:,id", "file:///art/id", "",
];
const RULES = {
  installed: [INSTALLED, "blobs", [...FOREIGN, `${ORIGIN}/art/id`, "/art/id", `/blob:${ORIGIN}/id`], "a same-origin blob URL"],
  preview: [undefined, "served", [...FOREIGN, `blob:${ORIGIN}/id`, `blob:${ORIGIN}/art/id`], "a same-origin /art/ URL"],
};

for (const [mode, [options, kind, refused, expected]] of Object.entries(RULES)) {
  test(`the ${mode} renderer needs ${expected}, and requests nothing else`, async () => {
    const page = browser();
    const renderer = createRenderer(page.canvas, options);
    const manifest = page[kind]();
    for (const name of ART) {
      for (const url of refused) {
        await assert.rejects(renderer.prepare({ ...manifest, [name]: url }), { message: `${name} must be ${expected}` }, url);
      }
      await assert.rejects(renderer.prepare({ ...manifest, [name]: undefined }), { message: `manifest has no ${name} URL` });
    }
    assert.deepEqual(page.fetched(), []);
    (await renderer.prepare(manifest)).commit();
    assert.deepEqual(page.fetched(), urls(manifest, ART));
    renderer.destroy();
  });
}

test("a decoded page background must match the art URL and cannot replace a signed asset", async () => {
  const page = browser();
  const manifest = page.served();
  const url = new URL(manifest.lake, ORIGIN).href;
  const image = (changes) => Object.assign(new HTMLImageElement(), {
    complete: true, src: url, currentSrc: url, srcset: "", naturalWidth: 16, naturalHeight: 16,
  }, changes);
  const installed = createRenderer(page.canvas, INSTALLED);
  await assert.rejects(installed.prepare(page.blobs(), { lakeImage: image() }), /cannot use a page background/);
  assert.deepEqual(page.fetched(), []);
  installed.destroy();

  const preview = createRenderer(page.canvas);
  const lakeImage = image();
  await assert.rejects(preview.prepare({ ...manifest, lake: "/outside" }, { lakeImage }), /same-origin/);
  for (const change of [{ complete: false }, { srcset: "other" }, { currentSrc: url + "other" }]) {
    await assert.rejects(preview.prepare(manifest, { lakeImage: image(change) }), /decoded lake image/);
  }
  await assert.rejects(preview.prepare(manifest, { lakeImage: image({ naturalWidth: 4097 }) }), /each side/);
  page.fetched();
  (await preview.prepare(manifest, { lakeImage })).commit();
  assert.deepEqual(page.fetched(), urls(manifest, ART.filter((name) => name !== "lake")));
  preview.destroy();
});

test("blobs need an explicit installed flag", async () => {
  for (const options of [[], [{}], [{ installed: undefined }], [{ installed: false }]]) {
    const page = browser();
    const renderer = createRenderer(page.canvas, ...options);
    await assert.rejects(renderer.prepare(page.blobs()), { message: "vert must be a same-origin /art/ URL" });
    renderer.destroy();
  }
});

/// The real host, paused. Errors it logs fail the test unless `errors` takes them.
function open(t, page, options) {
  const errors = [];
  t.mock.method(console, "error", (_, error) => errors.push(error.message));
  const app = start(page.canvas, () => {}, true, options);
  t.after(() => {
    app.destroy();
    assert.deepEqual(errors, []);
  });
  const call = { id: 9, ticks: 1, op: 0, x: 0, y: 0, pointer: 0, expected: 0xffffffff, paused: 2, capture: 0 };
  return { app, errors: () => errors.splice(0), step: async () => (await app.call(call)).state[1] };
}

for (const [mode, [options, kind]] of Object.entries(RULES)) {
  test(`the ${mode} host updates, and rebuilds a lost context from the active files`, async (t) => {
    const page = browser();
    const { app, step } = open(t, page, options);
    const base = page[kind](), update = page[kind](UPDATE);
    await app.load(base, 1);
    assert.equal(await step(), 1);
    assert.equal((await app.load(update, 2)).revision, UPDATE);
    for (const url of urls(base, Object.keys(FILES))) page.files.delete(url); // replaced, so revoked
    page.fetched();

    for (const tick of [2, 3]) {
      await page.replaceContext();
      assert.deepEqual(page.fetched(), urls(update, ART)); // the module is still in memory
      const { draws } = page.gl;
      assert.equal(await step(), tick);
      assert.equal(page.gl.draws, draws + 1);
    }
  });
}

test("a refused or failed update leaves the installed game and its blobs in use", async (t) => {
  const page = browser();
  const { app, step } = open(t, page, INSTALLED);
  const base = page.blobs();
  await app.load(base, 1);
  page.fetched();

  const update = page.blobs(UPDATE);
  for (const url of [...RULES.installed[2], undefined]) {
    await assert.rejects(app.load({ ...update, game: url }, 2), { message: "game must be a same-origin blob URL" }, url);
  }
  assert.deepEqual(page.fetched(), []);
  await assert.rejects(app.load({ ...update, lake: "/art/id" }, 3), { message: "lake must be a same-origin blob URL" });
  for (const name of Object.keys(FILES)) {
    page.blobs(UPDATE);
    page.files.delete(update[name]);
    await assert.rejects(app.load(update, 4), { message: "Failed to fetch" }, name);
  }
  assert.equal(app.revision, BASE);
  assert.equal(await step(), 1);

  page.fetched();
  await page.replaceContext();
  assert.deepEqual(page.fetched(), urls(base, ART));
  assert.equal(await step(), 2);
});

test("blobs revoked too early stop a rebuild, and another load recovers the same checkpoint", async (t) => {
  const page = browser();
  const { app, errors, step } = open(t, page, INSTALLED);
  await app.load(page.blobs(), 1);
  assert.equal(await step(), 1);
  page.files.clear();
  await page.replaceContext();
  assert.deepEqual(errors(), ["Failed to fetch"]);
  await assert.rejects(step(), { message: "WebGL context lost" });
  await app.load(page.blobs(UPDATE), 2);
  assert.equal(await step(), 2);
});
