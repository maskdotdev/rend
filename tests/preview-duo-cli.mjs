// Runs the two-player options and commands of the preview CLI against a fake service.
// Usage: node --test tests/preview-duo-cli.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const TOKEN = "fake-secret-token";
const both = ["native", "web"];

// Reports the options it was started with. It builds and draws nothing.
const FAKE_SERVICE = `
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const options = JSON.parse(process.argv[2]);
const session = ".rend/preview/session.json";
const server = createServer(async (request, response) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  response.end(JSON.stringify(status()));
  if (JSON.parse(text).op === "stop") {
    server.close();
    rmSync(session);
  }
});
let url;
const status = () => ({
  ok: true, url, token: "${TOKEN}", ...options, options, revision: "r" + process.pid, error: null,
  clients: options.targets.map((name) => ({ name, paused: options.paused })),
});
server.listen(options.port, "127.0.0.1", () => {
  url = "http://127.0.0.1:" + server.address().port;
  writeFileSync(session, JSON.stringify({ pid: process.pid, url, token: "${TOKEN}" }));
  process.send(status());
});
`;

// Shows the body that the CLI hands to play.mjs, which has its own tests.
const FAKE_PLAY = `
export async function play(body, call) {
  await call(body);
  const actions = body.keys.map((key) => ({ key, ms: 5, clients: [] }));
  return { ok: true, targets: ["native", "web"], actions, encounters: [], setupMs: 1, ms: 9 };
}
`;

// Records the deadline of each request.
const RECORD_LIMITS = `
import { appendFileSync } from "node:fs";
const timeout = AbortSignal.timeout;
AbortSignal.timeout = (ms) => {
  appendFileSync(new URL("limits", import.meta.url), ms + "\\n");
  return timeout.call(AbortSignal, ms);
};
`;

let root;
let mock;

before(() => {
  mkdirSync(join(project, ".rend"), { recursive: true });
  root = mkdtempSync(join(project, ".rend/preview-duo-test-"));
  mkdirSync(join(root, "tools/preview"), { recursive: true });
  mkdirSync(join(root, ".rend/preview"), { recursive: true });
  copyFileSync(join(project, "tools/preview/cli.mjs"), join(root, "tools/preview/cli.mjs"));
  writeFileSync(join(root, "tools/preview/serve.mjs"), FAKE_SERVICE);
  writeFileSync(join(root, "tools/preview/play.mjs"), FAKE_PLAY);
  writeFileSync(join(root, "record.mjs"), RECORD_LIMITS);
});

afterEach(async () => {
  if (mock) {
    mock.close();
    mock = undefined;
    rmSync(join(root, ".rend/preview/session.json"));
  } else {
    await rend("dev", "--stop");
  }
  rmSync(join(root, "limits"), { force: true });
});

after(() => rmSync(root, { recursive: true, force: true }));

