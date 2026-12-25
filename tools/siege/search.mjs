// Plays, searches and replays the siege from a terminal. play.c runs the Blood game. This file picks
// what to try, ranks what came back and keeps the case files.
//
//   playtest [--seed N] [--ticks N] [--agent | --cast TICK:SPELL:X:Y]... [--save FILE]
//   search   [--seed N] [--at N] [--ticks N] [--trials N] [--jobs N] [--cast ...]... [--save FILE]
//   sweep    [--seed N] [--trials N] [--ticks N] [--jobs N] [--agent | --orders FILE] [--save FILE]
//   replay   FILE
//
// Each prints one line of JSON with `ok`. Exit status: 0 done, 1 a recording played differently,
// 2 the request or the file cannot be used. `--json` is accepted and changes nothing.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { roster } from "./rosters.mjs";

const caseVersion = legion => roster(legion).version;
const spells = ["rally", "fire", "frost"]; // actions 1, 2 and 3
export const verdicts = ["fighting", "held", "breached"];
const scores = ["verdict", "tick", "gate", "kills", "losses"];
const maxWord = 0xffffffff;
const duration = 3600;
const stage = { width: 1536, height: 864 };
const field = { left: 180, top: 144, right: 1510, bottom: 714 };
// Guards stop advancing here (CLASS_HOLDS in battle.blood), so trials rally no further right.
const guardsHold = 760;
// Trials aim and wait in these steps, so that no two differ by a hair.
const aimStep = 10;
const waitStep = 5;

export class Refusal extends Error {
  constructor(message, status = 2) {
    super(message);
    this.status = status;
  }
}

// The native helper. The protocol is at the top of play.c.

function run(exe, args, scripts) {
  const child = spawnSync(exe, args.map(String), { input: scripts.join("\n"), encoding: "utf8", maxBuffer: 2 ** 28 });
  if (child.status === 0 && !child.error) return child.stdout.trimEnd().split("\n");
  throw new Refusal(child.stderr?.trim() || child.error?.message || `${exe} stopped with ${child.signal ?? child.status}`);
}

const encode = (casts) =>
  [casts.length, ...casts.map((c) => `${c.tick} ${spells.indexOf(c.action) + 1} ${c.x} ${c.y}`)].join(" ");

function decode(line) {
  const words = line.split(" ");
  const [casts, tick, phase, gate, kills, losses, ...cooldowns] = words.slice(0, 9).map(Number);
  return { casts, tick, verdict: verdicts[phase], gate, kills, losses, cooldowns, field: words[9], digest: words[10] };
}

const play = (exe, seed, ticks, casts) => decode(run(exe, ["play", seed, ticks], [encode(casts)])[0]);

// The game's own commander plays. Returns the orders it gave, which replay without it.
function autopilot(exe, seed, ticks) {
  const [summary, ...orders] = run(exe, ["agent", seed, ticks], []);
  const outcome = decode(summary);
  const casts = orders.map((order) => {
    const [tick, spell, x, y] = order.split(" ").map(Number);
    return { tick, action: spells[spell - 1], x, y };
  });
  checkCasts(casts, outcome.tick);
  if (casts.length !== outcome.casts) throw new Refusal("Incomplete agent log", 1);
  return { casts, outcome };
}

// Reads the helper's last line, which times its threads alone. `ticks` were really played.
function timed(line, trials) {
  const [jobs, ticks, nanoseconds, cpu] = line.split(" ").map(Number);
  const seconds = nanoseconds / 1e9;
  return {
    jobs, ticks, ms: Number((seconds * 1000).toFixed(3)), cpuMs: Number((cpu / 1e6).toFixed(3)),
    realtime: Number((ticks / 60 / seconds).toFixed(1)),
    trialsPerSecond: Number((trials / seconds).toFixed(1)), ticksPerSecond: Math.round(ticks / seconds),
  };
}

const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from?.[key]]));

// Requests.

function whole(value, name, min, max) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (Number.isInteger(number) && number >= min && number <= max) return number;
  throw new Refusal(`${name} must be a whole number from ${min} to ${max}, not ${JSON.stringify(value)}`);
}

