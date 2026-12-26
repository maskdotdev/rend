// Runs `./rend dev` and `./rend live`. The service in serve.mjs owns the game,
// the session file and every process it starts. This file only talks to it.
import { fork, spawn } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const stateDir = `${root}.rend/preview`;
const sessionPath = `${stateDir}/session.json`;
const logPath = `${stateDir}/server.log`;
const launchLimit = 180_000;
const supported = ["native", "web", "ios", "android", "windows"];
// Each game and the targets it runs on. A service that reports no game runs the default.
const games = { wispwake: supported, fractara: ["native", "web"] };
const defaultGame = "wispwake";
// A two-player preview is one Fractara world with one client on each seat.
const duoGame = "fractara";
const seats = ["native", "web"];
const stopLimit = 15_000;
const maxWord = 0xffffffff;
const maxKeys = 64;
// Commands on a two-player world. Each may copy a world and reconnect both clients.
const worldCommands = ["checkpoint", "branch", "return", "worlds"];
const worldLimit = 240_000;
// What the service must confirm as true. A missing answer proves nothing, so it fails.
const worldChecks = {
  branch: ["matched", "originalUnchanged", "prefixMatched"],
  return: ["originalUnchanged"],
};
const heroes = { native: "Rowan", web: "Briar" };
const standbyStates = ["idle", "starting", "ready"];

const help = {
  dev: `Usage: ./rend dev GAME [--target web|macos|both] [--seed N] [--paused]
       ./rend dev GAME --server [--duo] [server options]
       ./rend dev [options]

Run ./rend games to list projects. Named games reload in the foreground.
Use ./rend live GAME status in another terminal, or ./rend dev GAME --help.
For a project with a server, use ./rend live GAME --server status.

Without a game name, start or reuse this checkout's background preview.
The options below are specific to that preview.

  --game NAME      wispwake or fractara (default: the game already running, or
                   wispwake). fractara runs on native and web only
  --duo            put two players in one fractara world, one on native and one
                   on web. Implies --game fractara and needs both targets.
                   A later ./rend dev without --game keeps this mode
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
  ./rend dev --game fractara --restart
  ./rend dev --duo --restart
  ./rend dev --stop

Environment for the windows target:
  REND_WINDOWS_HOST     app to open (default: .rend/windows/RendPreview.exe)
  REND_WINDOWS_RUNNER   program that runs the app, for example wine

Control it with ./rend live. The log is .rend/preview/server.log.
`,
  live: `Usage: ./rend live COMMAND [options]
       ./rend live GAME COMMAND [options]   (see ./rend live GAME --help)
       ./rend live GAME --server COMMAND [options]

Start ./rend dev GAME --paused to step, record, verify and branch any game.
Use --duo instead of --server to require the shared two-seat world.

The commands below control the background preview started by ./rend dev.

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
  tap 1|2          press and release Wispwake's target 1 (left) or 2 (right)
  down X Y         press at a point on the 960 x 540 stage. Fractara's stage is
                   390 x 844 when inspect says tall
  up X Y           release at a point
  cancel           cancel the current press
  help-panel       toggle the help panel inside the game
  reset            start a new game. With two players this always resets both
  key KEY         press a Fractara key: one letter, 1, 2, Esc or Enter.
                   B bolas, A attack, P pick up, I items, T select the foe,
                   C reconnect, 1 or 2 choose
  encounter        show what each Fractara client displays and what its server
                   stored
  play KEY...      press 1 to 64 Fractara keys in order, once the clients are
                   ready. Wait for the server to accept each request. Stop at
                   the first key that is ignored or refused.
                   --fresh starts a new world first. --save ends by saving a
                   screenshot and .rendcase of each client.
                   With two players, native:KEY or web:KEY goes to that player
                   only and a plain KEY goes to both
  redeliver       send the last pickup receipt to the client again, then
                   compare its bag with storage without sending another pickup
  save             save a Fractara history, screenshot and module for offline
                   replay. Use --bag N to assert an expected inventory total.
  replay CASE      reproduce a .rendcase offline and list request steps.
                   Add --runs N to measure repeated simulation without drawing
  retry CASE       try --module BUILD.wasm or change a key with --change N:KEY
                   at zero-based step N. A changed request needs a new server.

Two players in one world, started by ./rend dev --duo:
  checkpoint       save the shared world as the one reusable checkpoint
  branch           start a new branch from the checkpoint and move both clients
                   to it. The original world is kept
  return           move both clients back to the original world
  worlds           show which world is live, compare their records and list each
                   world's phase, stored receipts, loot owner and what both
                   players hold. Rowan plays on native and Briar on web.
                   Standby is the spare world for the next reset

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
  ./rend live key B --target web
  ./rend live encounter --json
  ./rend live play T B A P C I --target native --save --json
  ./rend live play T native:B web:A web:P --save --json
  ./rend live checkpoint && ./rend live branch
  ./rend live verify --json
  ./rend live replay path/to/verify.png
  echo '{"op":"tap","spirit":1}' | ./rend live fork path/to/verify.png

Exit status: 0 success, 1 failed command, reload or proof, a refused fork
request, or a branch or return that fails its record check, 2 invalid usage.
`,
};

