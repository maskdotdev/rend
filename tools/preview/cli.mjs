// Runs `./rend dev` and `./rend live`. The service in serve.mjs owns the game,
// the session file and every process it starts. This file only talks to it.
import { fork, spawn } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync } from "node:fs";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const stateDir = `${root}.rend/preview`;
const sessionPath = `${stateDir}/session.json`;
const logPath = `${stateDir}/server.log`;
const launchLimit = 180_000;
const supported = ["native", "web", "ios", "android", "windows"];
const stopLimit = 15_000;
const maxWord = 0xffffffff;

const help = {
  dev: `Usage: ./rend dev [options]

Start the live preview for this checkout, or reuse the one already running.
It stays in the background and reloads when you edit the source.

  --targets LIST   comma-separated native, web, ios, android, windows
                   (default: native,web)
                   ios and android use booted arm64 simulators or emulators
                   windows needs the app from ./tools/build-windows
  --paused         start with the clock paused
  --no-open        do not open a browser
  --port PORT      port on 127.0.0.1 (default: any free port)
  --restart        stop the running preview first, then start a new one
  --stop           stop this checkout's preview
  --json           print one JSON object on stdout
  -h, --help       show this help

Examples:
  ./rend dev
  ./rend dev --targets web --paused --no-open --json
  ./rend dev --restart
  ./rend dev --stop

Environment for the windows target:
  REND_WINDOWS_HOST     app to open (default: .rend/windows/RendPreview.exe)
  REND_WINDOWS_RUNNER   program that runs the app, for example wine

Control it with ./rend live. The log is .rend/preview/server.log.
`,
  live: `Usage: ./rend live COMMAND [options]

Inspect and control the preview started by ./rend dev.

  status           show the revision, connected clients and last edit error
  inspect          show the current frame of each client
  capture          save a screenshot of each client and print its path
  verify           pause, advance one tick, compare with a fresh Wasm instance
                   and save a screenshot
  replay FILE      repeat a saved verify from its .png or .png.json. Needs no
                   running preview. Checks the screenshot's checksum only
  fork FILE        playtest a copy of a saved verify. Needs no running preview.
                   Reads JSON requests from stdin, one per line, and prints one
                   JSON result for each
  reload           rebuild now
  pause, resume    stop or start the clock
  step [1..8]      advance by a number of ticks (default: 1)
  tap 1|2          press and release target 1 (left) or 2 (right)
  down X Y         press at a point on the 960 x 540 stage
  up X Y           release at a point
  cancel           cancel the current press
  help-panel       toggle the help panel inside the game
  reset            start a new game

  --target NAME    native, web, ios, android, windows or all (default: all)
  --tick N         refuse the command unless the game is at tick N
  --pointer N      contact number for tap, down, up and cancel
  --json           print one JSON object on stdout
  -h, --help       show this help

Fork requests. Time moves only with step:
  {"op":"inspect"}  {"op":"tap","spirit":1}  {"op":"step","ticks":8}
  {"op":"down","x":345,"y":290}  {"op":"up","x":345,"y":290}  {"op":"cancel"}
  {"op":"help-panel"}
  {"op":"reset"}                   start a new game
  {"op":"rewind"}                  return to the saved frame
  {"op":"batch","actions":[...]}   run 1 to 10000 requests, print the last frame
  Add "draw":"last" to a batch to simulate intermediate actions without drawing.
  Use the default "draw":"all" to check every frame. Older games always draw.
  Any request can add "expected":TICK, and contacts can add "pointer":N.
  A refused request or batch changes nothing.

Examples:
  ./rend live status
  ./rend live pause && ./rend live step 4
  ./rend live tap 1 --target web --tick 240
  ./rend live down 345 290 --pointer 2
  ./rend live verify --json
  ./rend live replay path/to/verify.png
  echo '{"op":"tap","spirit":1}' | ./rend live fork path/to/verify.png

Exit status: 0 success, 1 failed command, reload or proof, or a refused fork
request, 2 invalid usage.
`,
};

const devOptions = {
  targets: { type: "string" },
  paused: { type: "boolean" },
  "no-open": { type: "boolean" },
  port: { type: "string" },
  restart: { type: "boolean" },
  stop: { type: "boolean" },
  json: { type: "boolean" },
};

