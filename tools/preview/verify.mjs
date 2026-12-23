// Checks a game module before it is loaded, and replays live frames in a fresh instance.
// The contract is docs/preview-protocol.md. Points, tunes, and drawing are the game's own business.
import { strict as assert } from "node:assert";
import { createGameSync as createGame, frameHash } from "../../platform/web/game.mjs";

const ABI = 2;
const SCHEMA = 1;
const INPUT_WORDS = 40;
const STATE_AT = 8;
const STATE_WORDS = 32;
const ANY = 0xffffffff; // any expected tick, or an offstage coordinate
const KEEP_PAUSE = 2;

const [DOWN, UP, CANCEL, HELP, SUSPEND, RESUME] = [1, 2, 3, 5, 6, 7];
const CALL = ["ticks", "op", "x", "y", "pointer", "expected", "paused"];
/** Names of the first checkpoint words, in order. */
export const STATE = [
  "schema", "tick", "score", "streak", "held", "pointer", "help", "rounds", "progress", "next", "suspended",
];
const at = Object.fromEntries(STATE.map((name, i) => [name, i]));

// Where the A and D keys tap.
const SPOTS = [{ x: 345, y: 290 }, { x: 615, y: 290 }];
const POINTER = 7;
const ROUND_TAPS = 5;

/** Plays a new game through one round. Throws at the first broken rule. */
export function checkModule(bytes) {
  const trace = [];
  const taps = withGame(bytes, (game) => play(game, trace));
  // Input carries the whole state, so order and earlier calls must not matter.
  withGame(bytes, (game) => {
    for (const [input, hash] of trace.reverse()) {
      assert.equal(render(game, input).hash, hash, "a fresh instance drew the same input differently");
    }
  });
  return { ok: true, frames: trace.length, taps };
}

/** Replays `call` from the `before` receipt and compares the result with the `after` receipt. */
export function verifyFrame(bytes, before, call, after) {
  return withGame(bytes, (game) => verifyGame(game, before, call, after));
}

/** The same check on a game that stays open. */
export function verifyGame(game, before, call, after) {
  checkReceipt("before", before);
  checkReceipt("after", after);
  if (before.revision !== after.revision) {
    throw new Error(`revision changed from ${before.revision} to ${after.revision}`);
  }
  for (const field of CALL) {
    if (!isWord(call?.[field])) throw new Error(`call.${field} must be a u32, got ${call?.[field]}`);
  }
  // The hash covers one-shot results that a redraw cannot repeat.
  if (before.activated !== 0 || before.command !== 0) {
    throw new Error("before contains an activation, use the receipt of a zero-tick render instead");
  }
  const redraw = replay("before", () => render(game, request(before.state, { paused: Number(before.paused) })));
  compare("before", { ...redraw, paused: before.paused }, before);
  compare("after", replay("after", () => advance(game, before, call)), after);
  return { ok: true, revision: after.revision, tick: after.state[at.tick], hash: after.hash, draws: after.draws };
}

/** Runs one host call. After a pause request, returns the frame drawn in the new mode. */
export function advance(game, { state, paused }, call) {
  const mode = call.paused === KEEP_PAUSE ? Number(paused) : call.paused;
  const result = render(game, request(state, { ...call, paused: mode }));
  const next = mode ^ result.pauseToggle;
  const visible = result.pauseToggle ? render(game, request(result.state, { paused: next })) : result;
  return { ...visible, activated: result.activated, command: result.command, paused: Boolean(next) };
}

function withGame(bytes, use) {
  const game = createGame(bytes);
  assert.equal(typeof game?.frame, "function", "createGame must return a ready game, not a promise");
  try {
    return use(game);
  } finally {
    game.destroy();
  }
}

function request(state, { ticks = 0, op = 0, x = 0, y = 0, pointer = 0, expected = ANY, paused = 0 } = {}) {
  const input = new Uint32Array(INPUT_WORDS);
  input.set([ABI, ticks, op, x, y, pointer, expected, paused]);
  input.set(state, STATE_AT);
  return input;
}

// Copies what we need, since the output view only lasts until the next frame.
function render(game, input) {
  const output = game.frame(input);
  const [draws, activated, command, pauseToggle] = output.subarray(STATE_WORDS);
  return { state: Array.from(output.subarray(0, STATE_WORDS)), draws, activated, command, pauseToggle, hash: frameHash(output) };
}

