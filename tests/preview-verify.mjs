// Tests the preview verifier against a small contract mock with deliberate faults.
// Set REND_WASM to a wispwake module to run the same receipt checks on the real game.
// Usage: [REND_WASM=<wispwake.wasm>] node --test tests/preview-verify.mjs
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

const REVISION = "0123456789abcdef";
const ANY = 0xffffffff;
const LEFT = { x: 345, y: 290, pointer: 3 };
const IDLE = { ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2 };

// Both functions are copied into a module by source, so they cannot use anything outside themselves.
// `bytes` is { fault, created, live } here.
function createGame(bytes) {
  const { fault } = bytes;
  const tune = [1, 2, 2, 1, 2];
  const output = new Uint32Array(12328);
  let calls = 0;
  let scored = false;
  bytes.created += 1;
  bytes.live += 1;

  const hit = (x, y) => {
    if (y < 240 || y >= 340) return 0;
    if (x >= 295 && x < 395) return 1;
    return x >= 565 && x < 665 ? (fault === "one spirit" ? 1 : 2) : 0;
  };

  function frame(input) {
    if (input.length !== 40 && fault !== "any length") throw new Error("bad buffer");
    const [abi, ticks, op, x, y, pointer, expected, paused] = input;
    const s = input.slice(8, 40);
    if (abi !== 2) throw new Error("bad ABI");
    if ((ticks > 8 && fault !== "any ticks") || op > 7 || paused > 1) throw new Error("invalid request");
    if (s.every((word) => word === 0)) s.set([fault === "schema" ? 2 : 1, 0, 0, 0, 0, 0, 0, 0, 0, tune[0]]);
    else if (s[0] !== 1) throw new Error("restart required");
    if (s[6] > 1 || s[8] > 4 || s[9] < 1 || s[9] > 2 || s[10] > 1) throw new Error("invalid checkpoint");
    if (expected !== 0xffffffff && expected !== s[1] && fault !== "stale") throw new Error("stale input");

    calls += 1;
    let [activated, command] = [0, 0];
    const release = () => s.fill(0, 4, 6);
    if (op === 0 && ticks === 0) {
      if (fault === "drift") s[11] += 1;
      if (fault === "pause drift" && paused) s[11] += 1;
      if (fault === "dropped hold") release();
    }
    if (op === 1 && !s[4] && !s[10] && (!s[6] || fault === "help")) {
      s[4] = hit(x, y);
      s[5] = s[4] ? pointer : 0;
    }
    if (op === 2 && s[4] && s[5] === pointer) {
      const held = s[4];
      release();
      if (hit(x, y) === held || fault === "offstage") {
        activated = held;
        command = fault === "wrong command" ? 1 : held;
        if (held === s[9]) {
          if (fault !== "no score") s[2] += 10;
          s[8] = (s[8] + 1) % 5;
          if (s[8] === 0 && fault !== "no round") s[7] += 1;
        } else {
          s[8] = 0;
        }
        s[9] = tune[s[8]];
      }
    }
    if (op === 3 && fault !== "cancel") release();
    if (op === 5) {
      s[6] ^= 1;
      if (fault !== "help hold") release();
    }
    if (op === 6) {
      s[10] = 1;
      if (fault !== "suspend") release();
    }
    if (op === 7) s[10] = 0;
    if (!s[6] && !s[10] && !(fault === "stuck step" && paused)) s[1] += ticks;

    scored ||= s[2] > 0;
    const memory = fault === "hidden count" ? calls : fault === "hidden memory" ? Number(scored) : 0;
    output.fill(0);
    output.set(s);
    output.set([1, activated, command], 32);
    output.set([0, 4096, 4096, 960, 540, 0, 0, 0, 0, s[1] * 256 + 128 + paused, memory, 0], 40);
    return output;
  }

  return { frame, destroy: () => { bytes.live -= 1; } };
}

function frameHash(output) {
  let hash = 2166136261;
  for (let i = 0; i < 40 + output[32] * 12; i++) hash = Math.imul(hash ^ output[i], 16777619) >>> 0;
  return hash;
}

const mockUrl = `data:text/javascript,${encodeURIComponent(`${createGame}\nexport { createGame as createGameSync }\nexport ${frameHash}`)}`;
registerHooks({
  resolve(specifier, context, next) {
    const mocked = specifier.endsWith("/platform/web/game.mjs") && context.parentURL?.endsWith("?mock");
    return mocked ? { url: mockUrl, shortCircuit: true } : next(specifier, context);
  },
});

const mock = await import("../tools/preview/verify.mjs?mock");
const module = (fault = "") => ({ fault, created: 0, live: 0 });

// Acts as a host: keeps the state and pause mode, and returns one receipt per call.
function host(api, bytes) {
  const game = api.createGame(bytes);
  let state = Array(32).fill(0);
  let paused = true;
  return {
    destroy: () => game.destroy(),
    call(change = {}) {
      const call = { ...IDLE, ...change };
      if (call.paused !== 2) paused = call.paused === 1;
      const input = Uint32Array.of(2, ...["ticks", "op", "x", "y", "pointer", "expected"].map((name) => call[name]), Number(paused), ...state);
      let output = game.frame(input);
      state = Array.from(output.subarray(0, 32));
      const [activated, command] = output.subarray(33, 35);
      if (output[35] === 1) {
        paused = !paused;
        output = game.frame(Uint32Array.of(2, 0, 0, 0, 0, 0, 0xffffffff, Number(paused), ...state));
      }
      return {
        type: "frame", id: 1, revision: REVISION, paused, state,
        hash: api.frameHash(output), draws: output[32], activated, command,
      };
    },
  };
}

