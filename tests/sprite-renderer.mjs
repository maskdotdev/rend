// Checks the sprite-only mode of the web game loader and renderer, and that nothing changes without it.
// The loader and renderer are real. The browser and its WebGL context are small fakes.
// Usage: node --test tests/sprite-renderer.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { INPUT_WORDS, OUTPUT_WORDS, checkOutput, createGame, createGameSync } from "../platform/web/game.mjs";
import { createRenderer } from "../platform/web/renderer.mjs";

const SPRITE_ONLY = { sprites: true };
const EXPORTED = { installed: true, sprites: true };
const SOLID = [0, 4096, 4096, 960, 540, 0, 0, 0, 0, 0x102030ff, 0, 0];
const SPRITE = [1, 4096, 4096, 24, 12, 488, 244, 24, 12, 0xffffffff, 0, 0]; // ends at 512, 256
const EFFECTS = [
  [1, 4096, 4096, 24, 12, 1000, 500, 24, 12, 0xffffffff, 1000, 1000],
  ...[2, 3, 5].map((kind) => [kind, ...SOLID.slice(1)]), [4, ...SOLID.slice(1)].with(10, 1000),
];

function output(...packets) {
  const words = new Uint32Array(OUTPUT_WORDS);
  words.set([3, 60]);
  words[32] = packets.length;
  words.set([960, 540], 36);
  packets.forEach((packet, i) => words.set(packet, 40 + i * 12));
  return words;
}

// Frames

const REFUSED = [
  [SOLID.with(0, 2), /^draw 1: kind 2 is not available in a sprite-only game$/],
  [SOLID.with(0, 3), /^draw 1: kind 3 is not available/], [SOLID.with(0, 4), /^draw 1: kind 4 is not available/],
  [SOLID.with(0, 5), /^draw 1: kind 5 is not available/], [SOLID.with(0, 6), /^draw 1: unknown kind 6$/],
  [SPRITE.with(5, 489), /^draw 1: source 489, 244, 24 x 12 is outside the atlas$/],
  [SPRITE.with(6, 245), /outside the atlas/], [SPRITE.with(7, 25), /outside the atlas/], [SPRITE.with(8, 13), /outside the atlas/],
  [SPRITE.with(7, 0), /outside the atlas/], [SPRITE.with(5, 0xffffffff), /outside the atlas/],
  [SPRITE.with(10, 1), /^draw 1: effect 1, extra 0 is over 0, 0$/], [SPRITE.with(11, 1), /^draw 1: effect 0, extra 1 is over 0, 0$/],
  [SOLID.with(10, 1), /effect 1/], [SOLID.with(11, 1), /extra 1/], [SOLID.with(5, 1), /must not have a source/],
];

test("a sprite-only frame holds solids and plain sprites from the small atlas", () => {
  checkOutput(output(SOLID, SPRITE, SPRITE.with(5, 0).with(6, 0).with(7, 512).with(8, 256)), SPRITE_ONLY);
  checkOutput(output(...Array(1024).fill(SPRITE)), SPRITE_ONLY);
  for (const [packet, message] of REFUSED) {
    assert.throws(() => checkOutput(output(SOLID, packet), SPRITE_ONLY), { message }, String(packet));
  }
});

test("every effect and the large atlas still pass by default", () => {
  for (const options of [[], [{}], [{ sprites: false }]]) checkOutput(output(...EFFECTS), ...options);
});

test("only a browser game that asks gets sprites from a 2048 pixel atlas", () => {
  const far = SPRITE.with(5, 1024).with(6, 1024).with(7, 1024).with(8, 1024);
  checkOutput(output(far), { largeAtlas: true });
  assert.throws(() => checkOutput(output(far)), { message: "draw 0: source 1024, 1024, 1024 x 1024 is outside the atlas" });
  assert.throws(() => checkOutput(output(far.with(5, 1025)), { largeAtlas: true }), { message: /outside the atlas/ });
  assert.throws(() => checkOutput(output(far), { ...SPRITE_ONLY, largeAtlas: true }), { message: /outside the atlas/ });
});