function replay(what, run) {
  try {
    return run();
  } catch (error) {
    throw new Error(`${what} replay was refused: ${error.message}`, { cause: error });
  }
}

const isWord = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function checkReceipt(what, receipt) {
  if (receipt?.type !== "frame") throw new Error(`${what} is not a frame receipt`);
  if (!/^[0-9a-f]{16}$/.test(receipt.revision)) throw new Error(`${what} has a bad revision: ${receipt.revision}`);
  if (typeof receipt.paused !== "boolean") throw new Error(`${what}.paused must be a boolean`);
  const { state } = receipt;
  if (!Array.isArray(state) || state.length !== STATE_WORDS || !state.every(isWord)) {
    throw new Error(`${what}.state must be ${STATE_WORDS} u32 words`);
  }
}

function compare(what, replayed, receipt) {
  compareState(what, replayed.state, receipt.state);
  for (const field of ["paused", "activated", "command", "draws", "hash"]) {
    if (replayed[field] !== receipt[field]) {
      throw new Error(`${what} ${field}: replay ${replayed[field]}, expected ${receipt[field]}`);
    }
  }
}

function compareState(what, actual, expected) {
  const i = expected.findIndex((word, index) => word !== actual[index]);
  if (i >= 0) throw new Error(`${what} state[${i}] ${STATE[i] ?? "game data"}: replay ${actual[i]}, expected ${expected[i]}`);
}

function play(game, trace) {
  const send = (state, call) => {
    const input = request(state, call);
    const frame = render(game, input);
    trace.push([input, frame.hash]);
    return frame;
  };
  const redraw = (what, state) => {
    for (const paused of [0, 1]) {
      const frame = send(state, { paused });
      compareState(`${what}, redrawn with paused ${paused},`, frame.state, state);
      assert.ok(!frame.activated && !frame.command && !frame.pauseToggle, `${what}: a redraw acted`);
      assert.equal(send(state, { paused }).hash, frame.hash, `${what}: two redraws differ`);
    }
  };
  const down = (state, spot) => send(state, { op: DOWN, ...spot, pointer: POINTER, expected: state[at.tick] });
  const up = (state, spot) => send(state, { op: UP, ...spot, pointer: POINTER, expected: state[at.tick] });
  const assertReleased = (what, { state }) =>
    assert.ok(state[at.held] === 0 && state[at.pointer] === 0, `${what} left the press held`);
  const assertQuiet = (what, { state, command }, start) => {
    assert.equal(command, 0, `${what} issued command ${command}`);
    for (const name of ["score", "rounds", "progress"]) {
      assert.equal(state[at[name]], start[at[name]], `${what} changed ${name}`);
    }
  };

  let { state: start } = send(Array(STATE_WORDS).fill(0));
  checkNewGame(start);
  redraw("new game", start);
  if (start[at.help]) start = send(start, { op: HELP }).state;

  const spirits = new Map(SPOTS.map((spot) => [down(start, spot).state[at.held], spot]));
  assert.ok(spirits.has(1) && spirits.has(2), `the two keys hold controls ${[...spirits.keys()]}, expected 1 and 2`);

  const tap = (state, target) => {
    const spot = spirits.get(target);
    const pressed = down(state, spot);
    assertQuiet(`pressing ${target}`, pressed, state);
    assert.equal(pressed.state[at.held], target, `pressing ${target} did not hold it`);
    assert.equal(pressed.state[at.pointer], POINTER, `pressing ${target} did not keep its pointer`);
    redraw(`held press on ${target}`, pressed.state);

    const stepped = send(pressed.state, { ticks: 1, paused: 1 }).state;
    assert.equal(stepped[at.tick], pressed.state[at.tick] + 1, "a paused step did not advance one tick");
    assert.equal(stepped[at.held], target, "a paused step dropped the press");
    assert.equal(stepped[at.pointer], POINTER, "a paused step changed the pointer");

    const released = up(stepped, spot);
    assertReleased(`releasing ${target}`, released);
    assert.equal(released.activated, target, `releasing ${target} activated ${released.activated}`);
    assert.equal(released.command, target, `releasing ${target} issued command ${released.command}`);
    return released.state;
  };
  for (const target of spirits.keys()) tap(start, target);

  let current = start;
  let taps = 0;
  while (current[at.rounds] === start[at.rounds]) {
    assert.ok(taps < ROUND_TAPS, `${ROUND_TAPS} correct taps did not complete a round`);
    const target = current[at.next];
    assert.ok(spirits.has(target), `next target is ${target}, expected 1 or 2`);
    const after = send(tap(current, target), { ticks: 8 }).state;
    assert.ok(after[at.score] > current[at.score], `correct tap ${taps + 1} did not raise the score`);
    current = after;
    taps += 1;
  }
  assert.equal(current[at.rounds], start[at.rounds] + 1, "one round was counted more than once");
  redraw("completed round", current);

  const [spot] = SPOTS;
  const held = down(start, spot).state;

  // Help opened during a press must not let its release through.
  for (const state of [start, held]) {
    const help = send(state, { op: HELP });
    assert.equal(help.state[at.help], 1, "help did not open");
    assertQuiet("opening help", help, start);
    redraw("help", help.state);
    for (const target of SPOTS) {
      assertQuiet("release under help", up(help.state, target), start);
      const pressed = down(help.state, target);
      assertQuiet("press under help", pressed, start);
      assertQuiet("tap under help", up(pressed.state, target), start);
    }
    const closed = send(help.state, { op: HELP });
    assert.equal(closed.state[at.help], 0, "help did not close");
    assertQuiet("closing help", closed, start);
  }

  const endings = [
    ["cancel", { op: CANCEL, pointer: POINTER }],
    ["suspend", { op: SUSPEND }],
    ["offstage release", { op: UP, x: ANY, y: ANY, pointer: POINTER }],
  ];
  for (const [what, call] of endings) {
    const ended = send(held, call);
    assertReleased(what, ended);
    assertQuiet(what, ended, start);
    assertQuiet(`release after ${what}`, up(ended.state, spot), start);
    if (call.op === SUSPEND) {
      assert.equal(ended.state[at.suspended], 1, "suspend was not recorded");
      const resumed = send(ended.state, { op: RESUME });
      assert.equal(resumed.state[at.suspended], 0, "resume was not recorded");
      assertReleased("resume", resumed);
      assertQuiet("resume", resumed, start);
    }
  }

  checkRefusals(game, start, held, spot);
  redraw("after refused requests", start);
  return taps;
}

