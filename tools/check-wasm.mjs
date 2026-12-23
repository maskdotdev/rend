// Replays native recordings through the WebAssembly guest and compares every row.
// Usage: node tools/check-wasm.mjs <rend> <targets.wasm> [--all-cursors]
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const SAMPLES = [
  "matching", "covered", "dropped", "resume", "wrong-target", "reconnect", "delayed", "stale", "long",
];
const LONG_EVENTS = 2400;
const VIEWS = [
  { name: "default", flags: [], view: {} },
  { name: "scale 2", flags: ["--scale", "2"], view: { scale: 2 } },
  { name: "1280x720", flags: ["--width", "1280", "--height", "720"], view: { width: 1280, height: 720 } },
];

// Wire codes are positions in these lists, which follow the Blood declarations.
const RULES = ["working", "faulty"];
const KINDS = [
  "tick", "present", "drop", "down", "up", "cancel", "suspend", "resume", "disconnect", "reconnect", "reply",
];
const STATUSES = ["ok", "bad_time", "bad_event", "bad_reply", "offline", "pending"];
const REASONS = [
  "idle", "presented", "dropped", "pressed", "activated", "cancelled", "miss", "blocked", "stale", "busy",
  "suspended", "resumed", "invalid",
];
const [A, B] = [1, 2];

const VERSION = 1;
const MAX_EVENTS = 65536;
const HEADER = ["version", "width", "height", "scale", "rule", "count"];
const CHECKPOINT = [
  "frame", "modal", "held", "pointer", "suspended", "tick", "connected", "issued", "pending", "acknowledged",
];
const EVENT = ["tick", "kind", "frame", "modal", "pointer", "x", "y", "request", "target"];
const RESULT = [
  "status", "reason", "hit", "activated", "request", "target", "frame", "held", "pending", "acknowledged",
  "digest_low", "digest_high",
];
const INITIAL = [0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
const EVENTS_AT = HEADER.length + CHECKPOINT.length;
const outputWords = (count) => CHECKPOINT.length + count * RESULT.length;
const column = (rows, row, name) => rows[row * RESULT.length + RESULT.indexOf(name)];

class Guest {
  constructor(module) {
    this.exports = new WebAssembly.Instance(module, {}).exports;
    this.exports.__wasm_call_ctors?.();
  }

  run(input, outputLength) {
    const { memory, rend_run, blood_free } = this.exports;
    const inputAt = this.alloc(input.length);
    const outputAt = this.alloc(outputLength);
    new Uint32Array(memory.buffer, inputAt, input.length).set(input);
    // Words the guest forgets to write must not look like valid zeros.
    new Uint32Array(memory.buffer, outputAt, outputLength).fill(0xa5a5a5a5);
    const code = rend_run(inputAt, input.length, outputAt, outputLength) >>> 0;
    // The call may have grown memory, which detaches earlier views.
    const output = new Uint32Array(memory.buffer, outputAt, outputLength).slice();
    blood_free(inputAt, byteSize(input.length));
    blood_free(outputAt, byteSize(outputLength));
    return { code, output };
  }

  alloc(words) {
    const at = this.exports.blood_alloc(byteSize(words), 16) >>> 0;
    if (at === 0) throw new Error(`blood_alloc could not provide ${words} words`);
    return at;
  }
}

const byteSize = (words) => Math.max(words, 1) * 4;

function admit(bytes) {
  const module = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) {
    throw new Error(`guest must import nothing, found ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`);
  }
  const { exports } = new Guest(module);
  for (const name of ["memory", "rend_run", "blood_alloc", "blood_free"]) {
    if (!exports[name]) throw new Error(`guest does not export ${name}`);
  }
  if (exports.rend_run.length !== 4) {
    throw new Error(`rend_run takes ${exports.rend_run.length} parameters, expected two (pointer, length) pairs`);
  }
  return module;
}

// Two tiny valid modules isolate the loader checks from the game. The first
// has no exports and the second imports host.now, a clock outside the tape.
function checkLoader() {
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  assert.throws(() => admit(Uint8Array.from(header)), /does not export memory/);
  const clock = [1, 4, 1, 96, 0, 0, 2, 12, 1, 4, 104, 111, 115, 116, 3, 110, 111, 119, 0, 0];
  assert.throws(() => admit(Uint8Array.from([...header, ...clock])), /must import nothing, found host\.now/);
  assert.throws(() => admit(new Uint8Array(1)), WebAssembly.CompileError);
}

