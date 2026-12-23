// Checks the web game loader against small hand-assembled modules.
// Usage: node --test tests/preview-module.mjs
// Set REND_GAME_WASM=<path> to also check a compiled game.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  INPUT_WORDS, MAX_MODULE_BYTES, OUTPUT_WORDS, checkOutput, checkRender, createGame, frameHash, loadGame,
} from "../platform/web/game.mjs";

const UNRESTRICTED = 0xffffffff;
const RECT = [0, 4096, 4096, 960, 540, 0, 0, 0, 0, 0x102030ff, 0, 0];
const SPRITE = [1, 0, 8191, 1, 4096, 1000, 500, 24, 12, 0xffffffff, 1000, 1000];
const RING = [4, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xffffffff, 1000, 0];

// A few opcodes, enough to write `rend_frame` bodies. Locals 0 to 3 are its parameters.
const leb = (value) => {
  const bytes = [];
  for (let rest = value >>> 0; ; rest >>>= 7) {
    if (rest < 128) return [...bytes, rest];
    bytes.push((rest & 127) | 128);
  }
};
const signed = (value) => {
  const bytes = [];
  for (let rest = value | 0; ; rest >>= 7) {
    const done = (rest >> 6) === 0 || (rest >> 6) === -1;
    bytes.push((rest & 127) | (done ? 0 : 128));
    if (done) return bytes;
  }
};
const num = (value) => [0x41, ...signed(value)];
const store = (word, value) => [0x20, 2, ...num(value), 0x36, 2, ...leb(word * 4)];
const COPY_STATE = [0x20, 2, 0x20, 0, ...num(32), 0x6a, ...num(128), 0xfc, 10, 0, 0];
const GROW = [...num(1), 0x40, 0, 0x1a];
const whenTicks = (ticks, body) => [0x20, 0, 0x28, 2, 4, ...num(ticks), 0x46, 0x04, 0x40, ...body, 0x0b];
const status = (code) => num(code);
const draw = (packet, index = 0) => packet.flatMap((value, i) => store(40 + index * 12 + i, value));
const FRAME = [...COPY_STATE, ...store(0, 1), ...store(32, 1), ...draw(RECT)];
const GOOD = [...FRAME, ...status(1)];

// A step returns status 2 unless both lengths are 40.
const unlessForty = (local) => [0x20, local, ...num(40), 0x47, 0x04, 0x40, ...status(2), 0x0f, 0x0b];
const RESULTS = [0, 2, 2, 1, 0, 0, 0, 0]; // words 32 to 39
const STEP_STATE = [...unlessForty(1), ...unlessForty(3), ...COPY_STATE, ...store(0, 1)];
const STEP = [...STEP_STATE, ...RESULTS.flatMap((value, i) => store(32 + i, value))];
const GOOD_STEP = [...STEP, ...status(1)];

const BUMP = [0x23, 0, 0x23, 0, 0x20, 0, 0x6a, 0x24, 0]; // returns the global, then adds the size to it
const text = (value) => [value.length, ...Buffer.from(value)];
const section = (id, items) => {
  const body = [...leb(items.length), ...items.flat()];
  return [id, ...leb(body.length), ...body];
};
const func = (body) => {
  const code = [0, ...body, 0x0b];
  return [...leb(code.length), ...code];
};
const HEADER = [0, 97, 115, 109, 1, 0, 0, 0];

function assemble({
  frame = GOOD, step, stepTarget = step && [0, 2], alloc = BUMP, heap = 1024, params = 4,
  exports = ["memory", "rend_frame", "blood_alloc", ...(stepTarget ? ["rend_step"] : [])],
} = {}) {
  const targets = { memory: [2, 0], rend_frame: [0, 0], blood_alloc: [0, 1], rend_step: stepTarget };
  return Uint8Array.from([
    ...HEADER,
    ...section(1, [[0x60, params, ...Array(params).fill(0x7f), 1, 0x7f], [0x60, 2, 0x7f, 0x7f, 1, 0x7f]]),
    ...section(3, step ? [[0], [1], [0]] : [[0], [1]]),
    ...section(5, [[0, 1]]),
    ...section(6, [[0x7f, 1, ...num(heap), 0x0b]]),
    ...section(7, exports.map((name) => [...text(name), ...(targets[name] ?? targets.rend_frame)])),
    ...section(10, [func(frame), func(alloc), ...(step ? [func(step)] : [])]),
  ]);
}