/// A module whose rend_frame always returns `words`, stored at address 0.
function moduleWith(words) {
  const leb = (value) => value < 128 ? [value] : [(value & 127) | 128, ...leb(value >>> 7)];
  const sized = (bytes) => [...leb(bytes.length), ...bytes];
  const section = (id, ...items) => [id, ...sized([items.length, ...items.flat()])];
  const text = (value) => sized([...Buffer.from(value)]);
  const data = [...new Uint8Array(words.slice(0, 40 + words[32] * 12).buffer)];
  const copy = [0x20, 2, 0x41, 0, 0x41, ...leb(data.length), 0xfc, 10, 0, 0, 0x41, 1]; // to the output, returns 1
  const bump = [0x23, 0, 0x23, 0, 0x20, 0, 0x6a, 0x24, 0]; // returns the global, then adds the size to it
  return Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f], [0x60, 2, 0x7f, 0x7f, 1, 0x7f]),
    ...section(3, [0], [1]),
    ...section(5, [0, 1]),
    ...section(6, [0x7f, 1, 0x41, 0x80, 0x08, 0x0b]), // starts at 1024
    ...section(7, [...text("memory"), 2, 0], [...text("rend_frame"), 0, 0], [...text("blood_alloc"), 0, 1]),
    ...section(10, ...[copy, bump].map((body) => sized([0, ...body, 0x0b]))),
    ...section(11, [0, 0x41, 0, 0x0b, ...sized(data)]),
  ]);
}

const newGame = () => {
  const input = new Uint32Array(INPUT_WORDS);
  input.set([2, 0, 4, 0, 0, 0, 0xffffffff, 0]);
  return input;
};

for (const [name, create] of Object.entries({ createGame, createGameSync })) {
  test(`${name} applies the sprite-only limits to every frame, only on request`, async () => {
    const plain = await create(moduleWith(output(SOLID, SPRITE)), SPRITE_ONLY);
    assert.deepEqual([...plain.frame(newGame()).subarray(52, 64)], SPRITE);

    const effects = moduleWith(output(SOLID, EFFECTS[1]));
    const strict = await create(effects, SPRITE_ONLY);
    for (let i = 0; i < 2; i++) assert.throws(() => strict.frame(newGame()), /draw 1: kind 2 is not available/);
    for (const options of [[], [{}]]) assert.equal((await create(effects, ...options)).frame(newGame())[32], 2);
  });
}

// Rendering

const ORIGIN = "http://127.0.0.1:4173";
const SMALL = "uniform vec2 uStage; uniform sampler2D uAtlas;";
const LARGE = "uniform sampler2D uLake; uniform sampler2D uAtlas; uniform float uTime; uniform vec4 uMaterial;";

function png(width, height) {
  const bytes = new Uint8Array(45), view = new DataView(bytes.buffer);
  const words = [[0, 0x89504e47], [4, 0x0d0a1a0a], [8, 13], [12, 0x49484452], [16, width], [20, height], [37, 0x49454e44]];
  for (const [at, word] of words) view.setUint32(at, word);
  return bytes;
}

/// Enough WebGL for renderer.mjs. Constants are their own names. Uniforms come from the shader source.
function fakeGl() {
  const types = { sampler2D: "SAMPLER_2D", float: "FLOAT", vec2: "FLOAT_VEC2", vec4: "FLOAT_VEC4" };
  const attributes = ["aRect", "aSource", "aStyle"];
  let unit;
  const gl = {
    lost: false, draws: 0, set: {}, bound: {}, live: new Set(),
    drawingBufferWidth: 1920, drawingBufferHeight: 1080,
    isContextLost: () => gl.lost,
    getError: () => "NO_ERROR",
    getExtension: () => null,
    getParameter: () => 4096,
    shaderSource(shader, source) {
      shader.uniforms = Array.from(source.matchAll(/uniform (\w+) (\w+);/g), ([, type, name]) => ({ name, type: types[type], size: 1 }));
    },
    attachShader: (program, shader) => { program.uniforms = [...program.uniforms ?? [], ...shader.uniforms]; },
    getProgramParameter: (program, name) => ({
      LINK_STATUS: true, ACTIVE_ATTRIBUTES: attributes.length, ACTIVE_UNIFORMS: program.uniforms.length,
    })[name],
    getActiveAttrib: (_, i) => ({ name: attributes[i], type: "UNSIGNED_INT_VEC4", size: 1 }),
    getAttribLocation: (_, name) => attributes.indexOf(name),
    getActiveUniform: (program, i) => program.uniforms[i],
    getUniformLocation: (_, name) => ({ name }),
    texStorage2D: (...args) => { gl.bound[unit].size = args.slice(-2); },
    activeTexture: (name) => { unit = name; },
    bindTexture: (_, texture) => { gl.bound[unit] = texture; },
    viewport: (...box) => { gl.view = box; },
    drawArraysInstanced: (...args) => { gl.draws++; gl.count = args.at(-1); },
  };
  gl.TEXTURE0 = 0;
  for (const name of ["uniform1i", "uniform1f", "uniform2f", "uniform4fv"]) {
    gl[name] = (location, ...values) => {
      assert.ok(location, `${name} without a location`); // WebGL would ignore it
      gl.set[location.name] = values.flatMap((value) => value.length ? [...value] : value);
    };
  }
  for (const kind of ["Shader", "Program", "Texture", "Buffer"]) {
    gl[`create${kind}`] = () => { const object = {}; gl.live.add(object); return object; };
    gl[`delete${kind}`] = (object) => { gl.live.delete(object); };
  }
  return new Proxy(gl, { get: (target, name) => target[name] ?? (/^[A-Z]/.test(name) ? name : () => {}) });
}