async function record(rend, sample, { flags, view }, path) {
  await promisify(execFile)(rend, ["record", sample, path, "--json", ...flags], { timeout: 60_000 });
  const data = JSON.parse(readFileSync(path, "utf8"));
  for (const [field, value] of Object.entries(view)) {
    if (data.view[field] !== value) throw new Error(`recorded ${field} is ${data.view[field]}, asked for ${value}`);
  }
  if (data.count !== data.rows.length || data.count === 0) {
    throw new Error(`case declares ${data.count} events and holds ${data.rows.length}`);
  }
  if (sample === "long" && data.count !== LONG_EVENTS) {
    throw new Error(`long case has ${data.count} events, expected ${LONG_EVENTS}`);
  }
  return {
    view: data.view,
    rule: codeOf(RULES, data.rule),
    rows: data.rows,
    events: data.rows.map(({ event }) =>
      EVENT.map((field) => (field === "kind" ? codeOf(KINDS, event.kind) : Number(event[field])))),
    checkpoints: new Map(data.checkpoints.map(({ cursor, world }) => [cursor, checkpointOf(world)])),
  };
}

function codeOf(labels, label) {
  const code = labels.indexOf(label);
  if (code < 0) throw new Error(`unknown label "${label}", expected one of ${labels.join(", ")}`);
  return code;
}

function checkpointOf({ ui, ...world }) {
  const fields = { ...ui, ...world, modal: ui.regions.some((region) => region.blocks) };
  return CHECKPOINT.map((name) => Number(fields[name]));
}

function encode(view, rule, checkpoint, events) {
  const words = new Uint32Array(EVENTS_AT + events.length * EVENT.length);
  words.set([VERSION, view.width, view.height, view.scale, rule, events.length]);
  words.set(checkpoint, HEADER.length);
  events.forEach((event, i) => words.set(event, EVENTS_AT + i * EVENT.length));
  return words;
}

function play(guest, tape, rule, checkpoint, from = 0, to = tape.events.length) {
  const input = encode(tape.view, rule, checkpoint, tape.events.slice(from, to));
  const { code, output } = guest.run(input, outputWords(to - from));
  if (code !== 0) throw new Error(`guest rejected events ${from + 1} to ${to} with code ${code}`);
  return { checkpoint: output.subarray(0, CHECKPOINT.length), rows: output.subarray(CHECKPOINT.length) };
}

function checkRows(tape, { rows }) {
  tape.rows.forEach((native, i) => {
    const value = (name) => column(rows, i, name);
    const portable = {
      status: STATUSES[value("status")] ?? value("status"),
      reason: REASONS[value("reason")] ?? value("reason"),
      hit: value("hit"),
      activated: value("activated"),
      request: value("request"),
      target: value("target"),
      state: String((BigInt(value("digest_high")) << 32n) | BigInt(value("digest_low"))),
    };
    for (const [field, actual] of Object.entries(portable)) {
      if (native[field] !== actual) {
        const { kind, tick } = native.event;
        throw new Error(`event ${i + 1} (${kind} at tick ${tick}) ${field}: native ${native[field]}, wasm ${actual}`);
      }
    }
  });
}

function checkWords(what, names, expected, actual, firstEvent = 0) {
  if (expected.length !== actual.length) {
    throw new Error(`${what}: expected ${expected.length} words, got ${actual.length}`);
  }
  const i = expected.findIndex((word, at) => word !== actual[at]);
  if (i < 0) return;
  const event = names === RESULT ? ` event ${firstEvent + Math.floor(i / names.length) + 1}` : "";
  throw new Error(`${what}:${event} ${names[i % names.length]} expected ${expected[i]}, got ${actual[i]}`);
}