function request({ abi = 2, ticks = 0, op = 0, expected = UNRESTRICTED, state = [] } = {}) {
  const input = new Uint32Array(INPUT_WORDS);
  input.set([abi, ticks, op, 0, 0, 0, expected, 0]);
  input.set(state, 8);
  return input;
}

function output(...packets) {
  const words = new Uint32Array(OUTPUT_WORDS);
  words[0] = 1;
  words[32] = packets.length;
  packets.forEach((packet, i) => words.set(packet, 40 + i * 12));
  return words;
}

const played = Array.from({ length: 32 }, (_, i) => (i === 0 ? 1 : i === 6 || i === 10 ? 0 : 0xfffffff0 + (i % 16)));

test("hash covers exactly the words in use", () => {
  const frame = output(RECT, SPRITE);
  let expected = 2166136261n;
  for (const word of frame.subarray(0, 64)) expected = ((expected ^ BigInt(word)) * 16777619n) & 0xffffffffn;
  assert.equal(frameHash(frame), Number(expected));
  frame[64] = 7;
  assert.equal(frameHash(frame), Number(expected));
  frame[63] ^= 1;
  assert.notEqual(frameHash(frame), Number(expected));
  frame[32] = 1025;
  assert.throws(() => frameHash(frame), RangeError);
  assert.throws(() => frameHash(new Uint32Array(8)), RangeError);
});

test("valid frames pass, including every limit", () => {
  checkOutput(output(RECT, SPRITE, RING));
  checkOutput(output([2, ...RECT.slice(1)], [3, ...RECT.slice(1)], [5, ...RECT.slice(1)]));
  checkOutput(output(...Array(1024).fill(SPRITE)));
  const unused = output(RECT);
  unused.fill(UNRESTRICTED, 52);
  checkOutput(unused);
});

test("bad header words are rejected", () => {
  const cases = [
    [0, 0, /without a checkpoint/], [0, 2, /restart required/], [6, 2, /help/], [10, 2, /suspended/],
    [32, 0, /draw count/], [32, 1025, /draw count/], [32, UNRESTRICTED, /draw count/],
    [34, 3, /command/], [35, 2, /pause/], [36, 1, /reserved/], [39, 1, /reserved/],
  ];
  for (const [word, value, message] of cases) {
    const frame = output(RECT);
    frame[word] = value;
    assert.throws(() => checkOutput(frame), message, `word ${word} = ${value}`);
  }
  assert.throws(() => checkOutput(new Uint32Array(OUTPUT_WORDS - 1)), /12327 words/);
});

test("bad draw packets are rejected by index", () => {
  const cases = [
    [RECT, 0, 6, /unknown kind 6/], [RECT, 1, 8192, /position/], [RECT, 2, UNRESTRICTED, /position/],
    [RECT, 3, 0, /size/], [RECT, 3, 4097, /size/], [RECT, 4, 0, /size/], [RECT, 4, 4097, /size/],
    [RECT, 5, 1, /source/], [RECT, 8, 0x80000000, /source/], [RECT, 10, 1, /effect/], [RECT, 11, 1, /effect/],
    [SPRITE, 5, 1001, /atlas/], [SPRITE, 6, 501, /atlas/], [SPRITE, 7, 0, /atlas/], [SPRITE, 8, 0, /atlas/],
    [SPRITE, 5, UNRESTRICTED, /atlas/], [SPRITE, 8, UNRESTRICTED, /atlas/],
    [SPRITE, 10, 1001, /effect/], [SPRITE, 11, 1001, /effect/], [RING, 10, 1001, /effect/], [RING, 11, 1, /effect/],
  ];
  for (const [packet, field, value, message] of cases) {
    const frame = output(RECT, packet.with(field, value));
    assert.throws(() => checkOutput(frame), (error) => {
      assert.match(error.message, message);
      assert.match(error.message, /^draw 1:/);
      return true;
    }, `kind ${packet[0]} word ${field} = ${value}`);
  }
});

