// Checks a game module before it is loaded, and replays live frames in a fresh instance.
// The contract is docs/preview-protocol.md. Points, tunes, and drawing are the game's own business.
import { strict as assert } from "node:assert";
import { createGameSync as createGame, frameHash } from "../../platform/web/game.mjs";

const ABI = 2;
const SCHEMA = 1;
const STAGED_SCHEMA = 3; // the game reports its stage size, and owns most of the checkpoint
const INPUT_WORDS = 40;
const HEADER_WORDS = 40;
const PAUSED = 7;
const STATE_AT = 8;
const STATE_WORDS = 32;
const DRAWS = 32;
const STAGE_LIMIT = 4096;
const ANY = 0xffffffff; // any expected tick, or an offstage coordinate
const KEEP_PAUSE = 2;

const [DOWN, UP, CANCEL, RESET, HELP, SUSPEND, RESUME, FACT, RESIZE, KEY] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CALL = ["ticks", "op", "x", "y", "pointer", "expected", "paused"];
/** Names of the first checkpoint words, in order. */
export const STATE = [
  "schema", "tick", "score", "streak", "held", "pointer", "help", "rounds", "progress", "next", "suspended",
];
const at = Object.fromEntries(STATE.map((name, i) => [name, i]));
// The only words that schema 3 names. A game can use the others for anything.
const STAGED_STATE = { 0: "schema", 1: "tick", 4: "held", 5: "pointer", 10: "suspended" };

// Where the A and D keys tap.
const SPOTS = [{ x: 345, y: 290 }, { x: 615, y: 290 }];
const POINTER = 7;
const ROUND_TAPS = 5;

const PLAYS = { wispwake: play, fractara: playFractara };

