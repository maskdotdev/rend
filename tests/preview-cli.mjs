// Runs the preview CLI against a fake service in a scratch project.
// Usage: node --test tests/preview-cli.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const TOKEN = "fake-secret-token";

// Speaks the protocol in docs/preview-protocol.md. It builds and draws nothing.
const FAKE_SERVICE = `
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const options = JSON.parse(process.argv[2]);
const dir = ".rend/preview/";
if (existsSync(dir + "fail")) {
  console.error("linker: SDL library not found");
  process.send({ ok: false, error: "The native build failed" }, () => process.exit(1));
} else if (existsSync(dir + "crash")) {
  process.exit(7);
} else {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const { op } = JSON.parse(text);
    if (op === "pause") options.paused = true;
    const authorized = request.headers.authorization === "Bearer ${TOKEN}";
    response.statusCode = authorized ? 200 : 401;
    response.end(JSON.stringify(authorized ? { ok: true, ...status() } : { ok: false, error: "no" }));
    if (op === "stop") {
      server.close();
      setTimeout(() => rmSync(dir + "session.json"), 100);
    }
  });
  let url;
  const status = () => ({
    url, token: "${TOKEN}", targets: options.targets, paused: options.paused,
    revision: "r" + process.pid, clients: [], buildMs: 1, presentMs: null, error: null,
  });
  server.listen(options.port, "127.0.0.1", () => {
    url = "http://127.0.0.1:" + server.address().port;
    writeFileSync(dir + "session.json", JSON.stringify({ pid: process.pid, ...status() }));
    process.send({ ok: true, ...status() });
  });
}
`;

let root;
let state;
let mock;

before(() => {
  mkdirSync(join(project, ".rend"), { recursive: true });
  root = mkdtempSync(join(project, ".rend/preview-cli-test-"));
  state = join(root, ".rend/preview");
  mkdirSync(join(root, "tools/preview"), { recursive: true });
  mkdirSync(join(root, "bin"));
  mkdirSync(state, { recursive: true });
  copyFileSync(join(project, "tools/preview/cli.mjs"), join(root, "tools/preview/cli.mjs"));
  writeFileSync(join(root, "tools/preview/serve.mjs"), FAKE_SERVICE);
  for (const name of ["open", "xdg-open"]) {
    writeFileSync(join(root, "bin", name), '#!/bin/sh\nprintf "%s\\n" "$1" >> "${0%/*}/opened"\n');
    chmodSync(join(root, "bin", name), 0o755);
  }
});

afterEach(async () => {
  if (mock) {
    mock.close();
    mock = undefined;
  } else {
    await rend("dev", "--stop");
  }
  for (const name of ["session.json", "fail", "crash"]) rmSync(join(state, name), { force: true });
});

after(() => rmSync(root, { recursive: true, force: true }));

