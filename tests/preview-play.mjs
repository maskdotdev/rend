// Runs `./rend live play` against a fake Fractara preview that answers over several polls.
// Usage: node --test tests/preview-play.mjs
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import timers from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { play } from "../tools/preview/play.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const PENDING = 8;
const SERIAL = 21;
const REQUESTS = { B: [1, "throw"], A: [2, "attack"], P: [3, "pickup"], C: [4, "reconnect"], reset: [5, "reset"] };

class Failure extends Error {
  constructor(message, { reply } = {}) {
    super(message);
    this.reply = reply;
  }
}

function newSeat(name) {
  return {
    name, status: 1, online: true, pending: 0, serial: 0, phase: 0, panel: 0, selected: null, bag: 0, ground: 0,
    error: null, requests: [], ids: { hero: `${name}-hero`, mob: `${name}-mob`, loot: null },
    stored: { bag: 0, ground: 0, kills: 0 },
  };
}

/**
 * A server that shows a request as pending for one poll, reports it accepted while the
 * client still waits, and only then lets the client settle. Hooks bend one step of that,
 * and `ready` can hold the next one back.
 */
function fake(names = ["native", "web"],
  { activated = () => 7, answer = () => "accepted", onCall = () => {}, ready = () => true } = {}) {
  const seats = names.map(newSeat);
  const calls = [];
  const work = new Map();

  function press(seat, key) {
    const used = activated(seat, key);
    if (used && REQUESTS[key]) {
      const [pending, command] = REQUESTS[key];
      Object.assign(seat, { pending, serial: seat.serial + 1 });
      const request = { serial: seat.serial, command, status: "pending" };
      const status = answer(seat, key);
      work.set(seat, [
        () => seat.requests.push(request),
        () => {
          request.status = status;
          if (status !== "accepted") request.error = "The mob resisted the bolas";
          if (key === "reset") seat.ids = { ...seat.ids, hero: `${seat.name}-hero-${seat.serial}` };
        },
        () => Object.assign(seat, { pending: 0, status: 1 }),
      ]);
    }
    const state = Array(32).fill(0);
    state[PENDING] = seat.pending;
    state[SERIAL] = seat.serial;
    return { name: seat.name, activated: used, command: seat.pending, state };
  }

  async function call(body) {
    calls.push(body);
    onCall(body, seats, calls);
    const chosen = seats.filter(({ name }) => body.target === "all" || name.startsWith(body.target));
    if (body.op === "status") {
      return { ok: true, game: "fractara", targets: names, clients: seats.map(({ name }) => ({ name })) };
    }
    if (body.op === "encounter") {
      for (const seat of chosen.filter(ready)) work.get(seat)?.shift()?.();
      return { ok: true, encounters: structuredClone(chosen) };
    }
    if (body.op === "save") {
      return { ok: true, cases: chosen.map(({ name }) => ({ name, file: `${name}.rendcase`, image: `${name}.png` })) };
    }
    return { ok: true, frames: chosen.map((seat) => press(seat, body.op === "key" ? body.key : body.op)) };
  }
  return { call, calls, seats };
}

// A null limit keeps the real deadlines.
const run = (service, options, limit = 5000) =>
  play({ target: "all", keys: ["T"], fresh: false, save: false, ...options }, service.call, Failure, limit);
const keysOf = ({ calls }) => calls.filter(({ op }) => op === "key").map(({ key }) => key);

