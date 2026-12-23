// Tests the verifier on schema 3 against a small model of the Fractara contract with deliberate faults.
// Set REND_FRACTARA_WASM to a fractara module to run the real preflight and receipt checks too.
// Usage: [REND_FRACTARA_WASM=<fractara.wasm>] node --test tests/preview-encounter-verify.mjs
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import * as real from "../platform/web/game.mjs";
import { replayEvidence, saveEvidence } from "../tools/preview/evidence.mjs";
import { replay } from "../tools/preview/replay.mjs";

const REVISION = "0123456789abcdef";
const ANY = 0xffffffff;
const IDLE = { ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2 };
const STEP = { ...IDLE, ticks: 1, paused: 1 };
const TALL = { ...IDLE, op: 9, x: 390, y: 844 };
const key = (name) => ({ ...IDLE, op: 10, x: name.charCodeAt(0) });
const fact = (serial, tag, y = 0, pointer = 0) => ({ ...IDLE, op: 8, x: serial * 256 + tag, y, pointer });
const ONLINE = [fact(1, 2, 11, 5), fact(2, 5, 12, 4), fact(3, 6, 60, 60), fact(4, 7, 6)];

const [TICK, BAG, GROUND, HELD, POINTER, PANEL, SELECTED, PENDING, TARGET, SUSPENDED, STATUS, MOB, LOOT] =
  Array.from({ length: 13 }, (_, i) => i + 1);
const [HP, STUN, SERIAL, RECEIPT, FEEDBACK, PHASE, ERROR, TALL_FLAG] = [14, 16, 21, 22, 26, 28, 29, 31];
const RECT = [0, 4096, 4096, 960, 540, 0, 0, 0, 0, 0x102030ff, 0, 0];

const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
const module = (fault = "") => ({ fault, created: 0, live: 0 });