// Splits short cases everywhere, and long ones at native checkpoints and a sample of busy moments.
function splitPoints(tape, { rows }) {
  const all = Array.from({ length: tape.events.length + 1 }, (_, cursor) => cursor);
  if (allCursors || all.length <= 64) return all;
  const busy = all.filter((cursor) =>
    cursor > 0 && (column(rows, cursor - 1, "held") || column(rows, cursor - 1, "pending")));
  const stride = Math.ceil(busy.length / 64);
  return [...new Set([...tape.checkpoints.keys(), ...busy.filter((_, i) => i % stride === 0)])];
}

function checkRestores(module, guest, tape, full, coverage) {
  const cursors = splitPoints(tape, full);
  for (const cursor of cursors) {
    const prefix = play(guest, tape, tape.rule, INITIAL, 0, cursor);
    const native = tape.checkpoints.get(cursor);
    if (native) checkWords(`native checkpoint ${cursor}`, CHECKPOINT, native, prefix.checkpoint);
    if (cursor > 0) {
      for (const name of ["frame", "held", "pending", "acknowledged"]) {
        const [inRow, inCheckpoint] = [column(full.rows, cursor - 1, name), prefix.checkpoint[CHECKPOINT.indexOf(name)]];
        if (inRow !== inCheckpoint) {
          throw new Error(`event ${cursor} reports ${name} ${inRow}, but its checkpoint says ${inCheckpoint}`);
        }
        if (inRow !== 0 && name in coverage && cursor < tape.events.length) coverage[name] += 1;
      }
    }
    const rest = play(new Guest(module), tape, tape.rule, prefix.checkpoint, cursor);
    const what = `restored after event ${cursor}`;
    checkWords(what, RESULT, full.rows.subarray(cursor * RESULT.length), rest.rows, cursor);
    checkWords(`${what}, final checkpoint`, CHECKPOINT, full.checkpoint, rest.checkpoint);
  }
  coverage.restores += cursors.length;
}

// The rules differ only in the command sent for B, so the native rows are the reference on both sides.
function checkRuleSwitch(module, guest, tape, full) {
  const at = tape.rows.findIndex((row) => row.activated === B && row.request !== 0);
  if (at < 0) throw new Error("no command for B to switch rules on");
  const other = 1 - tape.rule;

  const fromOther = play(guest, tape, other, INITIAL, 0, at);
  const back = play(new Guest(module), tape, tape.rule, fromOther.checkpoint, at);
  checkWords("switched to the recorded rule", RESULT, full.rows.subarray(at * RESULT.length), back.rows, at);

  const recorded = play(guest, tape, tape.rule, INITIAL, 0, at);
  const switched = play(new Guest(module), tape, other, recorded.checkpoint, at, at + 1);
  const sent = RULES[other] === "faulty" ? A : B;
  const expected = { hit: B, activated: B, request: tape.rows[at].request, target: sent, pending: sent };
  for (const [name, value] of Object.entries(expected)) {
    const actual = column(switched.rows, 0, name);
    if (actual !== value) throw new Error(`switched to ${RULES[other]}: ${name} expected ${value}, got ${actual}`);
  }
}