test("each request is accepted and settled before the next key", async () => {
  const service = fake(undefined, {
    onCall({ op }, seats) {
      if (op === "key" || op === "save") assert.ok(seats.every(({ pending }) => !pending), "a request is unanswered");
    },
  });
  const result = await run(service, { keys: ["T", "B", "A", "P", "C", "I"], save: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.targets, ["native", "web"]);
  assert.deepEqual(keysOf(service), ["T", "B", "A", "P", "C", "I"]);
  assert.deepEqual(result.actions.map(({ clients }) => clients[1]), [
    { name: "web", activated: 7 },
    { name: "web", activated: 7, serial: 1, command: "throw" },
    { name: "web", activated: 7, serial: 2, command: "attack" },
    { name: "web", activated: 7, serial: 3, command: "pickup" },
    { name: "web", activated: 7, serial: 4, command: "reconnect" },
    { name: "web", activated: 7 },
  ]);
  assert.ok(result.encounters.every(({ pending, requests }) => !pending && requests.length === 4));
  assert.ok(Number.isInteger(result.ms) && Number.isInteger(result.setupMs));
  assert.deepEqual(result.cases.map(({ name }) => name), ["native", "web"]);
  assert.ok(!service.calls.some(({ op }) => op === "reset"));
  assert.equal(service.calls.at(-1).op, "save");
});

test("the first key waits for a client that is still starting", async () => {
  let polls = 0;
  const service = fake(["native"], {
    onCall({ op }, [seat]) {
      if (op === "encounter") polls++;
      // The client can look online before the server has reported everything.
      seat.status = polls < 3 ? 0 : 1;
      seat.stored = polls < 5 ? null : { bag: 0, ground: 0, kills: 0 };
      if (op === "key") assert.ok(polls >= 6, "played too early");
    },
  });
  assert.equal((await run(service, { target: "native" })).ok, true);
  assert.deepEqual(keysOf(service), ["T"]);
});

test("a fresh recording starts at its own reset and survives a failed inventory assertion", async () => {
  const service = fake(["native"]);
  service.seats[0].serial = 7;
  service.seats[0].bag = 42;
  service.seats[0].stored.bag = 21;
  await assert.rejects(run(service, { fresh: true, save: true }), error => {
    assert.match(error.message, /bag showed 42, storage has 21/);
    assert.equal(error.reply.cases[0].file, "native.rendcase");
    return true;
  });
  assert.deepEqual(service.calls.at(-1).fromReset, { native: 8 });
});

test("a late web client is waited for and a missing target is refused", async () => {
  const service = fake();
  const [native, web] = service.seats.splice(0);
  service.seats.push(native);
  setTimeout(() => service.seats.push(web), 120);
  assert.deepEqual((await run(service)).targets, ["native", "web"]);

  await assert.rejects(run(fake(["native"]), { target: "web" }), /started without web/);
  const absent = fake();
  absent.seats.pop();
  await assert.rejects(run(absent, {}, 100), /Timed out waiting for native and web to connect/);
});

test("an ignored key stops the run and keeps the finished actions", async () => {
  const service = fake(undefined, { activated: (seat, key) => (key === "A" && seat.name === "web" ? 0 : 7) });
  await assert.rejects(run(service, { keys: ["B", "A", "P"], save: true }), (error) => {
    assert.ok(error instanceof Failure);
    assert.match(error.message, /^web ignored A \(key 2 of 3\)/);
    assert.deepEqual(error.reply.actions.map(({ key }) => key), ["B"]);
    assert.equal(error.reply.encounters.length, 2);
    return true;
  });
  assert.deepEqual(keysOf(service), ["B", "A"]);
  assert.ok(!service.calls.some(({ op }) => op === "save"));
});

test("a rejected request stops the run with the server's reason", async () => {
  for (const status of ["rejected", "failed"]) {
    const service = fake(["native"], { answer: () => status });
    await assert.rejects(run(service, { keys: ["B", "A"] }),
      { message: `native: throw was ${status} after B (key 1 of 2). The mob resisted the bolas` });
    assert.deepEqual(keysOf(service), ["B"]);
  }
});

test("an older accepted request cannot answer a new one", async (t) => {
  for (const options of [{ keys: ["B"] }, { fresh: true }]) {
    const service = fake(["native"], { answer: () => "pending" });
    const [seat] = service.seats;
    seat.serial = 1;
    seat.requests.push({ serial: 1, command: options.fresh ? "reset" : "throw", status: "accepted" });
    // The client itself looks settled again. Only the report is still open.
    const { error } = await onFakeClock(t, () => run(service, options, 1500));
    assert.match(error.message, /Timed out waiting for/);
    assert.equal(seat.pending, 0);
    assert.deepEqual(keysOf(service), options.fresh ? [] : ["B"]);
  }
});

test("fresh resets once, even from an offline world", async () => {
  const offline = (service) => Object.assign(service.seats[0], { status: 2, online: true, error: "Gateway closed" });
  const stuck = fake(["native"]);
  offline(stuck);
  await assert.rejects(run(stuck), /native is offline[^]*Gateway closed[^]*--fresh/);
  assert.deepEqual(keysOf(stuck), []);

  const service = fake(["native"]);
  offline(service);
  const result = await run(service, { keys: ["T", "B"], fresh: true });
  assert.equal(service.calls.filter(({ op }) => op === "reset").length, 1);
  assert.deepEqual(result.encounters[0].requests.map(({ command }) => command), ["reset", "throw"]);

  const ignored = fake(["native"], { activated: (_, key) => (key === "reset" ? 0 : 7) });
  await assert.rejects(run(ignored, { fresh: true }), /native ignored the reset/);
});

// Advance by exactly what the poller asked to wait. No timer or event loop turn per tick.
async function onFakeClock(t, start) {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const pause = t.mock.method(timers, "setTimeout", async (delay) => {
    if (Date.now() > 600_000) throw Error("The poller never stopped");
    t.mock.timers.tick(Math.ceil(delay));
  });
  try {
    const outcome = await start().then((result) => ({ result }), (error) => ({ error }));
    return { ...outcome, seconds: Date.now() / 1000 };
  } finally {
    pause.mock.restore();
    t.mock.timers.reset();
  }
}

const KEYS = ["T", "B", "A", "P", "C", "I"];
const closedWorld = { status: 0, online: false, stored: null };
const openWorld = { status: 1, online: true, stored: { bag: 0, ground: 0, kills: 0 } };
const failedWorld = { status: 2, online: false, stored: null, error: "The gateway exited early" };

test("a cold world may take minutes to open", async (t) => {
  const service = fake(["native"], {
    onCall({ op }, [seat]) {
      if (op === "encounter" && !seat.serial) Object.assign(seat, Date.now() < 200_000 ? closedWorld : openWorld);
    },
  });
  const { result, error, seconds } = await onFakeClock(t, () => run(service, { keys: KEYS, save: true }, null));
  assert.ifError(error);
  assert.ok(seconds >= 200 && seconds < 210, `${seconds} s`);
  assert.equal(result.actions.length, KEYS.length);
  assert.ok(!service.calls.some(({ op }) => op === "reset"));
});

test("a reset sent before the first world opens waits for the second", async (t) => {
  const firstEnds = 200_000;
  const secondOpens = 400_000;
  for (const first of [openWorld, failedWorld]) {
    const service = fake(["native"], {
      // The server takes up the reset only once the first world has opened or failed.
      ready: ({ requests }) => Date.now() >= (requests.length ? secondOpens : firstEnds),
      onCall({ op }, [seat]) {
        const [reset] = seat.requests;
        if (op !== "encounter" || reset?.status === "accepted") return;
        // The first world has already cleared the client's pending reset.
        Object.assign(seat, !reset && Date.now() >= firstEnds ? first : closedWorld, { pending: 0 });
        if (Date.now() >= secondOpens) Object.assign(seat, openWorld, { status: 0 });
      },
    });
    const options = { keys: KEYS, fresh: true, save: true };
    const { result, error, seconds } = await onFakeClock(t, () => run(service, options, null));
    assert.ifError(error);
    assert.ok(seconds >= 400 && seconds < 410, `${seconds} s`);
    assert.deepEqual(keysOf(service), KEYS);
    assert.equal(service.calls.filter(({ op }) => op === "reset").length, 1);
    assert.deepEqual(service.calls.at(-1).fromReset, { native: 1 });
    assert.equal(result.encounters[0].ids.hero, "native-hero-1");
  }
});

test("each wait has its own deadline unless the caller sets one", async (t) => {
  const absent = () => {
    const service = fake();
    service.seats.pop();
    return service;
  };
  const closed = () => fake(["native"], { onCall: (_, [seat]) => Object.assign(seat, closedWorld) });
  const unanswered = () => fake(["native"], { answer: () => "pending" });
  const cases = [
    [absent, {}, "native and web to connect", 60],
    [closed, {}, "the encounter to start", 240],
    [unanswered, { fresh: true }, "the reset", 480],
    [unanswered, { keys: ["B"] }, "B (key 1 of 1)", 60],
  ];
  for (const [service, options, what, usual] of cases) {
    for (const [limit, deadline] of [[null, usual], [5000, 5]]) {
      const { error, seconds } = await onFakeClock(t, () => run(service(), options, limit));
      assert.ok(error?.message.startsWith(`Timed out waiting for ${what}`), String(error));
      // It stops early if the next poll, at most half a second away, would be too late.
      assert.ok(Math.abs(seconds - deadline) < 1, `${what} took ${seconds} s, not ${deadline}`);
    }
  }
});

test("a changed client, world or input stops the run", async () => {
  const afterThrow = (change) => fake(undefined, {
    onCall({ op }, seats, calls) {
      if (op === "encounter" && calls.some(({ key }) => key === "B")) change(seats);
    },
  });
  const cases = [
    [(seats) => seats.splice(1), /clients changed from native, web to native/],
    [([, web]) => (web.ids.hero = "someone else"), /web moved to another world/],
    [([, web]) => web.requests.push({ serial: 9, command: "attack", status: "accepted" }), /web sent another request/],
  ];
  for (const [change, message] of cases) await assert.rejects(run(afterThrow(change), { keys: ["B"] }), message);

  const touched = fake(["native"], { onCall: ({ op }, [seat]) => { if (op === "key") seat.serial++; } });
  await assert.rejects(run(touched), /Another input reached native/);
});

test("play needs Fractara and passes on a lost preview", async () => {
  const call = async () => ({ ok: true, game: "wispwake", targets: ["native"], clients: [] });
  await assert.rejects(run({ call }), /play needs Fractara/);
  const service = fake(["native"], {
    onCall({ op }) { if (op === "key") throw new Failure("Lost the connection", { reply: { ok: false } }); },
  });
  await assert.rejects(run(service), (error) => {
    assert.equal(error.message, "Lost the connection");
    assert.deepEqual(error.reply.targets, ["native"]);
    return true;
  });
});

// Runs the real command in a private checkout. `service` answers its requests, if there is one.
async function rend(t, service) {
  mkdirSync(join(project, ".rend"), { recursive: true });
  const root = mkdtempSync(join(project, ".rend/preview-play-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools/preview"), { recursive: true });
  mkdirSync(join(root, ".rend/preview"), { recursive: true });
  for (const file of ["cli.mjs", "play.mjs"]) {
    copyFileSync(join(project, "tools/preview", file), join(root, "tools/preview", file));
  }
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    response.end(JSON.stringify(await service.call(JSON.parse(text))));
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  writeFileSync(join(root, ".rend/preview/session.json"), JSON.stringify({ pid: 1, url, token: "fake" }));
  return (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "tools/preview/cli.mjs"), "live", ...args], {
      env: { PATH: "" }, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

test("the command prints JSON or a summary", async (t) => {
  const service = fake(undefined, { activated: (_, key) => (key === "Z" ? 0 : 7) });
  const live = await rend(t, service);
  const json = await live("play", "t", "B", "--target", "native", "--save", "--json");
  assert.equal(json.code, 0, json.err);
  const result = JSON.parse(json.out);
  assert.deepEqual([result.ok, result.targets, result.cases.length], [true, ["native"], 1]);
  assert.deepEqual(result.actions.map(({ key }) => key), ["T", "B"]);
  assert.ok(service.calls.every(({ op, target }) => op === "status" || target === "native"));

  const text = await live("play", "C", "--save");
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /^Played 1 key on native, web in \d+ ms\. Ready after \d+ ms\.$/m);
  assert.match(text.out, /^ +C +\d+ ms +native reconnect accepted +web reconnect accepted$/m);
  assert.match(text.out, /^web +online .*\n +stored +bag 0/m);
  assert.match(text.out, /^web +case web\.rendcase\n +screenshot web\.png$/m);

  const failed = await live("play", "T", "Z", "--json");
  assert.equal(failed.code, 1);
  assert.match(failed.err, /^rend: native ignored Z \(key 2 of 2\)/);
  const reply = JSON.parse(failed.out);
  assert.equal(reply.ok, false);
  assert.deepEqual(reply.actions.map(({ key }) => key), ["T"]);
});

test("help and invalid usage never contact the preview", async (t) => {
  const service = fake();
  const live = await rend(t, service);
  const help = await live("--help");
  assert.equal(help.code, 0);
  assert.match(help.out, /^ {2}play KEY\.\.\. /m);
  assert.match(help.out, /\.\/rend live play T B A P C I --target native --save --json/);

  const cases = [
    [["play"], /1 to 64 keys/], [["play", ...Array(65).fill("I")], /1 to 64 keys/],
    [["play", "T", "3"], /The key must be/], [["play", "R"], /\.\/rend live reset/],
    [["play", "T", "--target", "ios"], /native and web only/], [["play", "T", "--target", "phone"], /Choose --target/],
    [["play", "T", "--tick", "1"], /play does not accept --tick/], [["key", "T", "--fresh"], /key does not accept --fresh/],
    [["encounter", "--save"], /encounter does not accept --save/],
  ];
  for (const [args, message] of cases) {
    const { code, out, err } = await live(...args);
    assert.equal(code, 2, args.join(" "));
    assert.equal(out, "");
    assert.match(err, message);
  }
  assert.equal(service.calls.length, 0);
});