test("only an idle render must preserve state", () => {
  const frame = output(RECT);
  frame.set(played);
  checkRender(request({ state: played }), frame);
  frame[31] ^= 1;
  assert.throws(() => checkRender(request({ state: played }), frame), /state word 31/);
  checkRender(request({ state: played, ticks: 1 }), frame);
  checkRender(request({ state: played, op: 1 }), frame);
  checkRender(request(), frame);
});

test("a game keeps its state and reuses one view", async () => {
  const game = await createGame(assemble());
  const first = game.frame(request({ state: played }));
  assert.equal(first.length, OUTPUT_WORDS);
  assert.deepEqual([...first.subarray(0, 32)], played);
  assert.deepEqual([...first.subarray(40, 52)], RECT);
  assert.equal(game.frame(request({ state: played })), first);
  for (const bad of [new Uint32Array(39), new Uint32Array(41), Array(40).fill(0), undefined]) {
    assert.throws(() => game.frame(bad), TypeError);
  }
  game.destroy();
  game.destroy();
  assert.throws(() => game.frame(request()), /destroyed/);
});

test("memory growth during a frame does not leave stale views", async () => {
  const game = await createGame(assemble({ frame: [...GROW, ...GOOD] }));
  const first = game.frame(request({ state: played }));
  assert.deepEqual([...first.subarray(0, 32)], played);
  const second = game.frame(request({ state: played.with(1, 9) }));
  assert.equal(first.length, 0);
  assert.equal(second[1], 9);
  assert.equal(second.length, OUTPUT_WORDS);
});

test("each refusal has its own error and the next frame still works", async () => {
  const messages = [
    /trapped/, null, /bad buffer or ABI/, /restart required/, /invalid checkpoint/, /stale input/, /invalid request/,
    /unknown status 7/,
  ];
  for (const [code, message] of messages.entries()) {
    if (message === null) continue;
    const refuse = whenTicks(8, [...status(code), 0x0f]);
    const game = await createGame(assemble({ frame: [...refuse, ...GOOD] }));
    assert.throws(() => game.frame(request({ ticks: 8 })), (error) => {
      assert.match(error.message, message);
      assert.equal(error.status, code);
      return true;
    });
    assert.equal(game.frame(request())[32], 1);
  }
});

test("a trap is reported and the next frame gets a clean instance", async () => {
  // Growing first proves that the old, larger memory is gone afterwards.
  const game = await createGame(assemble({ frame: [...whenTicks(8, [...GROW, 0x00]), ...GOOD] }));
  const size = game.frame(request()).buffer.byteLength;
  assert.throws(() => game.frame(request({ ticks: 8 })), (error) => {
    assert.match(error.message, /game trapped: unreachable/);
    assert.ok(error.cause instanceof WebAssembly.RuntimeError);
    return error.status === 0;
  });
  const next = game.frame(request({ state: played }));
  assert.equal(next.buffer.byteLength, size);
  assert.deepEqual([...next.subarray(0, 32)], played);
});

test("a game that reports success must write a valid frame", async () => {
  const silent = await createGame(assemble({ frame: [...whenTicks(8, [...status(1), 0x0f]), ...GOOD] }));
  silent.frame(request());
  assert.throws(() => silent.frame(request({ ticks: 8 })), /without a checkpoint/);

  const drifting = await createGame(assemble({ frame: [...FRAME, ...store(1, 5), ...status(1)] }));
  assert.throws(() => drifting.frame(request({ state: played })), /render changed state word 1 /);
  assert.equal(drifting.frame(request({ state: played, ticks: 1 }))[1], 5);

  const unknown = await createGame(assemble({ frame: [...FRAME, ...store(40, 9), ...status(1)] }));
  assert.throws(() => unknown.frame(request()), /draw 0: unknown kind 9/);
});