const liveOptions = {
  target: { type: "string" },
  tick: { type: "string" },
  pointer: { type: "string" },
  json: { type: "boolean" },
};

// The options each command accepts besides --json.
const liveCommands = {
  status: ["target"],
  inspect: ["target", "tick"],
  capture: ["target", "tick"],
  verify: ["target", "tick"],
  replay: [],
  fork: [],
  reload: [],
  pause: ["target", "tick"],
  resume: ["target", "tick"],
  step: ["target", "tick"],
  tap: ["target", "tick", "pointer"],
  down: ["target", "tick", "pointer"],
  up: ["target", "tick", "pointer"],
  cancel: ["target", "tick", "pointer"],
  "help-panel": ["target", "tick"],
  reset: ["target", "tick"],
};

class UsageError extends Error {}

// `gone` means that nothing at the session's address accepts its token.
class ServiceError extends Error {
  constructor(message, { gone = false, code, reply } = {}) {
    super(message);
    this.gone = gone;
    this.code = code;
    this.reply = reply;
  }
}

function parse(args, options, allowPositionals) {
  try {
    return parseArgs({ args, options, allowPositionals });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
    throw new UsageError(error.message.split(/\n|\. /)[0]);
  }
}

function integer(text, name, min, max) {
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(value >= min && value <= max)) {
    throw new UsageError(`${name} must be a whole number from ${min} to ${max}, not '${text}'`);
  }
  return value;
}

function parseDev(args) {
  const { values } = parse(args, devOptions, false);
  if (values.stop) {
    const extra = Object.keys(values).find((name) => name !== "stop" && name !== "json");
    if (extra) throw new UsageError(`--stop cannot be combined with --${extra}`);
  }
  const targets = [...new Set((values.targets ?? "native,web").split(","))];
  if (!targets.every((name) => supported.includes(name))) {
    throw new UsageError(`Choose --targets from ${supported.join(", ")}. Got '${values.targets}'`);
  }
  return {
    ...values,
    targets,
    // Without --targets, any running preview will do.
    required: values.targets === undefined ? [] : targets,
    paused: values.paused ?? false,
    port: integer(values.port ?? "0", "--port", 0, 65535),
  };
}

// Returns the request body for the service. Only replay and fork are handled here instead.
function parseLive(args) {
  const { values, positionals } = parse(args, liveOptions, true);
  const [op, ...rest] = positionals;
  const names = Object.keys(liveCommands).join(", ");
  if (op === undefined) throw new UsageError(`Choose a command: ${names}`);
  if (!Object.hasOwn(liveCommands, op)) {
    throw new UsageError(`Unknown command '${op}'. Choose one of: ${names}`);
  }
  for (const name of Object.keys(values)) {
    if (name !== "json" && !liveCommands[op].includes(name)) {
      throw new UsageError(`${op} does not accept --${name}`);
    }
  }

  const body = { op, target: values.target ?? "all" };
  if (body.target !== "all" && !supported.includes(body.target)) {
    throw new UsageError(`Choose --target from ${supported.join(", ")}, all. Got '${body.target}'`);
  }
  // The largest word means "any tick" in the frame protocol.
  if (values.tick !== undefined) body.expected = integer(values.tick, "--tick", 0, maxWord - 1);
  if (values.pointer !== undefined) body.pointer = integer(values.pointer, "--pointer", 1, maxWord);

  if (op === "step") {
    if (rest.length > 1) throw new UsageError("step takes one count, for example ./rend live step 4");
    body.ticks = integer(rest[0] ?? "1", "The step count", 1, 8);
  } else if (op === "tap") {
    if (rest.length !== 1) throw new UsageError("tap needs a target, for example ./rend live tap 1");
    body.spirit = integer(rest[0], "The tap target", 1, 2);
  } else if (op === "down" || op === "up") {
    if (rest.length !== 2) {
      throw new UsageError(`${op} needs X and Y, for example ./rend live ${op} 345 290`);
    }
    body.x = integer(rest[0], "X", 0, maxWord);
    body.y = integer(rest[1], "Y", 0, maxWord);
  } else if (op === "replay" || op === "fork") {
    if (rest.length !== 1 || !/\.png(\.json)?$/.test(rest[0])) {
      throw new UsageError(`${op} needs one .png or .png.json file saved by ./rend live verify`);
    }
    body.file = rest[0];
  } else if (rest.length > 0) {
    throw new UsageError(`${op} takes no arguments, got '${rest.join(" ")}'`);
  }
  return body;
}