function rend(...args) {
  return new Promise((resolve, reject) => {
    const preload = pathToFileURL(join(root, "record.mjs")).href;
    // Nothing is on PATH, so no browser can start.
    const child = spawn(process.execPath, ["--import", preload, join(root, "tools/preview/cli.mjs"), ...args], {
      env: { PATH: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if ((out + err).includes(TOKEN)) reject(new Error("The token was printed"));
      resolve({ code, out, err });
    });
  });
}

async function dev(...args) {
  const { code, out, err } = await rend("dev", "--no-open", "--json", ...args);
  assert.equal(code, 0, err);
  return JSON.parse(out);
}

// Serves one fixed reply in this process and returns the requests it receives.
async function serve(reply) {
  const requests = [];
  mock?.close();
  mock = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    requests.push(JSON.parse(text));
    response.end(JSON.stringify(reply));
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${mock.address().port}`;
  writeFileSync(join(root, ".rend/preview/session.json"), JSON.stringify({ pid: 1, url, token: TOKEN }));
  return requests;
}

const worlds = (fields) => ({
  ok: true,
  worlds: { active: "original", checkpoint: null, original: { id: "w1" }, branch: null, ...fields },
  ms: 1200,
});

// What the service must confirm before branch and return succeed.
const proven = { matched: true, originalUnchanged: true, prefixMatched: true };

// A seat's Motes on the ground and in the bag, then its bolas.
const seat = ([ground, bag, bolas]) => ({ ground, bag, bolas, kills: 1, characterId: "private-character" });

// A world as the service describes it, with extra fields that the text must leave out.
const stored = (id, phase, receipts, owner, native, web) => ({
  id, phase, receipts, owner, digest: "private-digest", hp: 7, seats: { native: seat(native), web: seat(web) },
});

test("--duo implies fractara and reaches the service, and solo options are unchanged", async () => {
  const started = await dev("--duo");
  assert.deepEqual(started.options, { game: "fractara", targets: both, paused: false, port: 0, duo: true });
  assert.equal(started.duo, true);
  assert.match((await rend("live", "status")).out, /^Players +2 in one world$/m);
  const text = await rend("dev", "--no-open");
  assert.match(text.out, /\.\/rend live play T native:B web:A/);

  const solo = await dev("--game", "fractara", "--restart");
  assert.deepEqual(solo.options, { game: "fractara", targets: both, paused: false, port: 0 });
  assert.doesNotMatch((await rend("live", "status")).out, /Players/);
  assert.doesNotMatch((await rend("dev", "--no-open")).out, /native:B/);

  const again = await dev("--game", "fractara", "--duo", "--restart", "--targets", "web,native");
  assert.deepEqual(again.options, { game: "fractara", targets: ["web", "native"], paused: false, port: 0, duo: true });
});

test("--duo never joins a solo preview, and an explicit solo game never joins a duo", async () => {
  for (const game of ["wispwake", "fractara"]) {
    const solo = await dev("--game", game, "--restart");
    const refused = await rend("dev", "--duo");
    assert.equal(refused.code, 1);
    assert.match(refused.err, new RegExp(`A ${game} preview is already running[^]*run \\./rend dev --duo --restart`));
    assert.equal((await dev()).revision, solo.revision);
  }

  const duo = await dev("--duo", "--restart");
  const refused = await rend("dev", "--game", "fractara");
  assert.equal(refused.code, 1);
  assert.match(refused.err, /A two-player fractara preview is already running[^]*run \.\/rend dev --game fractara --restart/);
  assert.equal((await dev("--duo")).revision, duo.revision);
});

test("without --game a running duo is reused and restarted as a duo", async () => {
  const first = await dev("--duo");
  assert.equal((await dev()).revision, first.revision);
  assert.equal((await dev("--targets", "web")).revision, first.revision);

  // One seat cannot restart the pair, and the running pair survives the attempt.
  const refused = await rend("dev", "--restart", "--targets", "web");
  assert.equal(refused.code, 2);
  assert.match(refused.err, /exactly native and web.*--game fractara without --duo/);
  assert.equal((await dev()).revision, first.revision);

  const second = await dev("--restart");
  assert.notEqual(second.revision, first.revision);
  assert.equal(second.options.duo, true);
});

test("invalid two-player usage exits 2 without contacting the service", async () => {
  const requests = await serve({ ok: true });
  const cases = [
    ["dev", "--duo", "--game", "wispwake"], ["dev", "--duo", "--targets", "web"], ["dev", "--duo", "--targets", "native"],
    ["dev", "--duo", "--targets", "native,web,ios"], ["dev", "--duo", "--stop"], ["dev", "--duo=yes"],
    ["live", "play", "native:"], ["live", "play", ":B"], ["live", "play", "Native:B"], ["live", "play", "ios:B"],
    ["live", "play", "all:B"], ["live", "play", "web:web:B"], ["live", "play", "web:BB"], ["live", "play", "web:R"],
    ["live", "play", "T", "web:A", "--target", "web"], ["live", "play", "native:B", "--target", "all"],
    ["live", "key", "web:B"], ["live", "retry", "a.rendcase", "--change", "1:web:B"],
    ["live", "checkpoint", "one"], ["live", "branch", "--target", "web"], ["live", "return", "--tick", "1"],
    ["live", "worlds", "--fresh"],
  ];
  for (const args of cases) {
    const { code, out, err } = await rend(...args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(out, "");
    assert.match(err, /^rend: .+\nRun \.\/rend (dev|live) --help for usage\.\n$/, args.join(" "));
  }
  assert.match((await rend("live", "play", "ios:B")).err, /native: or web: only, not 'ios:B'/);
  assert.match((await rend("live", "play", "web:r")).err, /Use \.\/rend live reset /);
  assert.equal(requests.length, 0);
});

test("play normalizes keys and keeps their player", async () => {
  const requests = await serve({ ok: true });
  const { code, out, err } = await rend("live", "play", "t", "native:b", "web:ESC", "web:enter", "Esc", "--save");
  assert.equal(code, 0, err);
  const keys = ["T", "native:B", "web:Esc", "web:Enter", "Esc"];
  assert.deepEqual(requests, [{ op: "play", target: "all", keys, fresh: false, save: true }]);
  // The times line up below each other.
  const columns = out.split("\n").slice(1, 1 + keys.length).map((line) => line.indexOf("5 ms"));
  assert.equal(new Set(columns).size, 1, out);

  await rend("live", "play", "t", "--target", "web");
  assert.deepEqual(requests[1], { op: "play", target: "web", keys: ["T"], fresh: false, save: false });
});

test("world commands send only their name and wait long enough", async () => {
  const requests = await serve({ ...worlds(proven), extra: "kept" });
  for (const op of ["checkpoint", "branch", "return", "worlds"]) {
    const { code, out, err } = await rend("live", op, "--json");
    assert.equal(code, 0, err);
    assert.deepEqual(JSON.parse(out), { ...worlds(proven), extra: "kept" });
    assert.deepEqual(requests.pop(), { op, target: "all" });
  }
  await rend("live", "encounter");
  assert.deepEqual(readFileSync(join(root, "limits"), "utf8").trim().split("\n"), [
    "240000", "240000", "240000", "240000", "30000",
  ]);
});

test("world commands print where both clients are and what to do next", async () => {
  const checkpoint = { id: "c1", phase: "stunned" };
  const branch = { id: "w2" };
  const cases = [
    ["worlds", {}, ["Original    w1  live", "Branch      none", "Checkpoint  none",
      "Save a checkpoint with ./rend live checkpoint"]],
    ["checkpoint", { checkpoint }, ["Checkpoint saved in 1200 ms.", "Original    w1  live", "Branch      none",
      "Checkpoint  c1  phase stunned", "Try another outcome with ./rend live branch"]],
    ["branch", { checkpoint, branch, active: "branch", ...proven }, [
      "Both clients moved to a new branch in 1200 ms.", "Original    w1  unchanged", "Branch      w2  live  records match",
      "  restore matched the checkpoint", "Checkpoint  c1  phase stunned", "Go back with ./rend live return"]],
    ["return", { checkpoint, branch, matched: false, originalUnchanged: true }, [
      "Both clients returned to the original world in 1200 ms.", "Original    w1  live  unchanged",
      "Branch      w2  records differ", "Checkpoint  c1  phase stunned", "Try another outcome with ./rend live branch"]],
  ];
  for (const [op, fields, lines] of cases) {
    await serve(worlds(fields));
    const { code, out, err } = await rend("live", op);
    assert.equal(code, 0, err);
    assert.deepEqual(out.trimEnd().split("\n"), lines);
  }
});

test("worlds shows what each world stored, and diverged worlds still succeed", async () => {
  const reply = worlds({
    active: "branch", matched: false, originalUnchanged: true, prefixMatched: true, standby: "ready",
    original: stored("w1", "collected", 9, "web", [0, 0, 4], [0, 24, 5]),
    branch: stored("w2", "dropped", 1, "native", [26, 0, 4], [0, 0, 5]),
    checkpoint: stored("c1", "stunned", 2, null, [0, 0, 4], [0, 0, 5]),
  });
  await serve(reply);
  const { code, out, err } = await rend("live", "worlds");
  assert.equal(code, 0, err);
  assert.equal(err, "");
  assert.deepEqual(out.trimEnd().split("\n"), [
    "Original    w1  unchanged",
    "  phase collected  9 receipts  owner Briar",
    "  Rowan ground 0 bag 0 bolas 4   Briar ground 0 bag 24 bolas 5",
    "Branch      w2  live  records differ",
    "  restore matched the checkpoint",
    "  phase dropped  1 receipt  owner Rowan",
    "  Rowan ground 26 bag 0 bolas 4   Briar ground 0 bag 0 bolas 5",
    "Checkpoint  c1  phase stunned",
    "  2 receipts  owner none",
    "  Rowan ground 0 bag 0 bolas 4   Briar ground 0 bag 0 bolas 5",
    "Standby     ready",
    "Go back with ./rend live return",
  ]);
  const json = await rend("live", "worlds", "--json");
  assert.equal(json.code, 0, json.err);
  assert.deepEqual(JSON.parse(json.out), reply);
});

test("the next command accounts for server time and a hot reload on a branch", async () => {
  const checkpoint = { id: "cut", phase: "stunned", stunUntil: Date.now() + 60_000 };
  await serve(worlds({ checkpoint }));
  assert.match((await rend("live", "worlds")).out, /live branch before the stun ends/);
  await serve(worlds({ checkpoint: { ...checkpoint, stunUntil: 1 } }));
  assert.match((await rend("live", "worlds")).out, /saved stun expired.*live checkpoint/);
  const note = "Restored both frames, then reloaded.";
  await serve({ ...worlds({ checkpoint, originalUnchanged: true }), checkpointNeedsUpdate: true, note });
  const reply = await rend("live", "return");
  assert.ok(reply.out.includes(note));
  assert.match(reply.out, /build changed.*live checkpoint/);
});

test("a partial world record never looks complete", async () => {
  const cases = [
    [{ original: { id: "w1", seats: { native: { bag: 3 } } }, standby: "private" }, [
      "Original    w1  live", "  Rowan ground ? bag 3 bolas ?   Briar ground ? bag ? bolas ?", "Branch      none"]],
    [{ branch: { id: "w2", owner: "private" }, prefixMatched: false, matched: false }, [
      "Original    w1  live", "Branch      w2  records differ", "  restore did NOT match the checkpoint", "  owner unknown"]],
    [{ branch: { id: "w2" }, prefixMatched: true }, [
      "Original    w1  live", "Branch      w2", "  restore matched the checkpoint"]],
    // After a return the service still reports the restore, but no branch.
    [{ prefixMatched: true }, ["Original    w1  live", "Branch      none"]],
  ];
  for (const [fields, lines] of cases) {
    await serve(worlds(fields));
    const { code, out, err } = await rend("live", "worlds");
    assert.equal(code, 0, err);
    assert.deepEqual(out.trimEnd().split("\n"), [
      ...lines, "Checkpoint  none", "Save a checkpoint with ./rend live checkpoint"]);
  }
});

test("a failed or missing record check exits 1 and keeps the reply", async () => {
  const cases = [
    ["branch", proven, null],
    ["branch", {}, "matched is missing, originalUnchanged is missing, prefixMatched is missing"],
    ["return", { originalUnchanged: true }, null],
    ["return", { originalUnchanged: true, matched: false }, null],
    ["return", { matched: true, prefixMatched: true }, "originalUnchanged is missing"],
    ["return", { ...proven, originalUnchanged: false }, "originalUnchanged is false"],
    ["checkpoint", {}, null],
    ["worlds", { matched: false, originalUnchanged: false }, null],
  ];
  for (const field of Object.keys(proven)) {
    const { [field]: _, ...others } = proven;
    cases.push(["branch", others, `${field} is missing`]);
    cases.push(["branch", { ...proven, [field]: false }, `${field} is false`]);
  }
  for (const [op, fields, problem] of cases) {
    await serve(worlds(fields));
    const { code, out, err } = await rend("live", op, "--json");
    assert.equal(code, problem ? 1 : 0, `${op} ${JSON.stringify(fields)}`);
    assert.equal(err, problem ? `rend: ${op} failed its record check: ${problem}\n` : "");
    assert.deepEqual(JSON.parse(out), worlds(fields));
  }
  await serve({ ...worlds(), ok: false, error: "Save a checkpoint first" });
  const refused = await rend("live", "branch", "--json");
  assert.equal(refused.code, 1);
  assert.equal(refused.err, "rend: Save a checkpoint first\n");
  assert.deepEqual(JSON.parse(refused.out), { ...worlds(), ok: false, error: "Save a checkpoint first" });
});

test("missing reply fields do not break the text", async () => {
  await serve({ ok: true });
  const status = await rend("live", "status");
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, /Targets +unknown\nRevision unknown\nNo client is connected yet/);
  for (const reply of [{ ok: true }, { ok: true, worlds: null }, { ok: true, worlds: {} }]) {
    await serve(reply);
    const { code, out, err } = await rend("live", "branch");
    assert.equal(code, 1, err);
    assert.match(out, /^Both clients moved to a new branch\.\nOriginal +unknown\nBranch +unknown\nCheckpoint +unknown\n$/);
  }
});

test("help covers two players", async () => {
  assert.match((await rend("dev", "--help")).out, /^ {2}--duo .*two players/m);
  const { out } = await rend("live", "--help");
  for (const op of ["checkpoint", "branch", "return", "worlds"]) assert.match(out, new RegExp(`^  ${op} +\\S`, "m"));
  assert.match(out, /\.\/rend live play T native:B web:A web:P --save --json/);
});