// verify.mjs?mock below gets this function instead of the Wasm loader. `bytes` is a `module()`.
export function createGameSync(bytes) {
  const { fault } = bytes;
  let calls = 0;
  bytes.created += 1;
  bytes.live += 1;

  function play(input) {
    if (input.length !== 40) refuse(2, "bad buffer or ABI");
    const [abi, ticks, op, x, y, pointer, expected, paused] = input;
    const s = input.slice(8);
    if (abi !== 2) refuse(2, "bad buffer or ABI");
    if (ticks > 8 || paused > 1 || (op > 10 && fault !== "any operation")) refuse(6, "invalid request");
    if (s.every((word) => word === 0)) s[0] = fault === "old schema" ? 1 : 3;
    else if (s[0] !== 3 && !(fault === "accepts schema 2" && s[0] === 2)) refuse(3, "restart required");
    if (s[SUSPENDED] > 1 || s[TALL_FLAG] > 1) refuse(fault === "trap" ? 0 : 4, "invalid checkpoint");
    const checked = !(fault === "stale fact" && op === 8) && !(fault === "stale key" && op === 10);
    if (checked && expected !== ANY && expected !== s[TICK]) refuse(5, "stale input");

    const release = () => s.fill(0, HELD, POINTER + 1);
    const show = (panel, selected = 0) => s.set([panel, selected], PANEL);
    const settle = () => s.fill(0, PENDING, TARGET + 1);
    const ask = (pending, target) => {
      if (s[PENDING] && pending < 4 && fault !== "second request") return;
      s.set([pending, target], PENDING);
      s[SERIAL] += 1;
    };
    const other = () => s[LOOT] || s[MOB];
    const spots = () => {
      const [width, height, foe, foeY, overlap] = s[TALL_FLAG] ? [390, 844, 247, 355, 188] : [960, 540, 545, 260, 474];
      return [[width - 66, height - 42, 5], [overlap, foeY, 3], [foe, foeY, s[LOOT] ? 4 : 2]];
    };
    const hit = () => spots().find(([sx, sy]) => Math.abs(x - sx) < 20 && Math.abs(y - sy) < 20)?.[2] ?? 0;

    if (!s[SUSPENDED] || fault === "suspended clock") {
      s[TICK] += ticks;
      s[STUN] -= Math.min(ticks, s[STUN]);
    }
    let activated = 0;
    if (op === 1 && !s[SUSPENDED]) {
      s[HELD] = hit();
      s[POINTER] = s[HELD] ? pointer : 0;
    }
    if (op === 2 && s[HELD] && s[POINTER] === pointer) {
      if (hit() === s[HELD]) activated = s[HELD];
      release();
    }
    if (op === 3 || op === 6) release();
    if (op === 4) ask(5, 0);
    if (op === 6) s[SUSPENDED] = 1;
    if (op === 7) s[SUSPENDED] = 0;
    if (op === 9) {
      s[TALL_FLAG] = Number(x < y);
      if (fault !== "held resize") release();
    }
    if (activated === 5) show(4);
    if (activated === 3) show(1);
    if (activated === 2 || activated === 4) show(activated === 2 ? 2 : 3, other());

    const live = s[STATUS] === 1 && s[SELECTED] !== 0;
    if (op === 10 && !s[SUSPENDED]) ({
      [27]: () => show(0),
      50: () => show(s[LOOT] ? 3 : 2, other()),
      65: () => { if (live && s[STUN]) ask(2, s[SELECTED]); },
      66: () => { if (live && !s[STUN]) ask(1, s[SELECTED]); },
      67: () => ask(4, 0),
      73: () => show(s[PANEL] === 4 ? 0 : 4),
      80: () => { if (live && s[LOOT]) ask(3, s[LOOT]); },
      84: () => show(2, s[MOB]),
    })[x]?.();

    if (op === 8 && ((x >>> 8) > s[RECEIPT] || fault === "repeated fact")) {
      s[RECEIPT] = x >>> 8;
      const facts = {
        1: () => { s.fill(0, BAG, SUSPENDED); s.fill(0, STATUS, SERIAL); s[PHASE] = 0; },
        2: () => { s[23] = y; s[24] = pointer; },
        3: () => s.set([y, pointer], 17),
        4: () => s.set([y, pointer], 19),
        5: () => { s[MOB] = y; s[25] = pointer; },
        6: () => s.set([y, pointer], HP),
        7: () => { s[STATUS] = 1; s[30] = y; settle(); },
        8: () => { s[STUN] = pointer; s[PHASE] = 1; s[FEEDBACK] = 1; settle(); },
        9: () => { s[LOOT] = y; s[GROUND] = pointer; s[PHASE] = 2; s[HP] = s[STUN] = 0; settle(); show(0); },
        10: () => {
          if (s[PENDING] === 3) { show(4); s[FEEDBACK] = 3; settle(); }
          s[BAG] = fault === "adds bag" ? s[BAG] + y : y;
          s[GROUND] = s[STUN] = s[HP] = 0;
          s[PHASE] = 3;
        },
        11: () => { s[STATUS] = 2; s[ERROR] = y; settle(); },
        12: () => { s[ERROR] = y; settle(); },
        13: () => { s[STATUS] = 0; show(0); },
      };
      facts[x & 255]?.();
    }

    calls += 1;
    const header = new Uint32Array(40);
    header.set(s);
    header[33] = activated;
    // `s[PENDING]` stays up in every frame until the server answers.
    header[34] = fault === "one-shot command" && op === 0 ? 0 : s[PENDING];
    header.set(s[TALL_FLAG] ? [390, 844] : [960, 540], 36);
    if (fault === "fixed stage") header.set([960, 540], 36);
    if (fault === "no stage") header.fill(0, 36, 38);
    if (fault === "hidden stage" && ticks) header[37] += 1;
    return { header, paused };
  }

  return {
    canStep: fault !== "no step",
    frame(input) {
      const { header, paused } = play(input);
      const output = new Uint32Array(12328);
      output.set(header);
      const rect = RECT.with(9, header[TICK] * 256 + paused).with(10, 0);
      const bad = fault === "bad draw" && header[TALL_FLAG] && header[PANEL] === 3;
      const draws = [rect, [1, 4096, 4096, 112, 112, bad ? 1000 : 320, 0, 112, 112, ANY, 0, fault === "hidden count" ? calls % 1000 : 0]];
      output.set(draws.flat(), 40);
      output[32] = draws.length;
      checkDraws(output);
      return output;
    },
    step(input) {
      const { header } = play(input);
      if (fault === "different step" && header[PENDING]) header[SERIAL] += 1;
      return header;
    },
    destroy() { bytes.live -= 1; },
  };
}

// The loader's own packet checks, under a plain schema 1 header.
function checkDraws(output) {
  const packets = output.slice();
  packets.fill(0, 0, 40);
  packets[0] = 1;
  packets[32] = output[32];
  real.checkOutput(packets);
}

export const { frameHash } = real;

registerHooks({
  resolve(specifier, context, next) {
    const mocked = specifier.endsWith("/platform/web/game.mjs") && context.parentURL?.endsWith("?mock");
    return mocked ? { url: import.meta.url, shortCircuit: true } : next(specifier, context);
  },
});

let mock;
before(async () => { mock = await import("../tools/preview/verify.mjs?mock"); });