test("a step returns the checkpoint and results without draws", async () => {
  const game = await createGame(assemble({ step: GOOD_STEP }));
  assert.equal(game.canStep, true);
  const frame = game.frame(request({ state: played }));
  const first = game.step(request({ state: played }));
  assert.deepEqual([...first], [...played, ...RESULTS]);
  assert.equal(game.step(request({ state: played.with(1, 9), ticks: 1 })), first);
  assert.equal(first[1], 9);
  assert.equal(game.frame(request({ state: played })), frame);
  assert.deepEqual([...frame.subarray(40, 52)], RECT);
  for (const bad of [new Uint32Array(39), new Uint32Array(41), Array(40).fill(0), undefined]) {
    assert.throws(() => game.step(bad), TypeError);
  }
  game.destroy();
  assert.equal(game.canStep, false);
  assert.throws(() => game.step(request()), /destroyed/);
});

test("a game without rend_step refuses to step and keeps its last frame", async () => {
  const game = await createGame(assemble());
  assert.equal(game.canStep, false);
  const frame = game.frame(request({ state: played }));
  assert.throws(() => game.step(request()), /does not export rend_step/);
  assert.deepEqual([...frame.subarray(0, 33)], [...played, 1]);
  game.destroy();
  assert.throws(() => game.step(request()), /destroyed/);
});

test("memory growth during a step refreshes the views of both calls", async () => {
  const game = await createGame(assemble({ step: [...GROW, ...GOOD_STEP] }));
  const frame = game.frame(request());
  const first = game.step(request({ state: played }));
  assert.deepEqual([...first], [...played, ...RESULTS]);
  assert.equal(frame.length, 0);
  assert.equal(game.step(request({ state: played.with(1, 9) }))[1], 9);
  assert.equal(first.length, 0);
  assert.equal(game.frame(request({ state: played })).length, OUTPUT_WORDS);
});

test("a step that traps or is refused leaves both calls working", async () => {
  const failures = [2, 3, 4, 5, 6, 7].map((code) => [code, [...status(code), 0x0f]]);
  for (const [code, body] of [[0, [...GROW, 0x00]], ...failures]) {
    const game = await createGame(assemble({ step: [...whenTicks(8, body), ...GOOD_STEP] }));
    const size = game.step(request()).buffer.byteLength;
    assert.throws(() => game.step(request({ ticks: 8 })), (error) => error.status === code, `status ${code}`);
    assert.equal(game.canStep, true);
    const next = game.step(request({ state: played }));
    assert.deepEqual([...next], [...played, ...RESULTS]);
    assert.equal(next.buffer.byteLength, size);
    assert.equal(game.frame(request())[32], 1);
  }
});

test("a step that reports success must write a valid result", async () => {
  const words = [
    [0, 2, /restart required/], [1, 5, /render changed state word 1 /], [6, 2, /help/], [10, 2, /suspended/],
    [32, 1, /draw count 1, expected 0/], [34, 3, /command/], [35, 2, /pause/], [36, 1, /reserved/], [39, 1, /reserved/],
    [40, 2, /past its 40-word output/],
  ];
  const cases = [
    [[], /without a checkpoint/],
    [STEP_STATE, /draw count 4294967295, expected 0/], // never written
    ...words.map(([word, value, message]) => [[...STEP, ...store(word, value)], message]),
  ];
  for (const [body, message] of cases) {
    const game = await createGame(assemble({ step: [...body, ...status(1)] }));
    game.frame(request({ state: played }));
    assert.throws(() => game.step(request({ state: played })), message);
  }
});