function checkRejections(guest, tape, full) {
  const encodeWith = (checkpoint, events) =>
    encode(tape.view, 0, INITIAL.map((word, i) => checkpoint[CHECKPOINT[i]] ?? word), events);
  const valid = encode(tape.view, tape.rule, INITIAL, tape.events);
  const patch = (index, value) => valid.with(index, value);
  const header = (name, value) => patch(HEADER.indexOf(name), value);
  const event = (name, value) => patch(EVENTS_AT + EVENT.indexOf(name), value);
  const ticks = (count) => encodeWith({}, Array(count).fill(EVENT.map(() => 0)));
  const held = { frame: 1, held: B, pointer: 1 };
  const validOutput = outputWords(tape.events.length);

  const accepted = [
    ["the largest batch", ticks(MAX_EVENTS), outputWords(MAX_EVENTS)],
    ["a held checkpoint", encodeWith(held, []), outputWords(0)],
  ];
  const rejected = [
    ["empty input", new Uint32Array(0), validOutput],
    ["partial checkpoint", valid.slice(0, EVENTS_AT - 1), validOutput],
    ["missing last word", valid.slice(0, -1), validOutput],
    ["extra last word", Uint32Array.of(...valid, 0), validOutput],
    ["short output", valid, validOutput - 1],
    ["version", header("version", VERSION + 1), validOutput],
    ["zero scale", header("scale", 0), validOutput],
    ["rule", header("rule", RULES.length), validOutput],
    ["count past the buffer", header("count", tape.events.length + 1), validOutput],
    ["count past the limit", ticks(MAX_EVENTS + 1), outputWords(MAX_EVENTS + 1)],
    ["event kind", event("kind", KINDS.length), validOutput],
    ["event boolean", event("modal", 2), validOutput],
    ["stray event field", event("target", B), validOutput],
    ["time going backwards", encodeWith({ tick: 1 }, [EVENT.map(() => 0)]), outputWords(1)],
    ["unexpected reply", encodeWith({}, [[0, codeOf(KINDS, "reply"), 0, 0, 0, 0, 0, 1, B]]), outputWords(1)],
    ["checkpoint boolean", encodeWith({ connected: 2 }, []), outputWords(0)],
    ["hold without a frame", encodeWith({ ...held, frame: 0 }, []), outputWords(0)],
    ["hold while suspended", encodeWith({ ...held, suspended: 1 }, []), outputWords(0)],
    ["pending without a request", encodeWith({ pending: B }, []), outputWords(0)],
    ["exhausted request ids", encodeWith({ issued: 0xffffffff, acknowledged: B }, []), outputWords(0)],
  ];

  const codeFor = (name, input, output) => {
    try {
      return guest.run(input, output).code;
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
  };
  for (const batch of accepted) {
    const code = codeFor(...batch);
    if (code !== 0) throw new Error(`${batch[0]} should be accepted, got code ${code}`);
  }
  const codes = rejected.map((batch) => {
    const [first, second] = [codeFor(...batch), codeFor(...batch)];
    if (first === 0) throw new Error(`bad ${batch[0]} was accepted`);
    if (first !== second) throw new Error(`bad ${batch[0]} gave code ${first}, then ${second}`);
    return `${batch[0]}=${first}`;
  });
  checkWords("valid batch after rejections", RESULT, full.rows, play(guest, tape, tape.rule, INITIAL).rows);
  return codes;
}

async function check(rend, wasm, scratch) {
  checkLoader();
  const module = admit(readFileSync(wasm));
  const guest = new Guest(module);
  const coverage = { restores: 0, held: 0, pending: 0 };
  let [cases, events, codes] = [0, 0, []];

  for (const view of VIEWS) {
    for (const sample of SAMPLES) {
      try {
        const tape = await record(rend, sample, view, join(scratch, `${cases}.rendcase`));
        const full = play(guest, tape, tape.rule, INITIAL);
        checkRows(tape, full);
        checkRestores(module, guest, tape, full, coverage);
        if (sample === "wrong-target") checkRuleSwitch(module, guest, tape, full);
        if (sample === "matching" && view === VIEWS[0]) codes = checkRejections(guest, tape, full);
        cases += 1;
        events += tape.events.length;
      } catch (error) {
        throw new Error(`${sample} (${view.name}): ${error.message}`, { cause: error });
      }
    }
  }
  for (const [name, count] of Object.entries(coverage)) {
    if (count === 0) throw new Error(`no ${name} state was restored, so the samples no longer cover it`);
  }
  console.log(`rejected ${codes.length} bad batches: ${codes.join(", ")}`);
  console.log(`ok: ${cases} cases and ${events} events match native, ${coverage.restores} restores ` +
    `(${coverage.held} held, ${coverage.pending} pending)`);
}

const [rend, wasm, option, ...rest] = process.argv.slice(2);
const allCursors = option === "--all-cursors";
if (!rend || !wasm || (option && !allCursors) || rest.length || Number(process.versions.node.split(".")[0]) < 20) {
  console.error("usage: node tools/check-wasm.mjs <rend> <targets.wasm> [--all-cursors] (Node 20 or newer)");
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), "rend-wasm-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => process.exit(128 + constants.signals[signal]));
}
try {
  await check(resolve(rend), wasm, scratch);
} catch (error) {
  console.error(`check-wasm: ${error.message}`);
  process.exitCode = 1;
}