function loopbackOrigin(text) {
  const url = URL.canParse(text) ? new URL(text) : null;
  const local = url?.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  return local ? url.origin : null;
}

// An unusable file counts as no session. The service replaces it on launch.
function readSession() {
  let session;
  try {
    session = JSON.parse(readFileSync(sessionPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
  const url = loopbackOrigin(session?.url);
  if (!url || typeof session.token !== "string") return null;
  return { url, token: session.token, pid: session.pid };
}

async function call(session, body, timeout = 30_000) {
  const signal = AbortSignal.timeout(timeout);
  let status;
  let text = "";
  try {
    const response = await new Promise((resolve, reject) => {
      http
        .request(`${session.url}/api`, {
          method: "POST",
          agent: false,
          signal,
          headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
        })
        .on("response", resolve)
        .on("error", reject)
        .end(JSON.stringify(body));
    });
    status = response.statusCode;
    response.setEncoding("utf8");
    for await (const chunk of response) text += chunk;
  } catch (error) {
    if (error.code === "ECONNREFUSED") throw new ServiceError("Connection refused", { gone: true });
    if (!signal.aborted) {
      const message = `Lost the connection during '${body.op}' (${error.message}). See ${logPath}`;
      throw new ServiceError(message, { code: error.code });
    }
    throw new ServiceError(
      `The preview did not answer '${body.op}' within ${timeout / 1000} seconds. See ${logPath}\n` +
        `If it stays stuck, check process ${session.pid} and quit it, then run ./rend dev`,
    );
  }

  let reply;
  try {
    reply = JSON.parse(text);
  } catch {}
  // Another program can take over the port after a crash.
  if (status === 401 || status === 403 || typeof reply?.ok !== "boolean") {
    throw new ServiceError(`${session.url} is not this checkout's preview`, { gone: true });
  }
  if (!reply.ok) throw new ServiceError(reply.error || `The preview refused '${body.op}'`, { reply });
  return reply;
}

// Returns false if there was nothing to stop.
async function stop() {
  const session = readSession();
  if (!session) return false;
  try {
    await call(session, { op: "stop", target: "all" });
  } catch (error) {
    if (error.gone) return false;
    if (error.code !== "ECONNRESET") throw error;
  }

  // Let the old service remove its session file, so that a restart cannot race with it.
  const deadline = Date.now() + stopLimit;
  let down = false;
  while (Date.now() < deadline) {
    try {
      await call(session, { op: "status", target: "all" }, 1000);
    } catch (error) {
      down = error.gone === true;
    }
    if (down && readSession()?.token !== session.token) return true;
    await sleep(50);
  }
  if (down) return true;
  throw new ServiceError(
    `The preview is still running ${stopLimit / 1000} seconds after it was asked to stop. See ${logPath}\n` +
      `Check process ${session.pid} and quit it, then try again`,
  );
}

function launchError(reason, targets) {
  const log = readFileSync(logPath, "utf8").trimEnd();
  const lines = [reason];
  if (log) lines.push("", ...log.split("\n").slice(-20), "");
  lines.push(`Log: ${logPath}`);
  if (targets.includes("native") && /sdl/i.test(reason + log)) {
    lines.push("The native app needs SDL. Install it, or use only the browser: ./rend dev --targets web");
  }
  if (/getelementptr (nuw|nusw)/.test(reason + log)) {
    lines.push("Use a newer LLVM toolchain. On Ubuntu try BLOOD_CLANG=clang-20 BLOOD_WASM_LD=wasm-ld-20 ./rend dev");
  }
  return new ServiceError(lines.join("\n"));
}

async function launch({ targets, paused, port }) {
  const startup = targets.some((t) => t === "ios" || t === "android") ? 600_000 : launchLimit;
  process.stderr.write("Starting the preview. The first build can take a few minutes.\n");
  mkdirSync(stateDir, { recursive: true });
  const log = openSync(logPath, "a", 0o600);
  ftruncateSync(log);
  const child = fork(
    fileURLToPath(new URL("serve.mjs", import.meta.url)),
    [JSON.stringify({ targets, paused, port })],
    { cwd: root, detached: true, stdio: ["ignore", log, log, "ipc"] },
  );
  closeSync(log);

  // The service is detached, so Ctrl-C has to be passed on while it starts.
  const interrupt = () => {
    child.kill();
    process.exit(130);
  };
  process.once("SIGINT", interrupt);
  let timer;
  try {
    const reply = await new Promise((resolve) => {
      const fail = (error) => resolve({ ok: false, error });
      child.once("message", resolve);
      child.once("error", (error) => fail(error.message));
      child.once("exit", (code, signal) => {
        fail(`The preview exited while starting (${signal ?? `code ${code}`})`);
      });
      timer = setTimeout(() => {
        child.kill();
        fail(`The preview was not ready after ${startup / 1000} seconds`);
      }, startup);
    });
    if (!reply.ok) throw launchError(reply.error || "The preview could not start", targets);
    return reply;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
    if (child.connected) child.disconnect();
    child.unref();
  }
}

async function openBrowser(status) {
  const origin = loopbackOrigin(status.url);
  if (!origin) throw new ServiceError("The preview reported an address that is not on this machine");
  const url = `${origin}/${status.paused ? "?paused=1" : ""}`;
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(opener, [url], { detached: true, stdio: "ignore" });
  // Some openers stay alive as long as the browser does.
  const opened = await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000, true);
    const finish = (ok) => {
      clearTimeout(timer);
      resolve(ok);
    };
    child.once("error", () => finish(false));
    child.once("exit", (code) => finish(code === 0));
  });
  child.unref();
  if (!opened) process.stderr.write(`Could not open a browser. Open ${url} yourself.\n`);
}