/// A page whose blobs are `files`. `fetched` returns the names requested since the last call.
function browser(files) {
  const requests = [];
  const gl = fakeGl();
  const canvas = Object.assign(new EventTarget(), { getContext: () => gl });
  const globals = {
    location: { href: `${ORIGIN}/`, origin: ORIGIN },
    fetch: async (url) => {
      const name = url.slice(`blob:${ORIGIN}/`.length);
      requests.push(name);
      if (!(name in files)) throw new TypeError("Failed to fetch");
      return new Response(files[name]);
    },
    createImageBitmap: async (blob) => {
      const view = new DataView(await blob.arrayBuffer());
      return { width: view.getUint32(16), height: view.getUint32(20) };
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  return { canvas, gl, fetched: () => requests.splice(0).sort() };
}

const blobs = (names) => Object.fromEntries(Object.entries(names).map(([key, name]) => [key, `blob:${ORIGIN}/${name}`]));
const MANIFEST = blobs({ vert: "vert", frag: "frag", atlas: "atlas" });
const FILES = { vert: "", frag: SMALL, atlas: png(512, 256) };

test("a stage links while decoding, then discards an unchecked link if the new atlas fails", async () => {
  const { canvas, gl } = browser({ ...FILES, next: SMALL, other: FILES.atlas });
  const renderer = createRenderer(canvas, EXPORTED);
  const decode = globalThis.createImageBitmap, read = gl.getProgramParameter;
  const events = [];
  gl.compileShader = () => events.push("compile");
  gl.linkProgram = () => events.push("link");
  gl.flush = () => events.push("flush");
  gl.getProgramParameter = (program, key) => {
    if (key === gl.LINK_STATUS) events.push("status");
    return read(program, key);
  };
  async function hold(manifest) {
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    globalThis.createImageBitmap = async blob => {
      enter();
      if (!await gate) throw Error("bad atlas");
      return decode(blob);
    };
    const pending = renderer.prepare(manifest);
    await entered;
    await new Promise(setImmediate); // Finish reading both in-memory shader responses.
    return { pending, release };
  }
  try {
    const first = await hold(MANIFEST);
    const before = events.splice(0);
    first.release(true);
    (await first.pending).commit();
    assert.deepEqual(before, ["compile", "compile", "link", "flush"]);
    assert.deepEqual(events.splice(0), ["status"]);
    const active = new Set(gl.live);
    const update = await hold({ ...MANIFEST, ...blobs({ frag: "next", atlas: "other" }) });
    update.release(false);
    await assert.rejects(update.pending, /atlas PNG could not be decoded/);
    assert.deepEqual(events, ["compile", "link", "flush"]);
    assert.deepEqual(gl.live, active);
    renderer.draw(output(SPRITE));
    assert.equal(gl.draws, 1);
  } finally {
    globalThis.createImageBitmap = decode;
    renderer.destroy();
  }
  assert.equal(gl.live.size, 0);
});

for (const reason of ["destroyed", "lost"]) {
  test(`a ${reason} stage stops polling its pending shader`, async () => {
    const { canvas, gl } = browser(FILES);
    gl.getExtension = () => ({ COMPLETION_STATUS_KHR: "completion" });
    const renderer = createRenderer(canvas, EXPORTED);
    let polls = 0, stale = 0;
    gl.getProgramParameter = (_, key) => {
      assert.equal(key, "completion");
      if (++polls > 1) return true;
      if (reason === "destroyed") renderer.destroy();
      else {
        // The driver can restore the context before the next timer fires.
        canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
        gl.live.clear();
        gl.deleteShader = gl.deleteProgram = () => { stale++; };
      }
      return false;
    };
    await assert.rejects(renderer.prepare(MANIFEST), new RegExp(reason));
    assert.equal(polls, 1);
    assert.equal(stale, 0);
    renderer.destroy();
    assert.equal(gl.live.size, 0);
  });
}

test("the sprite-only renderer loads three files, sets two uniforms and draws", async () => {
  const page = browser(FILES);
  const renderer = createRenderer(page.canvas, EXPORTED);
  const revision = await renderer.prepare(MANIFEST);
  assert.equal(revision.dynamicStage, true);
  revision.commit();
  renderer.draw(output(SOLID, SPRITE));
  assert.deepEqual(page.fetched(), ["atlas", "frag", "vert"]);
  const { uAtlas, ...others } = page.gl.set;
  assert.deepEqual(others, { uStage: [960, 540] });
  assert.deepEqual(page.gl.bound[uAtlas[0]].size, [512, 256]);
  assert.deepEqual([page.gl.view, page.gl.count, page.gl.draws], [[0, 0, 1920, 1080], 2, 1]);
  renderer.destroy();
  assert.equal(page.gl.live.size, 0);
});

test("a stable frame reuses the viewport until the buffer, stage or program changes", async () => {
  const page = browser({ ...FILES, next: SMALL });
  const { gl } = page;
  const calls = [];
  gl.viewport = (...bounds) => calls.push(bounds);
  gl.uniform2f = (location, ...size) => calls.push([location.name, ...size]);
  const renderer = createRenderer(page.canvas, EXPORTED);
  (await renderer.prepare(MANIFEST)).commit();
  const frame = output(SPRITE);
  renderer.draw(frame);
  assert.deepEqual(calls.splice(0), [[0, 0, 1920, 1080], ["uStage", 960, 540]]);
  renderer.draw(frame);
  assert.deepEqual(calls, []);
  gl.drawingBufferWidth = 2000;
  renderer.draw(frame);
  assert.deepEqual(calls.splice(0), [[40, 0, 1920, 1080]]);
  frame.set([540, 540], 36);
  renderer.draw(frame);
  assert.deepEqual(calls.splice(0), [[460, 0, 1080, 1080], ["uStage", 540, 540]]);
  (await renderer.prepare({ ...MANIFEST, ...blobs({ frag: "next" }) })).commit();
  renderer.draw(frame);
  assert.deepEqual(calls, [[460, 0, 1080, 1080], ["uStage", 540, 540]]);
  renderer.destroy();
});

test("a Wispwake manifest works too, and its lake and material stay unused", async () => {
  const page = browser(FILES);
  const renderer = createRenderer(page.canvas, EXPORTED);
  await renderer.prepare({ ...MANIFEST, lake: "/missing.png", material: "unused" });
  assert.deepEqual(page.fetched(), ["atlas", "frag", "vert"]);
  renderer.destroy();
});

test("an update reuses unchanged files, and a lost context loads all three again", async () => {
  const page = browser({ ...FILES, next: png(512, 256) });
  const renderer = createRenderer(page.canvas, EXPORTED);
  (await renderer.prepare(MANIFEST)).commit();
  page.fetched();
  const next = { ...MANIFEST, ...blobs({ atlas: "next" }) };
  (await renderer.prepare(next)).commit();
  assert.deepEqual(page.fetched(), ["next"]);
  assert.equal(page.gl.live.size, 5); // packets, two shaders, program, atlas

  page.gl.lost = true;
  page.canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  assert.throws(() => renderer.draw(output(SOLID)), /context is lost/);
  page.gl.lost = false;
  (await renderer.prepare(next)).commit();
  assert.deepEqual(page.fetched(), ["frag", "next", "vert"]);
  renderer.draw(output(SOLID));
  assert.equal(page.gl.draws, 1);
  renderer.destroy();
});

test("the sprite-only renderer names what is missing, extra or the wrong size", async () => {
  const cases = [
    [{ frag: "uniform sampler2D uAtlas;" }, "uniform uStage is missing or unused"],
    [{ frag: "uniform vec2 uStage;" }, "uniform uAtlas is missing or unused"],
    [{ frag: "uniform vec4 uStage; uniform sampler2D uAtlas;" },
      "uniform uStage has the wrong type, expected vec2 uStage, sampler2D uAtlas"],
    ...["sampler2D uLake", "float uTime", "vec4 uMaterial"].map((uniform) => [
      { frag: `${SMALL} uniform ${uniform};` }, `unexpected uniform ${uniform.split(" ")[1]}, the host cannot supply it`]),
    [{ atlas: png(1024, 512) }, "atlas is 1024x512, expected 512x256"],
  ];
  for (const [files, message] of cases) {
    const page = browser({ ...FILES, ...files });
    const renderer = createRenderer(page.canvas, EXPORTED);
    await assert.rejects(renderer.prepare(MANIFEST), { message });
    assert.equal(page.gl.live.size, 1); // only the packet buffer
    renderer.destroy();
  }
  const page = browser(FILES);
  const renderer = createRenderer(page.canvas, EXPORTED);
  for (const name of ["vert", "frag", "atlas"]) {
    await assert.rejects(renderer.prepare({ ...MANIFEST, [name]: undefined }), { message: `manifest has no ${name} URL` });
    await assert.rejects(renderer.prepare({ ...MANIFEST, [name]: `/art/${name}` }), { message: `${name} must be a same-origin blob URL` });
  }
  assert.deepEqual(page.fetched(), []);
  renderer.destroy();
});

test("the full renderer keeps its lake, material, clock and large atlas", async () => {
  const files = { vert: "", frag: LARGE, lake: png(16, 16), atlas: png(1024, 512) };
  const manifest = { ...MANIFEST, ...blobs({ lake: "lake" }), material: [1, 2, 3, 4] };
  const page = browser(files);
  const renderer = createRenderer(page.canvas, { installed: true });
  (await renderer.prepare(manifest)).commit();
  renderer.draw(output(SOLID));
  assert.deepEqual(page.fetched(), ["atlas", "frag", "lake", "vert"]);
  const { uLake, uAtlas, ...others } = page.gl.set;
  assert.deepEqual(others, { uMaterial: [1, 2, 3, 4], uTime: [1] });
  assert.deepEqual([page.gl.bound[uLake[0]].size, page.gl.bound[uAtlas[0]].size], [[16, 16], [1024, 512]]);
  await assert.rejects(renderer.prepare(MANIFEST), { message: "manifest has no lake URL" });
  await assert.rejects(renderer.prepare({ ...manifest, material: undefined }), { message: "material must be four finite numbers" });
  renderer.destroy();

  const small = browser({ ...files, atlas: png(512, 256) });
  await assert.rejects(createRenderer(small.canvas, { installed: true }).prepare(manifest), { message: "atlas is 512x256, expected 1024x512" });
});

test("a larger atlas loads up to 2048 pixels, and only where it is asked for", async () => {
  const manifest = { ...MANIFEST, ...blobs({ lake: "lake" }), material: [1, 2, 3, 4] };
  const load = async (options, width, height) => {
    const page = browser({ vert: "", frag: LARGE, lake: png(16, 16), atlas: png(width, height) });
    const renderer = createRenderer(page.canvas, { installed: true, ...options });
    try {
      (await renderer.prepare(manifest)).commit();
      renderer.draw(output(SOLID));
      return page.gl.bound[page.gl.set.uAtlas[0]].size;
    } finally {
      renderer.destroy();
    }
  };
  const large = { largeAtlas: true };
  for (const size of [[1024, 512], [2048, 1024], [2048, 2048]]) assert.deepEqual(await load(large, ...size), size);
  for (const size of [[512, 256], [1024, 256], [2049, 2048], [2048, 4096]]) {
    await assert.rejects(load(large, ...size), { message: `atlas is ${size.join("x")}, expected 1024x512` });
  }
  await assert.rejects(load({}, 2048, 2048), { message: "atlas is 2048x2048, expected 1024x512" });
});