function checkNewGame(state) {
  if (state[at.schema] !== SCHEMA) {
    throw new Error(`restart required: the module uses state schema ${state[at.schema]}, expected ${SCHEMA}`);
  }
  for (const name of ["score", "streak", "held", "pointer", "rounds", "progress", "suspended"]) {
    assert.equal(state[at[name]], 0, `a new game starts with ${name} ${state[at[name]]}`);
  }
  assert.ok(state[at.help] <= 1, `a new game starts with help ${state[at.help]}`);
  assert.ok([1, 2].includes(state[at.next]), `a new game starts with next target ${state[at.next]}`);
}

function checkRefusals(game, start, held, spot) {
  const valid = request(start);
  const state = (name, value) => valid.with(STATE_AT + at[name], value);
  const stale = { ...spot, pointer: POINTER, expected: start[at.tick] + 1 };
  const refused = [
    ["stale press", request(start, { op: DOWN, ...stale })],
    ["stale release", request(held, { op: UP, ...stale })],
    ["short input", valid.slice(0, -1)],
    ["long input", Uint32Array.of(...valid, 0)],
    ["wrong ABI", valid.with(0, ABI + 1)],
    ["nine ticks", valid.with(1, 9)],
    ["unknown operation", valid.with(2, 8)],
    ["bad paused flag", valid.with(7, 2)],
    ["bad help flag", state("help", 2)],
    ["bad progress", state("progress", 5)],
    ["bad next target", state("next", 3)],
    ["bad suspended flag", state("suspended", 2)],
  ];
  for (const [what, input] of refused) assert.throws(() => game.frame(input), undefined, `${what} was accepted`);
  assert.throws(() => game.frame(state("schema", SCHEMA + 1)), /restart required/i, "a new state schema must say restart required");
}