function checkCasts(casts, lastTick) {
  let before = 0;
  casts.forEach((cast, i) => {
    const name = `cast ${i + 1}`;
    if (!spells.includes(cast?.action)) throw new Refusal(`${name}: the spell must be rally, fire or frost`);
    whole(cast.tick, `${name}: tick`, 0, lastTick);
    whole(cast.x, `${name}: x`, 0, stage.width - 1);
    whole(cast.y, `${name}: y`, 0, stage.height - 1);
    if (cast.tick < before) throw new Refusal(`${name}: casts must be in order of tick`);
    before = cast.tick;
  });
  return casts;
}

function parseCast(text) {
  const [, tick, action, x, y] = /^(\d+):([a-z]+):(\d+):(\d+)$/.exec(text) ?? [];
  if (!action) throw new Refusal(`--cast must look like 60:fire:790:420, not ${JSON.stringify(text)}`);
  return { tick: Number(tick), action, x: Number(x), y: Number(y) };
}

function options(args, defaults, extra = {}) {
  const names = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, { type: "string", default: String(value) }]));
  const { values } = parseArgs({
    args,
    options: { ...names, ...extra, cast: { type: "string", multiple: true, default: [] }, save: { type: "string" }, json: { type: "boolean" } },
  });
  // Look before a long search. The write itself also refuses to replace a file.
  if (values.save !== undefined && existsSync(values.save)) refuseOverwrite(values.save);
  return { ...values, casts: values.cast.map(parseCast) };
}

// Case files.

function refuseOverwrite(path) {
  throw new Refusal(`${path} already exists. Choose a new name.`);
}