const devOptions = {
  game: { type: "string" },
  duo: { type: "boolean" },
  targets: { type: "string" },
  paused: { type: "boolean" },
  "no-open": { type: "boolean" },
  port: { type: "string" },
  restart: { type: "boolean" },
  stop: { type: "boolean" },
  json: { type: "boolean" },
};

const liveOptions = {
  fresh: { type: "boolean" },
  save: { type: "boolean" },
  bag: { type: "string" },
  runs: { type: "string" },
  change: { type: "string" },
  module: { type: "string" },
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
  save: ["target", "bag"],
  replay: ["runs"],
  retry: ["module", "change"],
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
  key: ["target", "tick"],
  encounter: ["target"],
  redeliver: ["target"],
  play: ["target", "fresh", "save"],
  checkpoint: [],
  branch: [],
  return: [],
  worlds: [],
};
const fractaraCommands = ["key", "play", "encounter", "redeliver", "save"];
const namedKeys = { ENTER: "Enter", ESC: "Esc" };
// Every game has these two, so they are commands of their own.
const commandKeys = { R: "reset", H: "help-panel" };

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

function checkTargets(game, targets) {
  // The running service may come from a newer checkout with a game unknown here.
  const allowed = games[game] ?? supported;
  const extra = targets.find((name) => !allowed.includes(name));
  if (extra) throw new UsageError(`${game} runs on ${allowed.join(" and ")} only, not on ${extra}`);
}

function checkDuo(game, targets) {
  if (game !== duoGame) throw new UsageError(`--duo runs ${duoGame} only, not ${game}`);
  if (targets.length !== seats.length || !seats.every((name) => targets.includes(name))) {
    throw new UsageError(
      `Two players need exactly ${seats.join(" and ")}. For one player use --game ${duoGame} without --duo`,
    );
  }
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
  if (values.game !== undefined) {
    if (!Object.hasOwn(games, values.game)) {
      throw new UsageError(`Choose --game from ${Object.keys(games).join(", ")}. Got '${values.game}'`);
    }
    checkTargets(values.game, targets);
  }
  const duo = values.duo ?? false;
  const game = values.game ?? (duo ? duoGame : undefined);
  if (duo) checkDuo(game, targets);
  return {
    ...values,
    game,
    duo,
    targets,
    // Without --targets, any running preview will do.
    required: values.targets === undefined ? [] : targets,
    paused: values.paused ?? false,
    port: integer(values.port ?? "0", "--port", 0, 65535),
  };
}

// Returns the spelling that actions.mjs accepts.
function parseKey(text) {
  const key = text.toUpperCase();
  if (Object.hasOwn(commandKeys, key)) {
    throw new UsageError(`Use ./rend live ${commandKeys[key]} instead of the ${key} key`);
  }
  if (Object.hasOwn(namedKeys, key)) return namedKeys[key];
  if (!/^[A-Z12]$/.test(key)) {
    throw new UsageError(`The key must be one letter, 1, 2, Esc or Enter, not '${text}'`);
  }
  return key;
}

