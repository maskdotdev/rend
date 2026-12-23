// Runs the Fractara options and commands of the preview CLI against a fake service.
// Usage: node --test tests/preview-encounter-cli.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { IDLE, translate } from "../tools/preview/actions.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const TOKEN = "fake-secret-token";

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
  ok: true, url, ...options, options, revision: "r" + process.pid, error: null,
  clients: options.targets.map((name) => ({ name, paused: options.paused })),
});
server.listen(options.port, "127.0.0.1", () => {
  url = "http://127.0.0.1:" + server.address().port;
  writeFileSync(session, JSON.stringify({ pid: process.pid, url, token: "${TOKEN}" }));
  process.send(status());
});
`;

let root;
let mock;

before(() => {
  mkdirSync(join(project, ".rend"), { recursive: true });
  root = mkdtempSync(join(project, ".rend/preview-encounter-test-"));
  mkdirSync(join(root, "tools/preview"), { recursive: true });
  mkdirSync(join(root, ".rend/preview"), { recursive: true });
  copyFileSync(join(project, "tools/preview/cli.mjs"), join(root, "tools/preview/cli.mjs"));
  writeFileSync(join(root, "tools/preview/serve.mjs"), FAKE_SERVICE);
});

afterEach(async () => {
  if (mock) {
    mock.close();
    mock = undefined;
    rmSync(join(root, ".rend/preview/session.json"));
  } else {
    await rend("dev", "--stop");
  }
});

after(() => rmSync(root, { recursive: true, force: true }));

function rend(...args) {
  return new Promise((resolve, reject) => {
    // Nothing is on PATH, so no browser can start.
    const child = spawn(process.execPath, [join(root, "tools/preview/cli.mjs"), ...args], {
      env: { PATH: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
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

// Builds a checkpoint from the field order in the game's own source.
function checkpoint(values) {
  const source = readFileSync(join(project, "examples/fractara/src/state.blood"), "utf8");
  const struct = source.match(/pub struct State\s*\{([^}]*)\}/)[1];
  const names = ["schema", ...[...struct.matchAll(/(\w+): (?:u32|bool) =/g)].map((match) => match[1])];
  assert.equal(names.length, 32);
  for (const name of Object.keys(values)) assert.ok(names.includes(name), name);
  return names.map((name) => values[name] ?? 0);
}

test("dev forwards the game and defaults to wispwake", async () => {
  const first = await dev();
  assert.deepEqual(first.options, { game: "wispwake", targets: ["native", "web"], paused: false, port: 0 });
  assert.match((await rend("live", "status")).out, /^Game +wispwake$/m);
  await rend("dev", "--stop");

  const fractara = await dev("--game", "fractara");
  assert.deepEqual(fractara.options, { game: "fractara", targets: ["native", "web"], paused: false, port: 0 });
  assert.match((await rend("live", "status")).out, /^Game +fractara$/m);
  const text = await rend("dev", "--no-open");
  assert.match(text.out, /B throws bolas/);
  assert.doesNotMatch(text.out, /spirit/);
});

test("a running preview changes game only with --game and --restart", async () => {
  const first = await dev();
  const refused = await rend("dev", "--game", "fractara");
  assert.equal(refused.code, 1);
  assert.match(refused.err, /A wispwake preview is already running[^]*\.\/rend dev --game fractara --restart/);
  assert.equal((await dev()).revision, first.revision);

  const switched = await dev("--game", "fractara", "--restart");
  assert.equal(switched.game, "fractara");
  assert.notEqual(switched.revision, first.revision);
  assert.equal((await dev()).revision, switched.revision);
  assert.equal((await dev("--game", "fractara")).revision, switched.revision);

  const restarted = await dev("--restart");
  assert.equal(restarted.game, "fractara");
  assert.notEqual(restarted.revision, switched.revision);

  // An unsupported target leaves the running preview alone.
  for (const args of [["--targets", "ios"], ["--targets", "ios", "--restart"]]) {
    const { code, err } = await rend("dev", ...args);
    assert.equal(code, 2);
    assert.match(err, /fractara runs on native and web only, not on ios/);
  }
  assert.equal((await dev()).revision, restarted.revision);
  assert.equal((await dev("--game", "wispwake", "--restart")).game, "wispwake");
});

test("a service that reports no game runs wispwake", async () => {
  await serve({ ok: true, url: "http://127.0.0.1:1", targets: ["web"], paused: false, revision: "r1", clients: [] });
  assert.match((await rend("live", "status")).out, /^Game +wispwake$/m);
  assert.equal((await rend("dev", "--game", "wispwake", "--targets", "web", "--no-open")).code, 0);
  assert.equal((await rend("dev", "--game", "fractara", "--targets", "web", "--no-open")).code, 1);
});

test("invalid usage exits 2 without contacting the service", async () => {
  const requests = await serve({ ok: true });
  const cases = [
    ["dev", "--game"], ["dev", "--game", "chess"], ["dev", "--game", "toString"], ["dev", "--stop", "--game", "fractara"],
    ["dev", "--game", "fractara", "--targets", "web,ios"], ["dev", "--game", "fractara", "--targets", "windows"],
    ["live", "key"], ["live", "key", ""], ["live", "key", "BB"], ["live", "key", "3"], ["live", "key", "é"],
    ["live", "key", "Tab"], ["live", "key", "B", "A"], ["live", "key", "B", "--target", "ios"],
    ["live", "key", "B", "--pointer", "1"], ["live", "encounter", "now"], ["live", "encounter", "--tick", "1"],
    ["live", "encounter", "--target", "windows"],
  ];
  for (const args of cases) {
    const { code, out, err } = await rend(...args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(out, "");
    assert.match(err, /^rend: .+\nRun \.\/rend (dev|live) --help for usage\.\n$/, args.join(" "));
  }
  assert.match((await rend("live", "key", "r")).err, /Use \.\/rend live reset /);
  assert.match((await rend("live", "key", "H")).err, /Use \.\/rend live help-panel /);
  assert.equal(requests.length, 0);
});

test("a key reaches the host as operation 10", async () => {
  const requests = await serve({ ok: true, frames: [{ name: "web", state: checkpoint({ schema: 3 }) }] });
  const cases = [
    ["B", "B", 66], ["b", "B", 66], ["1", "1", 49], ["2", "2", 50],
    ["Esc", "Esc", 27], ["ESC", "Esc", 27], ["enter", "Enter", 13],
  ];
  for (const [typed, key, x] of cases) {
    assert.equal((await rend("live", "key", typed)).code, 0);
    const body = requests.pop();
    assert.deepEqual(body, { op: "key", target: "all", key });
    assert.deepEqual(translate(body), { ...IDLE, op: 10, x });
  }
  await rend("live", "key", "T", "--target", "web", "--tick", "9");
  const body = requests.pop();
  assert.deepEqual(body, { op: "key", target: "web", expected: 9, key: "T" });
  assert.deepEqual(translate(body), { ...IDLE, op: 10, x: 84, expected: 9 });

  for (const key of [undefined, null, 66, "", "b", "BB", "3", "ESC", "toString", ["B"]]) {
    assert.throws(() => translate({ op: "key", key }), /Invalid key/);
  }
});

test("encounter shows the client next to its server", async () => {
  const web = {
    name: "web", status: 1, selected: null, phase: 3, bag: 23, ground: 0,
    stored: { bag: 23, ground: 0, kills: 1 }, extra: "kept",
  };
  const native = { ...web, name: "native", status: "online", selected: "foe", phase: "stunned", stored: null };
  const reply = { ok: true, encounters: [web, native] };
  const requests = await serve(reply);
  const text = await rend("live", "encounter");
  assert.equal(text.code, 0, text.err);
  assert.deepEqual(requests, [{ op: "encounter", target: "all" }]);
  assert.match(text.out, /^web +online +phase collected +selected none +bag 23 +ground 0\n +stored +bag 23 +ground 0 +kills 1$/m);
  assert.match(text.out, /^native +online +phase stunned +selected foe .*\n +stored +unknown$/m);

  const json = await rend("live", "encounter", "--target", "web", "--json");
  assert.deepEqual(JSON.parse(json.out), reply);
  assert.equal(requests[1].target, "web");

  await serve({ ok: true, encounters: [] });
  const none = await rend("live", "encounter", "--target", "web");
  assert.equal(none.code, 1);
  assert.match(none.err, /No web client has an encounter/);
  await serve({ ok: false, error: "Start Fractara first" });
  assert.equal((await rend("live", "encounter")).err, "rend: Start Fractara first\n");
});

test("schema 3 frames show the Fractara state", async () => {
  const state = checkpoint({
    schema: 3, tick: 240, status: 1, phase: 1, panel: 2, hero: 7, mob: 8, selected: 8, pending: 2, hp: 12, max_hp: 30,
    stun: 90, life: 80, max_life: 100, bag: 5, ground: 21, bolas: 4, gold: 6, held: 11, error: 9, suspended: 1, tall: 1,
  });
  await serve({ ok: true, frames: [{ name: "web", state, paused: true, revision: "r1", hash: "abc" }] });
  const { out } = await rend("live", "inspect");
  assert.deepEqual(out.trim().split(/ {2,}/), [
    "web", "tick 240", "online", "phase stunned", "panel target", "selected foe", "life 80/100", "foe 12/30",
    "stun 90 ticks", "bag 5", "ground 21", "bolas 4", "gold 6", "waiting for attack", "error 9", "held 11",
    "suspended", "tall", "paused", "revision r1", "hash abc",
  ]);

  await serve({ ok: true, frames: [{ name: "web", state: checkpoint({ schema: 3, hero: 7, loot: 9, selected: 9 }) }] });
  const fresh = await rend("live", "inspect");
  assert.deepEqual(fresh.out.trim().split(/ {2,}/), [
    "web", "tick 0", "connecting", "phase ready", "panel map", "selected loot", "bag 0", "ground 0", "bolas 0", "gold 0",
  ]);
});