// The checksum covers what a digest cannot see, such as ticks after the end.
function seal({ version, seed, ticks, casts, expect, digest }) {
  const body = {
    version, seed, ticks,
    casts: casts.map((cast) => pick(cast, ["tick", "action", "x", "y"])),
    expect: pick(expect, scores), digest,
  };
  return { ...body, checksum: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
}

function save(path, seed, ticks, casts, outcome, legion) {
  if (path === undefined) return {};
  try {
    writeFileSync(path, `${JSON.stringify(seal({ version: caseVersion(legion), seed, ticks, casts, expect: outcome, digest: outcome.digest }), null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") refuseOverwrite(path);
    throw error;
  }
  return { saved: path };
}

// A warm session runs the portable game. Publish its orders only if a fresh native run agrees.
export function saveSession(exe, path, seed, ticks, casts, state) {
  if (typeof path !== "string" || !path) throw new Refusal("save needs a path");
  const child = spawnSync(exe, ["snapshot", String(seed), String(ticks)], {
    input: encode(checkCasts(casts, ticks)), maxBuffer: state.byteLength + 1024,
  });
  if (child.status !== 0) throw new Refusal(child.stderr?.toString().trim() || child.error?.message || "native replay failed");
  const end = child.stdout.indexOf(10);
  const bytes = Buffer.from(state.buffer, state.byteOffset, state.byteLength);
  if (end < 0 || !child.stdout.subarray(end + 1).equals(bytes))
    throw new Refusal("the session and its native replay disagree", 1);
  const outcome = decode(child.stdout.toString("ascii", 0, end));
  return { ...save(path, seed, ticks, casts, outcome, state[0] === 3 ? "grand" : state[0] === 2), digest: outcome.digest };
}

export function load(path, legion) {
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Refusal(`${path} cannot be read as a case: ${error.message}`);
  }
  if (file?.version !== caseVersion(legion))
    throw new Refusal(`${path} has case version ${JSON.stringify(file?.version)}. Expected version ${caseVersion(legion)}. The original siege uses version 1, Legions uses version 2 and Grand Siege uses version 3.`);
  if (!Array.isArray(file.casts)) throw new Refusal(`${path} has no list of casts`);
  // A file holds numbers. Only the command line may spell them as text.
  if ([file.seed, file.ticks, ...file.casts.flatMap((c) => [c?.tick, c?.x, c?.y])].some((n) => typeof n !== "number"))
    throw new Refusal(`${path}: seed, ticks and every cast's tick, x and y must be numbers`);
  whole(file.seed, "seed", 0, maxWord);
  whole(file.ticks, "ticks", 0, duration);
  checkCasts(file.casts, file.ticks);
  if (!isDeepStrictEqual(file, seal(file)))
    throw new Refusal(`${path} was edited or damaged: its fields do not match its checksum`);
  return file;
}

// The commands.

function playtest(exe, args, legion) {
  const given = options(args, { seed: 1234, ticks: duration }, { agent: { type: "boolean" } });
  const seed = whole(given.seed, "--seed", 0, maxWord);
  const ticks = whole(given.ticks, "--ticks", 0, duration);
  const orders = checkCasts(given.casts, ticks);
  if (given.agent && orders.length) throw new Refusal("Use --agent or explicit --cast orders");
  const { casts, outcome } = given.agent
    ? autopilot(exe, seed, ticks)
    : { casts: orders, outcome: play(exe, seed, ticks, orders) };
  return { seed, ticks, casts, ...pick(outcome, scores), digest: outcome.digest, ...save(given.save, seed, ticks, casts, outcome, legion) };
}

function replay(exe, args, legion) {
  const { positionals } = parseArgs({ args, options: { json: { type: "boolean" } }, allowPositionals: true });
  if (positionals.length !== 1) throw new Refusal("replay takes one case file");
  const file = load(positionals[0], legion);
  return verifyCase(positionals[0], file, play(exe, file.seed, file.ticks, file.casts));
}

export function verifyCase(path, { seed, ticks, casts, expect, digest }, outcome) {
  const changed = scores.filter((name) => outcome[name] !== expect[name]).map((name) => `${name} was ${expect[name]}, now ${outcome[name]}`);
  if (outcome.digest !== digest) changed.push(`digest was ${digest}, now ${outcome.digest}`);
  if (changed.length) throw new Refusal(`${path} played differently. The game may have changed: ${changed.join("; ")}`, 1);
  return { file: path, seed, ticks, casts, ...pick(outcome, scores), digest };
}

// The players take a bounded sequence of little-endian words. Replay the sealed case first so an
// obsolete result, an impossible command or a damaged file never turns into a plausible-looking show.
export function recording(exe, file, legion = false) {
  return encodeTape(replay(exe, ["--", file], legion), legion);
}

export function drillTape(exe, file) {
  const game = replay(exe, ["--", file], true);
  if (game.verdict !== "fighting") throw new Refusal("A drill needs an unfinished Legions recording. Save a playtest before the siege ends.");
  return encodeTape(game, true);
}

function encodeTape({ seed, tick, casts }, legion) {
  if (casts.length > 45) throw new Refusal("Too many casts for this player");
  const words = [caseVersion(legion), seed, tick];
  for (const order of casts) {
    const action = 1 + spells.indexOf(order.action);
    words.push(order.tick + action * 65536, order.x + order.y * 65536);
  }
  const tape = Buffer.alloc(words.length * 4);
  words.forEach((value, i) => tape.writeUInt32LE(value, i * 4));
  return tape;
}

function search(exe, args, legion) {
  const given = options(args, { seed: 1234, at: 600, ticks: 300, trials: 1000, jobs: availableParallelism() });
  const seed = whole(given.seed, "--seed", 0, maxWord);
  const at = whole(given.at, "--at", 0, duration - 1);
  const ticks = whole(given.ticks, "--ticks", 1, duration - at);
  const requested = whole(given.trials, "--trials", 1, 100_000);
  const jobs = whole(given.jobs, "--jobs", 1, 1024);
  if (given.casts.length && at === 0) throw new Refusal("--cast comes before --at, and nothing comes before tick 0");
  const prefix = checkCasts(given.casts, at - 1);
  const start = play(exe, seed, at, prefix);
  if (start.verdict !== "fighting") throw new Refusal(`the siege ended at tick ${start.tick}, so nothing can branch from tick ${at}`);

  // The helper wants the script that does nothing last. Here it becomes trial 0.
  const trials = scripts(exe, seed, at, at + ticks, start.cooldowns, requested);
  const lines = run(exe, ["search", seed, at, ticks, jobs], [encode(prefix), trials.length + 1, ...trials.map(encode), encode([])]);
  const timing = timed(lines.pop(), trials.length);
  const [forked, ...results] = lines.map(decode);
  if (forked.digest !== start.digest || results.length !== trials.length + 1) throw new Refusal("the search did not start where the siege did", 1);
  const idle = results.pop();
  // A siege can fall before the last casts. Keep the ones that happened.
  const branches = results.map((outcome, i) => ({ trial: i + 1, casts: trials[i].slice(0, outcome.casts), outcome }));

  // If both gates fell, give the defenders credit for holding longer. A stable sort keeps
  // the no-cast baseline ahead of an equally good spell and preserves trial order on ties.
  const order = (a, b) => b.gate - a.gate || b.tick - a.tick || b.kills - a.kills || a.losses - b.losses;
  const ranked = [{ trial: 0, casts: [], outcome: idle }, ...branches].sort((a, b) => order(a.outcome, b.outcome));
  const best = ranked[0];
  const casts = [...prefix, ...best.casts];
  const proof = play(exe, seed, at + ticks, casts);
  if (proof.digest !== best.outcome.digest) throw new Refusal("the best branch did not replay from the start", 1);

  const result = ({ digest, field: fighters, ...rest }) => JSON.stringify([pick(rest, scores), fighters]);
  const show = ({ trial, casts, outcome }) => ({
    trial, casts, ...pick(outcome, scores),
    gain: { gate: outcome.gate - idle.gate, kills: outcome.kills - idle.kills, losses: outcome.losses - idle.losses },
  });
  return {
    seed, at, ticks, prefix,
    trials: {
      requested, ran: trials.length,
      distinctOutcomes: new Set(results.map(result)).size,
      sameAsBaseline: results.filter((outcome) => result(outcome) === result(idle)).length,
      beatBaseline: results.filter((outcome) => order(outcome, idle) < 0).length,
    },
    // Times the threads alone, baseline included. `ticks` were really played: trials share the wait
    // before their first cast, so it is less than trials times --ticks.
    timing,
    start: pick(start, scores), baseline: pick(idle, scores),
    best: show(best), top: ranked.slice(0, 5).map(show),
    digest: proof.digest, ...save(given.save, seed, at + ticks, casts, proof, legion),
  };
}

// The first of equals stays, so ties go to the lower seed.
function worse(a, b) {
  const breached = a.verdict === "breached";
  if (breached !== (b.verdict === "breached")) return breached;
  if (a.gate !== b.gate) return a.gate < b.gate;
  if (breached && a.tick !== b.tick) return a.tick < b.tick;
  if (a.losses !== b.losses) return a.losses > b.losses;
  return a.kills < b.kills;
}

function sweep(exe, args, legion) {
  const given = options(args, { seed: 1234, trials: 100, ticks: duration, jobs: availableParallelism() },
    { agent: { type: "boolean" }, orders: { type: "string" } });
  if (given.casts.length) throw new Refusal("sweep accepts --agent or --orders FILE. Give individual casts to playtest");
  if (given.agent && given.orders !== undefined) throw new Refusal("Choose either --agent or --orders FILE");
  const seed = whole(given.seed, "--seed", 0, maxWord);
  // The last seed must still fit in a word.
  const trials = whole(given.trials, "--trials", 1, Math.min(100_000, maxWord - seed + 1));
  const ticks = whole(given.ticks, "--ticks", 1, duration);
  const jobs = whole(given.jobs, "--jobs", 1, 1024);
  const agent = Boolean(given.agent);

  // Prove the recording first. Then only its orders due by `ticks` go to the other seeds.
  const source = given.orders === undefined ? undefined : replay(exe, ["--", given.orders], legion);
  const orders = source?.casts.filter((cast) => cast.tick <= ticks) ?? [];
  const lines = source
    ? run(exe, ["orders", seed, trials, ticks, jobs], [encode(orders)])
    : run(exe, ["sweep", seed, trials, ticks, jobs, Number(agent)], []);
  const timing = timed(lines.pop(), trials);
  if (lines.length !== trials) throw new Refusal("the sweep did not play every seed", 1);
  // Reduce in seed order. Keep one scorecard, plus gate health for the median.
  const gates = new Uint32Array(trials);
  const outcomes = Object.fromEntries(verdicts.map((name) => [name, 0]));
  let worst;
  for (const [i, line] of lines.entries()) {
    const game = decode(line);
    outcomes[game.verdict]++;
    gates[i] = game.gate;
    if (!worst || worse(game, worst)) worst = { ...game, seed: seed + i };
  }
  gates.sort();

  let saved;
  if (given.save !== undefined) {
    // The sweep keeps no agent orders, so play this seed again for them. A script keeps the casts made
    // before the siege ended. Either way, prove that they lead to the same end.
    const casts = agent ? autopilot(exe, worst.seed, ticks).casts : orders.slice(0, worst.casts);
    const proof = play(exe, worst.seed, ticks, casts);
    if (proof.digest !== worst.digest) throw new Refusal(`seed ${worst.seed} did not replay as it did in the sweep`, 1);
    saved = save(given.save, worst.seed, ticks, casts, proof, legion);
  }
  return {
    seed, lastSeed: seed + trials - 1, trials, ticks, agent,
    ...(source && { orders: { ...pick(source, ["file", "seed", "digest"]), casts: orders.length } }), outcomes,
    gate: { min: gates[0], median: (gates[(trials - 1) >> 1] + gates[trials >> 1]) / 2, max: gates[trials - 1] },
    worst: { seed: worst.seed, ...pick(worst, scores), digest: worst.digest },
    // Covers every outcome in order of seed, so --jobs cannot change it.
    checksum: createHash("sha256").update(lines.join("\n")).digest("hex"),
    timing, ...saved,
  };
}

// Different legal spell scripts for one window, in order of their first cast. Returns fewer than
// `limit` when a short window or long cooldowns leave few choices.
function scripts(exe, seed, from, end, cooldowns, limit) {
  // Casting everything at tick 0 reads each spell's full cooldown from the game.
  const waits = play(exe, seed, 0, spells.map((action) => ({ tick: 0, action, x: 768, y: 432 }))).cooldowns;
  const dice = roller(seed, from);
  const steps = (low, high, step) => low + dice(Math.ceil((high - low) / step)) * step;
  const found = new Map();
  for (let tries = 0; found.size < limit && tries < limit * 20; ++tries) {
    const casts = spells.flatMap((action, k) => {
      const list = [];
      for (let ready = from + cooldowns[k]; ready < end && dice(4); ready = list.at(-1).tick + waits[k])
        list.push({
          tick: steps(ready, end, waitStep), action,
          x: steps(field.left, action === "rally" ? guardsHold : field.right, aimStep), y: steps(field.top, field.bottom, aimStep),
        });
      return list;
    });
    casts.sort((a, b) => a.tick - b.tick);
    if (casts.length) found.set(encode(casts), casts);
  }
  return [...found.values()].sort((a, b) => a[0].tick - b[0].tick);
}

// Mulberry32, so a search repeats exactly. Returns a whole number below `n`.
function roller(seed, stream) {
  let state = (seed ^ Math.imul(stream + 1, 0x9e3779b1)) >>> 0;
  return (n) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
}

const commands = { playtest, search, sweep, replay };

// Prints one JSON result and resolves to the exit status. `exe` is the absolute path to play.c's build.
export async function runAgent(exe, args, legion = false) {
  const [mode, ...rest] = args;
  try {
    if (!Object.hasOwn(commands, mode ?? "")) throw new Refusal("choose playtest, search, sweep or replay");
    console.log(JSON.stringify({ ok: true, mode, ...(legion && { fighters: roster(legion).count }), ...commands[mode](exe, rest, legion) }));
    return 0;
  } catch (error) {
    console.log(JSON.stringify({ ok: false, mode, message: error.message }));
    return error.status ?? 2;
  }
}