const isTarget = (client, target) => target === "all" || client.name.startsWith(target);

// Returns the running preview's status, or null if a new one is needed.
async function reuse(options, argv) {
  const session = readSession();
  if (!session) return null;
  let status;
  try {
    status = await call(session, { op: "status", target: "all" });
  } catch (error) {
    if (error.gone) return null;
    throw error;
  }
  const hasTargets = options.required.every((name) => status.targets.includes(name));
  const hasPort = options.port === 0 || options.port === Number(new URL(session.url).port);
  if (!hasTargets || !hasPort) {
    throw new ServiceError(
      `A preview is already running at ${session.url} with ${status.targets.join(", ")}.\n` +
        `To replace it, run ./rend ${argv.join(" ")} --restart`,
    );
  }
  for (const target of options.targets) {
    if (target !== "web" && status.targets.includes(target) && !status.clients.some((c) => c.name === target)) {
      status = await call(session, { op: "reopen", target }, 60_000);
    }
  }
  if (options.paused && (!status.paused || status.clients.some((client) => !client.paused))) {
    await call(session, { op: "pause", target: "all" });
    status = await call(session, { op: "status", target: "all" });
  }
  return status;
}

async function dev(options, argv) {
  if (options.stop) {
    const stopped = await stop();
    const text = stopped ? "Preview stopped." : "No preview is running for this checkout.";
    print(options.json, { ok: true, stopped }, text);
    return;
  }
  if (options.restart) await stop();
  const status = (!options.restart && (await reuse(options, argv))) || (await launch(options));
  const wantsWeb = options.targets.includes("web") && status.targets.includes("web");
  if (wantsWeb && !options["no-open"] && !status.clients?.some((client) => isTarget(client, "web"))) {
    await openBrowser(status);
  }
  const controls = "Play with A / D or tap a spirit. Space pauses, period steps, H shows help.";
  print(options.json, status, [statusText(status), controls, "Check a frame with ./rend live verify   •   Stop with ./rend dev --stop"].join("\n"));
}

// Loaded on demand, since every other command only talks to the service.
async function replay(file, json) {
  const { replayEvidence } = await import("./evidence.mjs");
  const frame = await replayEvidence(file);
  const note = "  screenshot checksum passed (no pixel comparison)";
  print(json, { ok: true, frames: [frame] }, `${frameText(frame)}\n${note}`);
}