/** Plays a new game through one round or encounter. Throws at the first broken rule. */
export function checkModule(bytes, gameName = "wispwake") {
  if (!Object.hasOwn(PLAYS, gameName)) throw new Error(`unknown game ${gameName}`);
  const trace = [];
  const taps = withGame(bytes, (game) => PLAYS[gameName](game, trace));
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

/** The same check on a game that stays open. The schema comes from the receipt. */
export function verifyGame(game, before, call, after) {
  checkReceipt("before", before);
  checkReceipt("after", after);
  if (before.revision !== after.revision) {
    throw new Error(`revision changed from ${before.revision} to ${after.revision}`);
  }
  for (const field of CALL) {
    if (!isWord(call?.[field])) throw new Error(`call.${field} must be a u32, got ${call?.[field]}`);
  }
  const staged = before.state[0] === STAGED_SCHEMA;
  // The hash covers one-shot results that a redraw cannot repeat. A schema 3 command may
  // instead last as long as its request, and the comparison below shows whether it does.
  if (before.activated !== 0 || (before.command !== 0 && !staged)) {
    throw new Error("before contains an activation, use the receipt of a zero-tick render instead");
  }
  const redraw = replay("before", () => render(game, request(before.state, { paused: Number(before.paused) })));
  compare("before", { ...redraw, paused: before.paused }, before);
  const played = replay("after", () => advance(game, before, call));
  compare("after", played, after);
  const proof = { ok: true, revision: after.revision, tick: after.state[at.tick], hash: after.hash, draws: after.draws };
  if (!staged) return proof;

  if (call.op === 0) checkStage("after", played, redraw);
  if (game.canStep) replay("headless", () => renderBoth(game, resolve(before, call)));
  // Receipts do not carry the stage, but their hash covers it.
  return { ...proof, width: played.width, height: played.height };
}

/** Runs one host call. After a pause request, returns the frame drawn in the new mode. */
export function advance(game, frame, call) {
  const input = resolve(frame, call);
  const result = render(game, input);
  const next = input[PAUSED] ^ result.pauseToggle;
  const visible = result.pauseToggle ? render(game, request(result.state, { paused: next })) : result;
  return { ...visible, activated: result.activated, command: result.command, paused: Boolean(next) };
}

/** The game input for a host call, which may keep the current pause mode. */
function resolve({ state, paused }, call) {
  return request(state, { ...call, paused: call.paused === KEEP_PAUSE ? Number(paused) : call.paused });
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
  const header = Array.from(output.subarray(0, HEADER_WORDS));
  const [draws, activated, command, pauseToggle, width, height] = header.slice(STATE_WORDS);
  if (header[0] === STAGED_SCHEMA && ![width, height].every((side) => side >= 1 && side <= STAGE_LIMIT)) {
    throw new Error(`stage is ${width} x ${height}, expected 1 to ${STAGE_LIMIT} each`);
  }
  return {
    header, state: header.slice(0, STATE_WORDS), draws, activated, command, pauseToggle, width, height, hash: frameHash(output),
  };
}

/** Draws a frame, then requires rend_step to return the same header apart from the draw count. */
function renderBoth(game, input) {
  const frame = render(game, input);
  const stepped = game.step(input);
  const i = frame.header.findIndex((word, index) => index !== DRAWS && word !== stepped[index]);
  if (i >= 0) throw new Error(`rend_step word ${i} is ${stepped[i]}, but rend_frame returned ${frame.header[i]}`);
  return frame;
}

function checkStage(what, { width, height }, expected) {
  if (width !== expected.width || height !== expected.height) {
    throw new Error(`${what} stage is ${width} x ${height}, expected ${expected.width} x ${expected.height}`);
  }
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
  const names = expected[0] === STAGED_SCHEMA ? STAGED_STATE : STATE;
  if (i >= 0) throw new Error(`${what} state[${i}] ${names[i] ?? "game data"}: replay ${actual[i]}, expected ${expected[i]}`);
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

// Fractara. Every handle and amount below is made up, and nothing here connects to a server.

// Its checkpoint words, in the order of examples/fractara/src/state.blood.
const FRACTARA = [
  "schema", "tick", "bag", "ground", "held", "pointer", "panel", "selected", "pending", "target", "suspended",
  "status", "mob", "loot", "hp", "max_hp", "stun", "life", "max_life", "bolas", "gold", "serial", "receipt", "hero",
  "level", "enemy_level", "feedback", "age", "phase", "error", "distance", "tall",
];
const word = Object.fromEntries(FRACTARA.map((name, i) => [name, i]));
const CONTROL = { foe: 2, overlap: 3, loot: 4, items: 5 };
const PANEL = { map: 0, chooser: 1, target: 2, drop: 3, bag: 4 };
const REQUEST = { bolas: 1, attack: 2, pickup: 3, reconnect: 4, reset: 5 };
const STATUS = { connecting: 0, online: 1, offline: 2 };
const PHASE = { stunned: 1, defeated: 2, collected: 3 };
const FEEDBACK = { thrown: 1, collected: 3 };
const TAG = {
  clear: 1, hero: 2, life: 3, inventory: 4, mob: 5, health: 6, ready: 7,
  stunned: 8, drop: 9, bag: 10, offline: 11, reject: 12, connecting: 13,
};
const ESCAPE = 27;
const [HERO, MOB, LOOT] = [11, 12, 13];
const MOTES = 24;
const STUN_TICKS = 120;
const ERROR_CODE = 7;

// Loot takes the foe's place. The overlap points are inside both drawn bodies.
const STAGES = [
  { tall: 0, width: 960, height: 540, foe: { x: 495, y: 242 }, overlap: { x: 423, y: 242 }, items: { x: 894, y: 498 } },
  { tall: 1, width: 390, height: 844, foe: { x: 247, y: 355 }, overlap: { x: 188, y: 355 }, items: { x: 324, y: 802 } },
];

/** Plays the whole encounter on each stage. */
function playFractara(game, trace) {
  let taps = 0;
  for (const stage of STAGES) taps += playEncounter(game, trace, stage);
  return taps;
}

function playEncounter(game, trace, stage) {
  const [wide] = STAGES;
  const other = STAGES.find((candidate) => candidate !== stage);
  let state = Array(STATE_WORDS).fill(0);
  let shown = wide;
  let taps = 0;
  let receipts = 0;

  // Schema errors come first, since the other words mean nothing in another schema.
  const { state: fresh } = render(game, request(state));
  if (fresh[0] !== STAGED_SCHEMA) {
    throw new Error(`restart required: the module uses state schema ${fresh[0]}, expected ${STAGED_SCHEMA}`);
  }
  assert.ok(game.canStep, "the game must export rend_step");

  const send = (what, call, size = shown) => {
    const input = request(state, call);
    const frame = renderBoth(game, input);
    trace.push([input, frame.hash]);
    checkStage(what, frame, size);
    assert.equal(frame.pauseToggle, 0, `${what} asked for a pause`);
    assert.equal(frame.command, frame.state[word.pending], `${what} did not report its pending request as the command`);
    return frame;
  };
  // Plays one call from the current state, checks the named words and redraws the result.
  const act = (what, call, expected = {}, size = shown) => {
    const frame = send(what, call, size);
    for (const [name, value] of Object.entries(expected)) {
      const actual = frame.state[word[name]];
      assert.equal(actual, value, `${what}: ${name} is ${actual}, expected ${value}`);
    }
    state = frame.state;
    shown = size;
    for (const paused of [0, 1]) {
      const redraw = send(`${what}, redrawn,`, { paused });
      compareState(`${what}, redrawn with paused ${paused},`, redraw.state, state);
      assert.equal(redraw.activated, 0, `${what}: a redraw acted`);
    }
    return frame;
  };
  const get = (name) => state[word[name]];
  const key = (name) => ({ op: KEY, x: name.charCodeAt(0) });
  const fact = (tag, y = 0, pointer = 0) => ({ op: FACT, x: ++receipts * 256 + tag, y, pointer });
  const contact = (op, spot) => ({ op, ...spot, pointer: POINTER, expected: get("tick") });
  const RELEASED = { held: 0, pointer: 0 };
  const IDLE = { ...RELEASED, panel: PANEL.map, selected: 0, pending: 0 };

  const press = (spot, control) =>
    act(`pressing ${control}`, contact(DOWN, spot), { held: control, pointer: POINTER, panel: PANEL.map, pending: 0 });
  const tap = (spot, control, expected) => {
    press(spot, control);
    act(`holding ${control}`, { ticks: 1, paused: 1 }, { tick: get("tick") + 1, held: control, pointer: POINTER });
    const { activated } = act(`releasing ${control}`, contact(UP, spot), { ...RELEASED, ...expected });
    assert.equal(activated, control, `releasing ${control} activated ${activated}`);
    taps += 1;
  };
  // A request changes no result until the server answers.
  const ask = (what, call, pending, target) => act(what, call, {
    pending, target, serial: get("serial") + 1, bag: get("bag"), ground: get("ground"), hp: get("hp"), phase: get("phase"),
  });
  const resize = (to) => {
    const kept = state.with(word.tall, to.tall).with(word.held, 0).with(word.pointer, 0);
    act("resizing", { op: RESIZE, x: to.width, y: to.height }, {}, to);
    compareState("resized", state, kept);
  };
  const join = (facts) => {
    for (const [name, value, more] of [["hero", HERO, 5], ["life", 90, 100], ["inventory", 3, 40], ...facts]) {
      act(`${name} fact`, fact(TAG[name], value, more));
    }
    act("ready fact", fact(TAG.ready, 6), {
      status: STATUS.online, pending: 0, target: 0, distance: 6, hero: HERO, level: 5, life: 90, max_life: 100,
      bolas: 3, gold: 40,
    });
  };

  act("new game", {}, { ...IDLE, suspended: 0, status: STATUS.connecting, bag: 0, receipt: 0, tall: 0 });
  if (stage !== wide) resize(stage);
  act("a paused step while connecting", { ticks: 1, paused: 1 }, { tick: get("tick") + 1, status: STATUS.connecting });
  act("throwing while connecting", key("B"), { pending: 0 });

  act("clear fact", fact(TAG.clear), { tall: stage.tall });
  join([["mob", MOB, 4], ["health", 60, 60]]);
  act("the map", {}, { ...IDLE, mob: MOB, enemy_level: 4, hp: 60, max_hp: 60, bag: 0 });
  const online = state;

  // A press that does not end in a tap must do nothing.
  const endings = [
    ["cancel", { op: CANCEL, pointer: POINTER }],
    ["suspend", { op: SUSPEND }],
    ["offstage release", { op: UP, x: ANY, y: ANY, pointer: POINTER }],
  ];
  for (const [what, call] of endings) {
    press(stage.foe, CONTROL.foe);
    act(what, call, IDLE);
    if (call.op === SUSPEND) {
      act("time while suspended", { ticks: 8 }, { suspended: 1, tick: get("tick") });
      act("a key while suspended", key("T"), IDLE);
      act("resume", { op: RESUME }, { ...IDLE, suspended: 0 });
    }
    act(`release after ${what}`, contact(UP, stage.foe), IDLE);
  }
  press(stage.foe, CONTROL.foe);
  checkFractaraRefusals(game, online, state, stage.foe);
  resize(other);
  resize(stage);
  act("release after resizing", contact(UP, stage.foe), IDLE);

  tap(stage.items, CONTROL.items, { panel: PANEL.bag });
  act("the items key", key("I"), { panel: PANEL.map });
  tap(stage.overlap, CONTROL.overlap, { panel: PANEL.chooser });
  act("choosing the foe", key("2"), { panel: PANEL.target, selected: MOB });
  act("escape", { op: KEY, x: ESCAPE }, { panel: PANEL.map, selected: 0 });
  tap(stage.foe, CONTROL.foe, { panel: PANEL.target, selected: MOB });

  act("attacking before a stun", key("A"), { pending: 0 });
  ask("throwing", key("B"), REQUEST.bolas, MOB);
  act("throwing twice", key("B"), { pending: REQUEST.bolas, target: MOB, serial: get("serial") });
  act("reject fact", fact(TAG.reject, ERROR_CODE), { pending: 0, target: 0, error: ERROR_CODE });
  act("the target key", key("T"), { panel: PANEL.target, selected: MOB });
  ask("throwing again", key("B"), REQUEST.bolas, MOB);
  act("stunned fact", fact(TAG.stunned, MOB, STUN_TICKS), {
    pending: 0, phase: PHASE.stunned, stun: STUN_TICKS, feedback: FEEDBACK.thrown, panel: PANEL.target, selected: MOB,
  });
  act("time while stunned", { ticks: 8 }, { stun: STUN_TICKS - 8 });

  ask("attacking", key("A"), REQUEST.attack, MOB);
  const drop = fact(TAG.drop, LOOT, MOTES);
  act("drop fact", drop, { ...IDLE, phase: PHASE.defeated, hp: 0, stun: 0, loot: LOOT, ground: MOTES, bag: 0 });
  tap(stage.foe, CONTROL.loot, { panel: PANEL.drop, selected: LOOT });
  ask("picking up", key("P"), REQUEST.pickup, LOOT);
  const bag = fact(TAG.bag, MOTES);
  act("bag fact", bag, {
    pending: 0, phase: PHASE.collected, bag: MOTES, ground: 0, panel: PANEL.bag, feedback: FEEDBACK.collected,
  });
  const collected = state;
  for (const [what, repeated] of [["bag", bag], ["drop", drop]]) {
    act(`repeated ${what} fact`, repeated);
    compareState(`repeated ${what} fact`, state, collected);
  }

  act("offline fact", fact(TAG.offline, ERROR_CODE), { status: STATUS.offline, error: ERROR_CODE });
  ask("reconnecting", key("C"), REQUEST.reconnect, 0);
  act("connecting fact", fact(TAG.connecting), { status: STATUS.connecting, panel: PANEL.map, selected: 0 });
  join([["bag", MOTES, 0]]);
  act("reopening items", key("I"), { panel: PANEL.bag, bag: MOTES });

  ask("resetting", { op: RESET }, REQUEST.reset, 0);
  act("clear fact after a reset", fact(TAG.clear), { bag: 0, tall: stage.tall });
  return taps;
}

function checkFractaraRefusals(game, online, held, spot) {
  const valid = request(online);
  const changed = (name, value) => valid.with(STATE_AT + word[name], value);
  const stale = { expected: online[word.tick] - 1 };
  const contact = { ...spot, pointer: POINTER, ...stale };
  const refused = [
    ["stale press", request(online, { op: DOWN, ...contact })],
    ["stale release", request(held, { op: UP, ...contact })],
    ["stale fact", request(online, { op: FACT, x: ANY, ...stale })],
    ["stale resize", request(online, { op: RESIZE, x: STAGES[0].width, y: STAGES[0].height, ...stale })],
    ["stale key", request(online, { op: KEY, x: ESCAPE, ...stale })],
    ["short input", valid.slice(0, -1)],
    ["long input", Uint32Array.of(...valid, 0)],
    ["wrong ABI", valid.with(0, ABI + 1)],
    ["nine ticks", valid.with(1, 9)],
    ["unknown operation", valid.with(2, KEY + 1)],
    ["bad paused flag", valid.with(PAUSED, 2)],
    ["bad suspended flag", changed("suspended", 2)],
    ["bad stage flag", changed("tall", 2)],
  ];
  for (const entry of ["frame", "step"]) {
    for (const [what, input] of refused) {
      // Status 0 is a trap, which is a crash and not a refusal.
      assert.throws(() => game[entry](input), (error) => error.status !== 0, `${what} was not refused by rend_${entry}`);
    }
    for (const schema of [SCHEMA, 2, STAGED_SCHEMA + 1]) {
      assert.throws(() => game[entry](changed("schema", schema)), /restart required/i,
        `state schema ${schema} must say restart required in rend_${entry}`);
    }
  }
}