test("malformed modules are rejected before play", async () => {
  const clock = [1, 4, 1, 96, 0, 0, 2, 12, 1, 4, 104, 111, 115, 116, 3, 110, 111, 119, 0, 0];
  const cases = [
    [new Uint8Array(1), WebAssembly.CompileError],
    [assemble().slice(0, -3), WebAssembly.CompileError],
    [new Uint8Array(MAX_MODULE_BYTES + 1), /the limit is 8388608/],
    [Uint8Array.from([...HEADER, ...clock]), /import nothing, found host\.now/],
    [Uint8Array.from(HEADER), /does not export memory memory/],
    [assemble({ exports: ["memory", "blood_alloc"] }), /does not export function rend_frame/],
    [assemble({ exports: ["memory", "rend_frame"] }), /does not export function blood_alloc/],
    [assemble({ params: 3, frame: status(1) }), /rend_frame takes 3 parameters, expected 4/],
    [assemble({ stepTarget: [3, 0] }), /rend_step, but not as a function/],
    [assemble({ stepTarget: [0, 1] }), /rend_step takes 2 parameters, expected 4/],
    [assemble({ alloc: num(0) }), /could not allocate its input/],
    [assemble({ alloc: num(1026) }), /unaligned or outside/],
    [assemble({ heap: 65536 - 160 }), /output buffer at 65536, unaligned or outside/],
    [assemble({ alloc: num(-16) }), /at 4294967280, unaligned or outside/],
    [assemble({ alloc: num(1024) }), /overlap/],
    [assemble({ alloc: [0x00] }), WebAssembly.RuntimeError],
  ];
  for (const [bytes, error] of cases) await assert.rejects(createGame(bytes), error);
});

test("loading asks for a same-origin file and checks the response", async (t) => {
  const answers = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.deepEqual([url, options.mode, options.redirect], ["/art/game.wasm", "same-origin", "error"]);
    return answers.shift();
  });
  answers.push(new Response(assemble()));
  assert.equal((await loadGame("/art/game.wasm")).frame(request())[32], 1);
  answers.push(new Response("", { status: 404 }));
  await assert.rejects(loadGame("/art/game.wasm"), /HTTP 404/);
  answers.push(new Response("", { headers: { "content-length": String(MAX_MODULE_BYTES + 1) } }));
  await assert.rejects(loadGame("/art/game.wasm"), /the limit is/);
});

const compiled = process.env.REND_GAME_WASM;
test("a compiled game follows the contract", { skip: compiled ? false : "set REND_GAME_WASM" }, async () => {
  const game = await createGame(readFileSync(compiled));
  if (process.env.REND_REAL_BUILD) assert.equal(game.canStep, true, "Wispwake must export rend_step");
  let frame = game.frame(request());
  let state = frame.slice(0, 32);
  const hash = frameHash(frame);
  assert.equal(frameHash(game.frame(request({ state }))), hash);
  for (let i = 0; i < 600; i += 1) {
    const stepped = game.canStep && game.step(request({ state, ticks: 1 })).slice();
    frame = game.frame(request({ state, ticks: 1 }));
    if (stepped) assert.deepEqual(stepped, frame.slice(0, 40).fill(0, 32, 33));
    assert.equal(frame[1], state[1] + 1);
    state = frame.slice(0, 32);
  }
  const rejected = [
    [{ abi: 1, state }, 2], [{ state: state.with(0, 2) }, 3], [{ expected: state[1] + 1, state }, 5],
    [{ ticks: 9, state }, 6], [{ op: 8, state }, 6],
  ];
  for (const [fields, code] of rejected) {
    assert.throws(() => game.frame(request(fields)), (error) => error.status === code, `status ${code}`);
    if (game.canStep) assert.throws(() => game.step(request(fields)), (error) => error.status === code, `step ${code}`);
  }
  assert.deepEqual(game.frame(request({ state })).slice(0, 32), state);
  game.destroy();
});