async function live(body, json) {
  if (body.op === "replay") return replay(body.file, json);
  if (body.op === "fork") return (await import("./fork.mjs")).playtest(body.file);
  const session = readSession();
  const none = "No preview is running for this checkout. Start one with ./rend dev";
  if (!session) throw new ServiceError(none);
  let reply;
  try {
    reply = await call(session, body, body.op === "reload" ? launchLimit : undefined);
  } catch (error) {
    throw error.gone ? new ServiceError(none) : error;
  }

  if (body.op === "status" || body.op === "reload") {
    reply.clients = reply.clients.filter((client) => isTarget(client, body.target));
    print(json, reply, statusText(reply));
    if (body.op === "reload" && reply.error) process.exitCode = 1;
    return;
  }
  if (!reply.frames?.length) {
    const target = body.target === "all" ? "" : `${body.target} `;
    throw new ServiceError(`No ${target}client answered. Check ./rend live status`, { reply });
  }
  print(json, reply, reply.frames.map(frameText).join("\n"));
  if (body.op === "verify" && !reply.frames.every((frame) => frame.proof?.ok)) process.exitCode = 1;
}

function statusText(status) {
  const revision = [`Revision ${status.revision}`];
  if (status.buildMs != null) revision.push(`build ${status.buildMs} ms`);
  if (status.presentMs != null) revision.push(`present ${status.presentMs} ms`);
  const lines = [
    `Preview  ${status.url}${status.paused ? "  paused" : ""}`,
    `Targets  ${status.targets.join(", ")}`,
    revision.join("  "),
    ...(status.clients?.length ? status.clients.map(frameText) : ["No client is connected yet."]),
  ];
  if (status.error) {
    lines.push(`Last edit failed. Revision ${status.revision} is still running.`, status.error);
  }
  return lines.join("\n");
}

// State word positions come from the checkpoint in docs/preview-protocol.md.
function frameText({ name, state, paused, revision, hash, file, proof }) {
  const fields = [name.padEnd(8)];
  if (state) {
    const [, tick, score, streak, held, , helpOpen, rounds, progress, next] = state;
    fields.push(`tick ${tick}`, `score ${score}`, `streak ${streak}`);
    fields.push(`rounds ${rounds}`, `progress ${progress}`, `next ${next}`);
    if (held) fields.push(`held ${held}`);
    if (helpOpen) fields.push("help open");
  }
  if (paused) fields.push("paused");
  if (revision !== undefined) fields.push(`revision ${revision}`);
  if (hash !== undefined) fields.push(`hash ${hash}`);
  const lines = [fields.join("  ")];
  if (proof) {
    const result = [`proof ${proof.ok ? "passed" : "FAILED"}`, `tick ${proof.tick}`, `draws ${proof.draws}`];
    lines.push(`  ${result.join("  ")}  hash ${proof.hash}  revision ${proof.revision}`);
  }
  if (file) lines.push(`  screenshot ${file}`);
  return lines.join("\n");
}

function print(json, value, text) {
  // The session token must never reach a terminal or a transcript.
  const hideToken = (key, field) => (key === "token" ? undefined : field);
  process.stdout.write(`${json ? JSON.stringify(value, hideToken) : text}\n`);
}

async function main(argv) {
  const [verb, ...args] = argv;
  const known = Object.hasOwn(help, verb ?? "");
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(known ? help[verb] : `${help.dev}\n${help.live}`);
    return;
  }
  try {
    if (!known) throw new UsageError("Use ./rend dev or ./rend live");
    if (verb === "dev") await dev(parseDev(args), argv);
    else await live(parseLive(args), args.includes("--json"));
  } catch (error) {
    const usage = error instanceof UsageError;
    process.exitCode = usage ? 2 : 1;
    // A fork's output is always JSON, including the reason it ended.
    if (args.includes("--json") || args.includes("fork")) print(true, { ...error.reply, ok: false, error: error.message });
    process.stderr.write(`rend: ${error.message}\n`);
    if (usage) process.stderr.write(`Run ./rend ${known ? verb : "dev"} --help for usage.\n`);
  }
}

await main(process.argv.slice(2));