// Acts as a host that starts paused. Returns the receipt of the last call.
function host(createGame, bytes) {
  const game = createGame(bytes);
  let state = Array(32).fill(0);
  let paused = true;
  return {
    destroy: () => game.destroy(),
    call(...calls) {
      let output;
      for (const { ticks, op, x, y, pointer, expected, paused: mode } of calls) {
        if (mode !== 2) paused = mode === 1;
        output = game.frame(Uint32Array.of(2, ticks, op, x, y, pointer, expected, Number(paused), ...state));
        state = Array.from(output.subarray(0, 32));
      }
      return {
        type: "frame", id: 1, name: "web", revision: REVISION, paused, state,
        hash: frameHash(output), draws: output[32], activated: output[33], command: output[34],
      };
    },
  };
}

// Records one call the way `live verify` does: a redraw, then the call.
function record(createGame, bytes, setup, call = STEP) {
  const live = host(createGame, bytes);
  try {
    if (setup.length > 0) live.call(...setup);
    const start = live.call(IDLE);
    return [start, call, live.call(call)];
  } finally {
    live.destroy();
  }
}

const SITUATIONS = [
  ["the first connecting frame", [], STEP, 960, 540],
  ["a connecting frame on a tall stage", [TALL], STEP, 390, 844],
  ["a step while a request is pending", [...ONLINE, key("T"), key("B")], STEP, 960, 540],
  ["a step while reconnecting", [TALL, ...ONLINE, key("C"), fact(5, 13)], STEP, 390, 844],
  ["a suspended step", [{ ...IDLE, op: 6 }], STEP, 960, 540],
  ["a server fact", ONLINE.slice(0, 3), ONLINE[3], 960, 540],
  ["a resize", ONLINE, TALL, 390, 844],
  ["a key", [...ONLINE, key("T")], key("B"), 960, 540],
];

function checkSituations(verify, createGame, load) {
  for (const [what, setup, call, width, height] of SITUATIONS) {
    const bytes = load();
    const [start, , end] = record(createGame, bytes, setup, call);
    assert.deepEqual(verify(bytes, start, call, end), {
      ok: true, revision: REVISION, tick: end.state[TICK], hash: end.hash, draws: end.draws, width, height,
    }, what);
  }
}

test("a sound encounter is admitted on both stages", () => {
  const bytes = module();
  const { ok, frames, taps } = mock.checkModule(bytes, "fractara");
  assert.deepEqual([ok, taps], [true, 8]);
  assert.ok(frames > 0);
  assert.deepEqual([bytes.created, bytes.live], [2, 0]);
});

const FAULTS = [
  ["old schema", /^restart required: the module uses state schema 1, expected 3$/],
  ["no step", /must export rend_step/],
  ["no stage", /stage is 0 x 0, expected 1 to 4096/],
  ["fixed stage", /resizing stage is 960 x 540, expected 390 x 844/],
  ["different step", /rend_step word 21 is 2, but rend_frame returned 1/],
  ["bad draw", /draw 1: source 1000, 0, 112 x 112 is outside the atlas/],
  ["hidden count", /fresh instance drew the same input differently/],
  ["one-shot command", /did not report its pending request/],
  ["second request", /throwing twice: serial is 2, expected 1/],
  ["repeated fact", /repeated drop fact/],
  ["adds bag", /reopening items: bag is 48, expected 24/],
  ["held resize", /resized state\[4\] held/],
  ["suspended clock", /time while suspended: tick/],
  ["stale fact", /stale fact was not refused by rend_frame/],
  ["stale key", /stale key was not refused by rend_frame/],
  ["any operation", /unknown operation was not refused/],
  ["trap", /bad suspended flag was not refused/],
  ["accepts schema 2", /state schema 2 must say restart required/],
];
for (const [fault, message] of FAULTS) {
  test(`an encounter with a "${fault}" fault is refused`, () => {
    const bytes = module(fault);
    assert.throws(() => mock.checkModule(bytes, "fractara"), { message });
    assert.ok(bytes.created > 0);
    assert.equal(bytes.live, 0);
  });
}

test("recorded frames verify without naming the game", () => checkSituations(mock.verifyFrame, createGameSync, module));