// Reads a key for play, which can name the one player to send it to.
function parseMove(text) {
  const colon = text.indexOf(":");
  if (colon < 0) return parseKey(text);
  const seat = text.slice(0, colon);
  if (!seats.includes(seat)) {
    throw new UsageError(`A key can start with ${seats.join(": or ")}: only, not '${text}'`);
  }
  return `${seat}:${parseKey(text.slice(colon + 1))}`;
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
  if (fractaraCommands.includes(op) && body.target !== "all" && !games.fractara.includes(body.target)) {
    throw new UsageError(`${op} works on ${games.fractara.join(" and ")} only, not on ${body.target}`);
  }
  // The largest word means "any tick" in the frame protocol.
  if (values.tick !== undefined) body.expected = integer(values.tick, "--tick", 0, maxWord - 1);
  if (values.pointer !== undefined) body.pointer = integer(values.pointer, "--pointer", 1, maxWord);
  if (values.bag !== undefined) body.bag = integer(values.bag, "--bag", 0, maxWord);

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
  } else if (op === "key") {
    if (rest.length !== 1) throw new UsageError("key needs one key, for example ./rend live key B");
    body.key = parseKey(rest[0]);
  } else if (op === "play") {
    if (rest.length < 1 || rest.length > maxKeys) {
      throw new UsageError(`play needs 1 to ${maxKeys} keys, for example ./rend live play T B A`);
    }
    body.keys = rest.map((text) => parseMove(text));
    const qualified = body.keys.find((key) => key.includes(":"));
    if (qualified && values.target !== undefined) {
      throw new UsageError(`--target cannot be combined with ${qualified}, which already names its player`);
    }
    body.fresh = values.fresh ?? false;
    body.save = values.save ?? false;
  } else if (op === "retry" || (op === "replay" && (rest[0]?.endsWith(".rendcase") || values.runs))) {
    if (rest.length !== 1 || !rest[0].endsWith(".rendcase")) {
      throw new UsageError("Use one .rendcase file from ./rend live save");
    }
    body.file = rest[0];
    if (values.runs !== undefined) body.runs = integer(values.runs, "--runs", 1, 100000);
    if (op === "retry" && !values.module && !values.change) throw new UsageError("Retry requires --module or --change");
    if (values.module) body.retryModule = resolve(values.module);
    if (values.change) {
      const match = /^(\d+):([a-z12]+)$/i.exec(values.change);
      if (!match) throw new UsageError("Use --change N:KEY, for example --change 5:B");
      const key = parseKey(match[2]);
      const code = key === "Enter" ? 13 : key === "Esc" ? 27 : key.charCodeAt(0);
      body.change = { step: integer(match[1], "step", 0, 2047), key: code };
    }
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

async function launch({ game, duo, targets, paused, port }) {
  const startup = targets.some((t) => t === "ios" || t === "android") ? 600_000 : launchLimit;
  process.stderr.write("Starting the preview. The first build can take a few minutes.\n");
  mkdirSync(stateDir, { recursive: true });
  const log = openSync(logPath, "a", 0o600);
  ftruncateSync(log);
  const child = fork(
    fileURLToPath(new URL("serve.mjs", import.meta.url)),
    [JSON.stringify({ game, targets, paused, port, ...(duo && { duo }) })],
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

const gameOf = (status) => status?.game ?? defaultGame;

const isDuo = (status) => status?.duo === true;

// Returns null if no preview is running.
async function runningStatus(session) {
  if (!session) return null;
  try {
    return await call(session, { op: "status", target: "all" });
  } catch (error) {
    if (error.gone) return null;
    throw error;
  }
}

// Returns the running preview's status, or null if a new one is needed.
async function reuse(options, argv) {
  const session = readSession();
  let status = await runningStatus(session);
  if (!status) return null;
  const game = gameOf(status);
  // Suggesting --restart would not help here, since it keeps the game.
  if (options.game === undefined) checkTargets(game, options.required);
  const duo = isDuo(status);
  // Without --game or --duo, join whichever mode is running.
  const hasGame = options.game === undefined || (options.game === game && options.duo === duo);
  const hasTargets = options.required.every((name) => status.targets.includes(name));
  const hasPort = options.port === 0 || options.port === Number(new URL(session.url).port);
  if (!hasGame || !hasTargets || !hasPort) {
    throw new ServiceError(
      `A ${duo ? "two-player " : ""}${game} preview is already running at ${session.url} with ${status.targets.join(", ")}.\n` +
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
  let { game = defaultGame, duo } = options;
  if (options.restart) {
    // Only --game or --duo switches modes. Check before stopping a preview that works.
    if (options.game === undefined) {
      const running = await runningStatus(readSession());
      game = gameOf(running);
      duo = isDuo(running);
    }
    checkTargets(game, options.targets);
    if (duo) checkDuo(game, options.targets);
    await stop();
  }
  const status = (!options.restart && (await reuse(options, argv))) || (await launch({ ...options, game, duo }));
  const wantsWeb = options.targets.includes("web") && status.targets.includes("web");
  if (wantsWeb && !options["no-open"] && !status.clients?.some((client) => isTarget(client, "web"))) {
    await openBrowser(status);
  }
  const play = gameOf(status) === "fractara"
    ? "Tap to select. B throws bolas, A attacks, P picks up, I opens items."
    : "Play with A / D or tap a spirit.";
  const controls = `${play} Space pauses, period steps, H shows help.`;
  const lines = [statusText(status), controls];
  if (isDuo(status)) {
    lines.push("Play both seats with ./rend live play T native:B web:A   •   Save a restore point with ./rend live checkpoint");
  }
  lines.push("Check a frame with ./rend live verify   •   Stop with ./rend dev --stop");
  print(options.json, status, lines.join("\n"));
}

// Loaded on demand, since every other command only talks to the service.
async function replay(file, json) {
  const { replayEvidence } = await import("./evidence.mjs");
  const frame = await replayEvidence(file);
  const note = "  screenshot checksum passed (no pixel comparison)";
  print(json, { ok: true, frames: [frame] }, `${frameText(frame)}\n${note}`);
}

async function live(body, json, expected) {
  if (body.file?.endsWith(".rendcase")) {
    const { replayCase } = await import("./case-file.mjs");
    const result = await replayCase(body.file, { runs: body.runs, retryModule: body.retryModule, change: body.change });
    const verdict = !result.checks?.length ? "no assertions" : result.passed ? "assertions passed" : "assertions failed";
    const summary = result.needsServer
      ? `Request changed at step ${result.step}. Withheld ${result.withheld} recorded server inputs. Run a fresh world.`
      : `${result.mode}  ${result.steps} steps  bag ${result.bag}  ground ${result.ground}  ${verdict}`;
    const speed = result.benchmark;
    const timing = speed ? `\n${speed.runs} simulations in ${speed.totalMs.toFixed(2)} ms  p50 ${(speed.p50Ms * 1000).toFixed(1)} µs  p95 ${(speed.p95Ms * 1000).toFixed(1)} µs` : "";
    const actions = result.case.requests;
    const lines = [summary];
    if (actions.length) {
      const recent = actions.slice(-8).map(r => `${r.step} ${r.command}`);
      lines.push(`Recorded steps  ${actions.length > 8 ? "…  " : ""}${recent.join("  ")}`);
    }
    if (result.divergence) {
      const { step, field, recorded, proposed } = result.divergence;
      lines.push(`First change at step ${step}  ${field}  recorded ${recorded}  retry ${proposed}`);
    }
    for (const check of result.checks ?? []) {
      if (check.expected !== check.actual) lines.push(`Expected ${check.name} ${check.expected}  saw ${check.actual}`);
    }
    print(json, result, lines.join("\n") + timing);
    if (!result.ok || !result.passed) process.exitCode = 1;
    return;
  }
  if (body.op === "replay") return replay(body.file, json);
  if (body.op === "fork") return (await import("./fork.mjs")).playtest(body.file);
  const session = readSession();
  const none = "No preview is running for this checkout. Start one with ./rend dev";
  if (!session) throw new ServiceError(none);
  if (expected) {
    // Check this precise service before sending any gameplay or world command.
    // Subsequent calls use the same session token, even if another preview starts.
    const status = await runningStatus(session);
    if (!status) throw new ServiceError(none);
    if (gameOf(status) !== expected.game || (expected.duo && !isDuo(status))) {
      throw new ServiceError(`Expected ${expected.game}${expected.duo ? " in duo mode" : ""}. Check the running preview.`);
    }
  }
  const isWorld = worldCommands.includes(body.op);
  let reply;
  try {
    if (body.op === "play") {
      const { play } = await import("./play.mjs");
      reply = await play(body, (request) => call(session, request), ServiceError);
    } else {
      const limit = isWorld ? worldLimit : body.op === "reload" ? launchLimit : undefined;
      reply = await call(session, body, limit);
    }
  } catch (error) {
    throw error.gone ? new ServiceError(none, { reply: error.reply }) : error;
  }

  if (body.op === "status" || body.op === "reload") {
    reply.clients = (reply.clients ?? []).filter((client) => isTarget(client, body.target));
    print(json, reply, statusText(reply));
    if (body.op === "reload" && reply.error) process.exitCode = 1;
    return;
  }
  if (isWorld) {
    print(json, reply, worldText(body.op, reply));
    const failed = failedWorldChecks(body.op, reply.worlds);
    if (failed.length) {
      process.exitCode = 1;
      process.stderr.write(`rend: ${body.op} failed its record check: ${failed.join(", ")}\n`);
    }
    return;
  }
  const target = body.target === "all" ? "" : `${body.target} `;
  if (body.op === "play") {
    print(json, reply, playText(reply));
    return;
  }
  if (body.op === "save") {
    print(json, reply, reply.cases.map(c => `${c.name}  ${c.steps} steps since ${c.boundary}  ${c.file}`).join("\n"));
    return;
  }
  if (body.op === "encounter" || body.op === "redeliver") {
    if (!reply.encounters?.length) {
      throw new ServiceError(`No ${target}client has an encounter. Check ./rend live status`, { reply });
    }
    print(json, reply, reply.encounters.map(encounterText).join("\n"));
    return;
  }
  if (!reply.frames?.length) {
    throw new ServiceError(`No ${target}client answered. Check ./rend live status`, { reply });
  }
  print(json, reply, reply.frames.map(frameText).join("\n"));
  if (body.op === "verify" && !reply.frames.every((frame) => frame.proof?.ok)) process.exitCode = 1;
}

function statusText(status) {
  const revision = [`Revision ${status.revision ?? "unknown"}`];
  if (status.buildMs != null) revision.push(`build ${status.buildMs} ms`);
  if (status.presentMs != null) revision.push(`present ${status.presentMs} ms`);
  const lines = [
    `Preview  ${status.url}${status.paused ? "  paused" : ""}`,
    `Game     ${gameOf(status)}`,
    ...(isDuo(status) ? ["Players  2 in one world"] : []),
    `Targets  ${status.targets?.join(", ") ?? "unknown"}`,
    revision.join("  "),
    ...(status.clients?.length ? status.clients.map(frameText) : ["No client is connected yet."]),
  ];
  if (status.error) {
    lines.push(`Last edit failed. Revision ${status.revision} is still running.`, status.error);
  }
  return lines.join("\n");
}

// A new branch must match, and playing one must not change the original. Either world
// can differ once it is played on, so `worlds` reports differences without failing.
function failedWorldChecks(op, worlds) {
  return (worldChecks[op] ?? [])
    .filter((field) => worlds?.[field] !== true)
    .map((field) => `${field} is ${worlds?.[field] === false ? "false" : "missing"}`);
}

// What the server stored for one world. Leaves out any fact it did not report.
function storedLines(item, { phase = item?.phase } = {}) {
  const { receipts, owner, seats: held } = item ?? {};
  const facts = [];
  if (phase) facts.push(`phase ${nameOf(fractaraPhases, phase)}`);
  if (receipts !== undefined) facts.push(`${receipts} ${receipts === 1 ? "receipt" : "receipts"}`);
  if (owner !== undefined) facts.push(`owner ${owner === null ? "none" : (heroes[owner] ?? "unknown")}`);
  const players = held ? seats.map((seat) => {
    const { ground = "?", bag = "?", bolas = "?" } = held[seat] ?? {};
    return `${heroes[seat]} ground ${ground} bag ${bag} bolas ${bolas}`;
  }) : [];
  return [facts.join("  "), players.join("   ")].filter(Boolean).map((line) => `  ${line}`);
}

// The restore was checked once. The records are compared again for every reply.
function restoreLines({ branch, prefixMatched }) {
  if (!branch || typeof prefixMatched !== "boolean") return [];
  if (!prefixMatched) return ["  restore did NOT match the checkpoint"];
  return ["  restore matched the checkpoint"];
}

function worldText(op, { worlds, ms, note, checkpointNeedsUpdate }) {
  const { active, checkpoint, original, branch, matched, originalUnchanged, standby } = worlds ?? {};
  const done = {
    checkpoint: "Checkpoint saved",
    branch: "Both clients moved to a new branch",
    return: "Both clients returned to the original world",
  }[op];
  // The service sends null for something that does not exist yet.
  const row = (name, item, ...notes) => {
    const id = item === null ? "none" : (item?.id ?? "unknown");
    return [name.padEnd(10), id, ...notes.filter(Boolean)].join("  ");
  };
  const verdict = (value, yes, no) => typeof value === "boolean" && (value ? yes : no);
  const phase = checkpoint?.phase;
  const lines = done ? [`${done}${ms === undefined ? "" : ` in ${ms} ms`}.`] : [];
  if (note) lines.push(note);
  lines.push(
    row("Original", original, active === "original" && "live", verdict(originalUnchanged, "unchanged", "CHANGED")),
    ...storedLines(original),
    row("Branch", branch, active === "branch" && "live", verdict(matched, "records match", "records differ")),
    ...restoreLines(worlds ?? {}),
    ...storedLines(branch),
    row("Checkpoint", checkpoint, phase !== undefined && `phase ${nameOf(fractaraPhases, phase)}`),
    // The row above already shows its phase.
    ...storedLines(checkpoint, { phase: null }),
  );
  if (standbyStates.includes(standby)) lines.push(`${"Standby".padEnd(10)}  ${standby}`);
  const timed = checkpoint?.phase === "stunned" && checkpoint.stunUntil > 0;
  if (active === "branch") lines.push("Go back with ./rend live return");
  else if (checkpointNeedsUpdate) lines.push("The build changed. Save a new checkpoint with ./rend live checkpoint");
  else if (timed && checkpoint.stunUntil <= Date.now()) {
    lines.push("The saved stun expired. Save a new checkpoint with ./rend live checkpoint");
  } else if (checkpoint === null) lines.push("Save a checkpoint with ./rend live checkpoint");
  else if (checkpoint) {
    lines.push("Try another outcome with ./rend live branch" + (timed ? " before the stun ends" : ""));
  }
  return lines.join("\n");
}

// State word positions come from the checkpoint in docs/preview-protocol.md.
function wispwakeFields([, tick, score, streak, held, , helpOpen, rounds, progress, next]) {
  const fields = [`tick ${tick}`, `score ${score}`, `streak ${streak}`];
  fields.push(`rounds ${rounds}`, `progress ${progress}`, `next ${next}`);
  if (held) fields.push(`held ${held}`);
  if (helpOpen) fields.push("help open");
  return fields;
}

// Fractara is the only game with checkpoint schema 3. The word order and the codes
// of the panels and statuses come from examples/fractara/src/state.blood.
const fractaraSchema = 3;
const fractaraStatuses = ["connecting", "online", "offline", "error"];
const fractaraPanels = ["map", "chooser", "target", "drop", "bag", "profile", "guide"];
const fractaraPhases = ["ready", "stunned", "defeated", "collected"];
const fractaraRequests = ["none", "bolas", "attack", "pickup", "reconnect", "reset"];

// Accepts a code, or a name that the service already looked up.
const nameOf = (names, value) => names[value] ?? value ?? "unknown";

function fractaraFields(state) {
  const [
    , tick, bag, ground, held, , panel, selected, pending, , suspended, status, mob, loot, hp, maxHp,
    stun, life, maxLife, bolas, gold, , , hero, , , , , phase, error, , tall,
  ] = state;
  const fields = [`tick ${tick}`, nameOf(fractaraStatuses, status), `phase ${nameOf(fractaraPhases, phase)}`];
  fields.push(`panel ${nameOf(fractaraPanels, panel)}`);
  if (selected) {
    const known = [["hero", hero], ["foe", mob], ["loot", loot]].find(([, handle]) => handle === selected);
    fields.push(`selected ${known?.[0] ?? selected}`);
  }
  if (maxLife) fields.push(`life ${life}/${maxLife}`);
  if (maxHp) fields.push(`foe ${hp}/${maxHp}`);
  if (stun) fields.push(`stun ${stun} ticks`);
  fields.push(`bag ${bag}`, `ground ${ground}`, `bolas ${bolas}`, `gold ${gold}`);
  if (pending) fields.push(`waiting for ${nameOf(fractaraRequests, pending)}`);
  if (error) fields.push(`error ${error}`);
  if (held) fields.push(`held ${held}`);
  if (suspended) fields.push("suspended");
  if (tall) fields.push("tall");
  return fields;
}

function encounterText({ name, status, selected, phase, bag, ground, stored }) {
  const shown = [
    name.padEnd(8), nameOf(fractaraStatuses, status), `phase ${nameOf(fractaraPhases, phase)}`,
    `selected ${selected || "none"}`, `bag ${bag}`, `ground ${ground}`,
  ];
  const saved = stored ? `bag ${stored.bag}  ground ${stored.ground}  kills ${stored.kills}` : "unknown";
  return `${shown.join("  ")}\n  stored  ${saved}`;
}

function playText({ targets, actions, encounters, setupMs, ms, cases = [] }) {
  const count = actions.length === 1 ? "1 key" : `${actions.length} keys`;
  const lines = [`Played ${count} on ${targets.join(", ")} in ${ms} ms. Ready after ${setupMs} ms.`];
  const width = Math.max(5, ...actions.map(({ key }) => key.length));
  for (const { key, ms: keyMs, clients } of actions) {
    const accepted = clients.filter(({ command }) => command).map(({ name, command }) => `${name} ${command} accepted`);
    lines.push(`  ${[key.padEnd(width), `${keyMs} ms`, ...accepted].join("  ")}`);
  }
  lines.push(...encounters.map(encounterText));
  for (const { name, file, image } of cases) lines.push(`${name.padEnd(8)}  case ${file}`, `  screenshot ${image}`);
  return lines.join("\n");
}

function frameText({ name, state, paused, revision, hash, file, proof }) {
  const fields = [name.padEnd(8)];
  if (state) fields.push(...(state[0] === fractaraSchema ? fractaraFields(state) : wispwakeFields(state)));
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

export async function main(argv, expected) {
  const [verb, ...args] = argv;
  const known = Object.hasOwn(help, verb ?? "");
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(known ? help[verb] : `${help.dev}\n${help.live}`);
    return;
  }
  try {
    if (!known) throw new UsageError("Use ./rend dev or ./rend live");
    if (verb === "dev") await dev(parseDev(args), argv);
    else await live(parseLive(args), args.includes("--json"), expected);
  } catch (error) {
    const usage = error instanceof UsageError;
    process.exitCode = usage ? 2 : 1;
    // A fork's output is always JSON, including the reason it ended.
    if (args.includes("--json") || args.includes("fork")) print(true, { ...error.reply, ok: false, error: error.message });
    process.stderr.write(`rend: ${error.message}\n`);
    if (usage) process.stderr.write(`Run ./rend ${known ? verb : "dev"} --help for usage.\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main(process.argv.slice(2));