function checkReceipts(verify, api, bytes) {
  const live = host(api, bytes);
  try {
    let before = live.call();
    if (before.state[6]) {
      live.call({ op: 5 });
      before = live.call();
    }
    const step = { ...IDLE, ticks: 1, paused: 1, expected: before.state[1] };
    const after = live.call(step);
    assert.deepEqual(verify(bytes, before, step, after), {
      ok: true, revision: REVISION, tick: before.state[1] + 1, hash: after.hash, draws: after.draws,
    });

    const calls = [{ paused: 0 }, { ...LEFT, op: 1 }, { ticks: 3 }, { ...LEFT, op: 2 }, { op: 5 }, { ticks: 1, paused: 1 }, { op: 5 }];
    let activations = 0;
    for (const change of calls) {
      const start = live.call();
      const call = { ...IDLE, ...change };
      const end = live.call(call);
      verify(bytes, start, call, end);
      if (end.activated) {
        activations += 1;
        assert.throws(() => verify(bytes, end, IDLE, end), /before contains an activation/);
      }
    }
    assert.equal(activations, 1);

    const state = (i, value) => ({ state: before.state.with(i, value) });
    const wrong = [
      [{}, step, { ...after, state: after.state.with(2, after.state[2] + 1) }, /^after state\[2\] score: replay \d+, expected \d+$/],
      [{}, step, { ...after, state: after.state.with(31, after.state[31] ^ 1) }, /^after state\[31\] game data/],
      [{}, step, { ...after, state: after.state.slice(1) }, /^after\.state must be 32/],
      [{}, step, { ...after, paused: false }, /^after paused/],
      [{}, step, { ...after, activated: 1 }, /^after activated/],
      [{}, step, { ...after, command: 2 }, /^after command/],
      [{}, step, { ...after, draws: after.draws + 1 }, /^after draws/],
      [{}, step, { ...after, hash: after.hash ^ 1 }, /^after hash/],
      [{}, step, { ...after, revision: "fedcba9876543210" }, /^revision changed/],
      [{}, step, { type: "rejected", id: 1, revision: REVISION, error: "no" }, /^after is not a frame/],
      [{ hash: before.hash ^ 1 }, step, after, /^before hash/],
      [state(1, before.state[1] + 1), step, after, /^before hash/],
      [state(2, -1), step, after, /^before\.state must be 32/],
      [{}, { ...step, expected: before.state[1] + 1 }, after, /^after replay was refused/],
      [{}, { ...step, ticks: 9 }, after, /^after replay was refused/],
      [{}, { ...step, paused: 3 }, after, /^after replay was refused/],
      [{}, { ...step, x: undefined }, after, /^call\.x must be a u32/],
    ];
    for (const [change, call, end, message] of wrong) {
      assert.throws(() => verify(bytes, { ...before, ...change }, call, end), { message });
    }
  } finally {
    live.destroy();
  }
}

test("a sound module is admitted", () => {
  const bytes = module();
  const { ok, frames, taps } = mock.checkModule(bytes);
  assert.deepEqual([ok, taps], [true, 5]);
  assert.ok(frames > 0);
  assert.deepEqual([bytes.created, bytes.live], [2, 0]);
});

const FAULTS = [
  ["schema", /restart required/],
  ["drift", /new game, redrawn with paused 0, state\[11\]/],
  ["pause drift", /new game, redrawn with paused 1, state\[11\]/],
  ["hidden count", /two redraws differ/],
  ["hidden memory", /fresh instance drew the same input differently/],
  ["one spirit", /expected 1 and 2/],
  ["dropped hold", /held press on 1, redrawn.* state\[4\] held/],
  ["stuck step", /did not advance one tick/],
  ["wrong command", /releasing 2 issued command 1/],
  ["no score", /did not raise the score/],
  ["no round", /did not complete a round/],
  ["help", /tap under help issued command/],
  ["help hold", /release under help issued command/],
  ["cancel", /cancel left the press held/],
  ["suspend", /suspend left the press held/],
  ["offstage", /offstage release issued command/],
  ["stale", /stale press was accepted/],
  ["any length", /(short|long) input was accepted/],
  ["any ticks", /nine ticks was accepted/],
];
for (const [fault, message] of FAULTS) {
  test(`a module with a "${fault}" fault is refused`, () => {
    const bytes = module(fault);
    assert.throws(() => mock.checkModule(bytes), { message });
    assert.ok(bytes.created > 0);
    assert.equal(bytes.live, 0);
  });
}

test("receipts replay exactly and tampering is named", () => {
  const bytes = module();
  checkReceipts(mock.verifyFrame, { createGame, frameHash }, bytes);
  assert.equal(bytes.live, 0);
});

const wasm = process.env.REND_WASM;
test("the real module passes the same checks", { skip: wasm ? false : "REND_WASM is not set" }, async () => {
  const bytes = readFileSync(wasm);
  const { checkModule, verifyFrame } = await import("../tools/preview/verify.mjs");
  assert.equal(checkModule(bytes).ok, true);
  const { createGameSync, frameHash } = await import("../platform/web/game.mjs");
  checkReceipts(verifyFrame, { createGame: createGameSync, frameHash }, bytes);
  const live = host({ createGame: createGameSync, frameHash }, bytes);
  try {
    const point = { ...IDLE, x: 906, y: 48, pointer: 1 };
    live.call({ ...point, op: 1 });
    const start = live.call();
    const release = { ...point, op: 2 };
    const end = live.call(release);
    assert.equal(end.paused, false);
    assert.equal(end.activated, 3);
    assert.equal(verifyFrame(bytes, start, release, end).hash, live.call().hash);
  } finally {
    live.destroy();
  }
});