function rend(...args) {
  return new Promise((resolve, reject) => {
    // Only the fake openers are on PATH, so no browser can start.
    const child = spawn(process.execPath, [join(root, "tools/preview/cli.mjs"), ...args], {
      env: { PATH: join(root, "bin") },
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

function session(url) {
  writeFileSync(join(state, "session.json"), JSON.stringify({ pid: 1, url, token: TOKEN }));
}

// Serves one fixed reply in this process and returns the requests it receives.
async function serve(reply) {
  const requests = [];
  mock?.close();
  mock = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    requests.push({ ...JSON.parse(text), auth: request.headers.authorization, path: request.url });
    response.end(typeof reply === "string" ? reply : JSON.stringify(reply));
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  session(`http://127.0.0.1:${mock.address().port}`);
  return requests;
}

const words = [1, 240, 3, 2, 0, 0, 0, 1, 4, 2, 0, ...Array(21).fill(0)];
const frame = { name: "web", state: words, hash: "abc", revision: "r1", paused: true };

test("help is available for both verbs", async () => {
  for (const [args, pattern] of [
    [["dev", "--help"], /--restart/],
    [["dev", "--help"], /windows needs the app from \.\/tools\/build-windows/],
    [["live", "tap", "-h"], /tap 1\|2/],
    [["--help"], /rend dev[^]*rend live/],
  ]) {
    const { code, out, err } = await rend(...args);
    assert.equal(code, 0);
    assert.match(out, pattern);
    assert.equal(err, "");
  }
});

test("invalid usage exits 2 without contacting the service", async () => {
  const requests = await serve({ ok: true, frames: [frame] });
  const cases = [
    [], ["play"], ["dev", "extra"], ["dev", "--bogus"], ["dev", "--targets", "unknown"], ["dev", "--targets="],
    ["dev", "--port", "70000"], ["dev", "--port"], ["dev", "--stop", "--restart"], ["dev", "--stop", "--paused"],
    ["live"], ["live", "jump"], ["live", "toString"], ["live", "step", "0"], ["live", "step", "9"],
    ["live", "step", "1", "2"], ["live", "tap"], ["live", "tap", "3"], ["live", "down", "1"],
    ["live", "down", "1.5", "2"], ["live", "up", "-1", "2"], ["live", "pause", "now"],
    ["live", "pause", "--pointer", "1"], ["live", "tap", "1", "--pointer", "0"],
    ["live", "tap", "1", "--tick", "4294967295"], ["live", "status", "--target", "unknown"],
    ["live", "reload", "--target", "web"], ["live", "replay"], ["live", "replay", "web.json"],
    ["live", "replay", "a.png", "b.png"], ["live", "replay", "a.png", "--tick", "1"],
  ];
  for (const args of cases) {
    const { code, out, err } = await rend(...args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(out, "");
    assert.match(err, /^rend: .+\nRun \.\/rend (dev|live) --help for usage\.\n$/, args.join(" "));
  }
  const { out } = await rend("live", "tap", "3", "--json");
  assert.equal(JSON.parse(out).ok, false);
  assert.equal(requests.length, 0);
});

test("live commands send the documented bodies", async () => {
  const requests = await serve({ ok: true, frames: [frame] });
  const cases = [
    [["step"], { op: "step", target: "all", ticks: 1 }],
    [["step", "8", "--target", "web"], { op: "step", target: "web", ticks: 8 }],
    [["tap", "2", "--tick", "0"], { op: "tap", target: "all", spirit: 2, expected: 0 }],
    [["down", "345", "290", "--pointer=4"], { op: "down", target: "all", x: 345, y: 290, pointer: 4 }],
    [["help-panel"], { op: "help-panel", target: "all" }],
    [["inspect", "--target", "windows"], { op: "inspect", target: "windows" }],
  ];
  for (const [args, body] of cases) {
    assert.equal((await rend("live", ...args)).code, 0);
    assert.deepEqual(requests.pop(), { ...body, auth: `Bearer ${TOKEN}`, path: "/api" });
  }
});

test("frames, screenshots and proofs are readable", async () => {
  const proof = { ok: false, hash: "def", tick: 241, revision: "r1", draws: 9 };
  await serve({ ok: true, token: TOKEN, frames: [{ ...frame, file: "/shots/web.png", proof }] });
  const text = await rend("live", "verify");
  assert.equal(text.code, 1);
  assert.match(text.out, /web +tick 240 +score 3 +streak 2 .*paused/);
  assert.match(text.out, /proof FAILED +tick 241 +draws 9/);
  assert.match(text.out, /screenshot \/shots\/web\.png/);
  const json = await rend("live", "verify", "--json");
  assert.equal(json.code, 1);
  assert.equal(json.err, "");
  assert.deepEqual(JSON.parse(json.out).frames[0].state, words);
});

test("a failed edit is shown by status and fails reload", async () => {
  await serve({
    ok: true, url: "http://127.0.0.1:1", targets: ["web"], paused: false, revision: "r1",
    clients: [frame], buildMs: 5, presentMs: 2, error: "main.blood:3: bad type",
  });
  const status = await rend("live", "status");
  assert.equal(status.code, 0);
  assert.match(status.out, /Last edit failed[^]*main\.blood:3: bad type/);
  assert.equal((await rend("live", "reload")).code, 1);
});

test("service errors exit 1 and keep the reply", async () => {
  await serve({ ok: false, error: "Stale tick", tick: 7 });
  const { code, out, err } = await rend("live", "step", "--json");
  assert.equal(code, 1);
  assert.deepEqual(JSON.parse(out), { ok: false, error: "Stale tick", tick: 7 });
  assert.equal(err, "rend: Stale tick\n");
  await serve({ ok: true, frames: [] });
  assert.match((await rend("live", "capture", "--target", "web")).err, /No web client answered/);
  mock.removeAllListeners("request");
  mock.on("request", (request) => request.socket.destroy());
  const lost = await rend("live", "inspect");
  assert.equal(lost.code, 1);
  assert.match(lost.err, /Lost the connection during 'inspect'.*server\.log/);
});

test("missing, stale and foreign sessions suggest rend dev", async () => {
  const suggests = async () => {
    const { code, err } = await rend("live", "status");
    assert.equal(code, 1);
    assert.match(err, /Start one with \.\/rend dev/);
  };
  await suggests();
  session("http://127.0.0.1:1");
  await suggests();
  session("http://example.com");
  await suggests();
  await serve("<html>");
  await suggests();
  const { code, out } = await rend("dev", "--stop");
  assert.equal(code, 0);
  assert.match(out, /No preview is running/);
});

test("dev starts, reuses, restarts and stops one service", async () => {
  // Browser openers can outlive the CLI. Wait for the fake opener's receipt.
  const path = join(root, "bin/opened");
  const opened = () => existsSync(path) ? readFileSync(path, "utf8") : "";
  async function expectOpened(expected) {
    const deadline = Date.now() + 20_000;
    while (opened().length < expected.length && Date.now() < deadline) await delay(25);
    assert.equal(opened(), expected);
  }
  const first = await rend("dev", "--json");
  assert.equal(first.code, 0, first.err);
  const started = JSON.parse(first.out);
  assert.deepEqual(started.targets, ["native", "web"]);
  await expectOpened(`${started.url}/\n`);

  const again = JSON.parse((await rend("dev", "--no-open", "--paused", "--json")).out);
  assert.equal(again.revision, started.revision);
  assert.equal(again.paused, true);
  assert.equal(opened(), `${started.url}/\n`);

  const replaced = await rend("dev", "--restart", "--targets", "web", "--paused", "--json");
  assert.equal(replaced.code, 0, replaced.err);
  const fresh = JSON.parse(replaced.out);
  assert.notEqual(fresh.revision, started.revision);
  await expectOpened(`${started.url}/\n${fresh.url}/?paused=1\n`);

  const refused = await rend("dev", "--targets", "native");
  assert.equal(refused.code, 1);
  assert.match(refused.err, /\.\/rend dev --targets native --restart/);

  const windows = await rend("dev", "--restart", "--targets", "web,windows", "--no-open", "--json");
  assert.deepEqual(JSON.parse(windows.out).targets, ["web", "windows"]);

  assert.match((await rend("dev", "--stop")).out, /Preview stopped/);
  assert.equal(existsSync(join(state, "session.json")), false);
});

test("a failed launch shows the reason and the log", async () => {
  writeFileSync(join(state, "fail"), "");
  const failed = await rend("dev", "--json");
  assert.equal(failed.code, 1);
  assert.match(failed.err, /native build failed[^]*SDL library not found[^]*server\.log[^]*--targets web/);
  assert.equal(JSON.parse(failed.out).ok, false);
  rmSync(join(state, "fail"));
  writeFileSync(join(state, "crash"), "");
  const crashed = await rend("dev");
  assert.equal(crashed.code, 1);
  assert.match(crashed.err, /exited while starting \(code 7\)/);
  assert.doesNotMatch(crashed.err, /SDL/);
});