test("a changed receipt or an incompatible module is named", () => {
  const [start, call, end] = record(createGameSync, module(), [...ONLINE, key("T"), key("B")]);
  assert.equal(start.command, 1);
  const state = (receipt, i, value) => ({ ...receipt, state: receipt.state.with(i, value) });
  const wrong = [
    [{ ...start, command: 0 }, call, end, /^before command/],
    [{ ...start, activated: 1 }, call, end, /^before contains an activation/],
    [state({ ...start, command: 0 }, 0, 2), call, end, /^before replay was refused: restart required/],
    [state(start, TALL_FLAG, 1), call, end, /^before hash/],
    [start, call, state(end, HELD, 2), /^after state\[4\] held/],
    [start, call, state(end, BAG, 1), /^after state\[2\] game data/],
    [start, call, { ...end, hash: end.hash ^ 1 }, /^after hash/],
    [start, { ...call, expected: start.state[TICK] + 1 }, end, /^after replay was refused: stale input/],
    [start, { ...call, op: 11 }, end, /^after replay was refused: invalid request/],
  ];
  for (const [a, b, c, message] of wrong) assert.throws(() => mock.verifyFrame(module(), a, b, c), { message });

  // These modules drew the recorded frames themselves, so only the rule can fail.
  const setup = [TALL, ...ONLINE, key("T"), key("B")];
  for (const [fault, message] of [
    ["different step", /^headless replay was refused: rend_step word 21/],
    ["hidden stage", /^after stage is 390 x 845, expected 390 x 844/],
    ["no stage", /^before replay was refused: stage is 0 x 0/],
  ]) {
    const receipts = record(createGameSync, module(fault), setup);
    assert.throws(() => mock.verifyFrame(module(fault), ...receipts), { message });
  }

  const loot = [TALL, ...ONLINE, fact(5, 9, 13, 24)];
  const tap = { ...IDLE, op: 2, x: 247, y: 355, pointer: 3 };
  const drop = record(createGameSync, module(), [...loot, { ...tap, op: 1 }], tap);
  assert.throws(() => mock.verifyFrame(module("bad draw"), ...drop), { message: /^after replay was refused: draw 1: source/ });
});

test("a saved frame proves its stage offline", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rend-encounter-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const image = join(dir, "frame.png");
  const wasm = join(dir, "game.wasm");
  writeFileSync(image, "pixels");
  writeFileSync(wasm, "module");
  const [start, call, end] = record(createGameSync, module(), [TALL]);
  const verify = (_, frame) => mock.verifyFrame(module(), frame.before, frame.call, frame.after);
  const proof = verify(null, { before: start, call, after: end });
  await saveEvidence(image, wasm, { before: start, call, after: end, manifest: { revision: REVISION }, proof });
  assert.deepEqual((await replayEvidence(image, verify)).proof, proof);

  const recording = JSON.parse(readFileSync(image + ".json", "utf8"));
  recording.proof.width = 960;
  writeFileSync(image + ".json", JSON.stringify(recording));
  await assert.rejects(replayEvidence(image, verify), /stored proof has a different width, replay 390/);
});

// Keeps the given state and draws one rectangle, always as schema 1.
function schemaOneModule() {
  const section = (id, ...items) => [id, items.flat().length + 1, items.length, ...items.flat()];
  const exported = (name, kind, index) => [name.length, ...Buffer.from(name), kind, index];
  const code = (hex) => {
    const body = [0, ...Buffer.from(hex.replace(/\s/g, ""), "hex"), 0x0b];
    return [body.length, ...body];
  };
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [0x60, 2, 0x7f, 0x7f, 1, 0x7f], [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]),
    ...section(3, [0], [1]),
    ...section(5, [0, 1]),
    ...section(7, exported("memory", 2, 0), exported("blood_alloc", 0, 0), exported("rend_frame", 0, 1)),
    ...section(10,
      code("418008 418020 2000 41a001 46 1b"), // size == 160 ? 1024 : 4096
      code(`2002 2000 4120 6a 418001 fc0a0000
        2002 4101 360200 2002 4101 36028001 2002 4101 3602ac01 2002 4101 3602b001 4101`)),
  ]);
}

test("the replay worker plays the named game, and Wispwake by default", async () => {
  const bytes = schemaOneModule();
  await assert.rejects(replay(bytes, undefined, "fractara"), /restart required: the module uses state schema 1, expected 3/);
  const wispwake = /a new game starts with next target 0/;
  await assert.rejects(replay(bytes), wispwake);
  await assert.rejects(replay(bytes, undefined, "wispwake"), wispwake);
  await assert.rejects(replay(bytes, undefined, "toString"), /unknown game toString/);
});

const wasm = process.env.REND_FRACTARA_WASM;
test("the real module passes the same checks", { skip: wasm ? false : "REND_FRACTARA_WASM is not set" }, async () => {
  assert.equal((await replay(wasm, undefined, "fractara")).ok, true);
  await assert.rejects(replay(wasm), /restart required: the module uses state schema 3, expected 1/);
  const { verifyFrame } = await import("../tools/preview/verify.mjs");
  checkSituations(verifyFrame, real.createGameSync, () => readFileSync(wasm));
});
