// Runs `./rend live play` against a fake two-player Fractara world.
// Usage: node --test tests/preview-duo-play.mjs
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { play } from "../tools/preview/play.mjs";

const PENDING = 8;
const SERIAL = 21;
const READY = 0;
const STUNNED = 1;
const DEFEATED = 2;
const COLLECTED = 3;
const DROP = 24;
const LAG = 3; // Polls before the teammate sees what the other player did.
const REQUESTS = { B: [1, "throw"], A: [2, "attack"], P: [3, "pickup"], C: [4, "reconnect"], reset: [5, "reset"] };
const FULL_RUN = ["T", "native:B", "web:A", "web:P"];

class Failure extends Error {}

function newSeat(name) {
  return {
    name, status: 1, online: true, partner: true, world: "world-0", pending: 0, serial: 0, phase: READY, hp: 90,
    bag: 0, ground: 0, error: null, requests: [], ids: { hero: `${name}-hero-0`, mob: "mob", loot: null },
    stored: { bag: 0, ground: 0, kills: 0 },
  };
}

/**
 * One world for two seats. The acting seat settles after two polls and its teammate
 * catches up `lag` polls later. `onCall` sees each request first and `onPoll` each
 * observation, so a test can bend either.
 */
function fake({ duo = true, lag = LAG, targets = ["native", "web"], onCall = () => {}, onPoll = () => {} } = {}) {
  const seats = ["native", "web"].map(newSeat);
  const calls = [];
  const later = []; // Steps that polls work off, one each.
  let worlds = 0;

  const enter = (seat, world) => Object.assign(seat, newSeat(seat.name), {
    world, serial: seat.serial, requests: seat.requests, ids: { hero: `${seat.name}-hero-${world}`, mob: "mob", loot: null },
  });

  // What the server does with a request, first for the player who sent it, then for the other.
  const outcomes = {
    B: [(seat) => (seat.phase = STUNNED), (mate) => (mate.phase = STUNNED)],
    A: [
      (seat) => {
        Object.assign(seat, { phase: DEFEATED, hp: 0, ground: DROP });
        seat.stored.ground = DROP;
        seat.ids.loot = "motes";
      },
      (mate) => Object.assign(mate, { phase: DEFEATED, hp: 0 }),
    ],
    P: [
      (seat) => {
        Object.assign(seat, { phase: COLLECTED, bag: DROP, ground: 0 });
        seat.stored = { bag: DROP, ground: 0, kills: 1 };
        seat.ids.loot = null;
      },
      (mate) => Object.assign(mate, { phase: COLLECTED }),
    ],
    C: [() => {}, () => {}],
  };

  function allows({ phase, hp, ground }, key) {
    if (key === "B") return phase === READY && hp > 0;
    if (key === "A") return phase === STUNNED;
    return key !== "P" || ground > 0;
  }

  function act(seat, key) {
    if (!allows(seat, key)) return 0;
    if (!REQUESTS[key]) return 7;
    const [pending, command] = REQUESTS[key];
    Object.assign(seat, { pending, serial: seat.serial + 1 });
    const request = { serial: seat.serial, command, status: "pending" };
    seat.requests.push(request);
    if (key === "reset") return 7;
    const mate = seats.find((other) => other !== seat);
    const [own, others] = outcomes[key];
    later.push(
      () => {},
      () => {
        own(seat);
        seat.pending = 0;
        request.status = "accepted";
      },
      ...Array(lag).fill(() => {}),
      () => others(mate),
    );
    return 7;
  }

  // One reset, or two that arrive together, moves both players into one new world.
  function reset(senders) {
    const world = `world-${++worlds}`;
    const moves = [...senders, ...seats.filter((seat) => !senders.includes(seat))];
    for (const seat of moves) {
      later.push(() => {}, () => {
        enter(seat, world);
        const request = seat.requests.at(-1);
        if (senders.includes(seat)) request.status = "accepted";
      });
    }
  }

  async function call(body) {
    calls.push(body);
    onCall(body, seats, calls);
    const chosen = seats.filter(({ name }) => body.target === "all" || name.startsWith(body.target));
    if (body.op === "status") {
      return { ok: true, game: "fractara", targets, clients: seats.map(({ name }) => ({ name })), ...(duo && { duo }) };
    }
    if (body.op === "encounter") {
      later.shift()?.();
      onPoll(seats, calls);
      return { ok: true, encounters: structuredClone(chosen) };
    }
    if (body.op === "save") return { ok: true, cases: chosen.map(({ name }) => ({ name, file: `${name}.rendcase` })) };
    const frames = chosen.map((seat) => {
      const activated = body.op === "inspect" ? 7 : act(seat, body.op === "key" ? body.key : body.op);
      const state = Array(32).fill(0);
      state[PENDING] = seat.pending;
      state[SERIAL] = seat.serial;
      return { name: seat.name, activated, state };
    });
    if (body.op === "reset") reset(chosen);
    return { ok: true, frames };
  }
  return { call, calls, seats };
}

const run = (service, options, limit = 5000) =>
  play({ target: "all", keys: FULL_RUN, fresh: false, save: false, ...options }, service.call, Failure, limit);
const pressed = ({ calls }) => calls.filter(({ op }) => op === "key").map(({ target, key }) => `${target}:${key}`);
const changedWorld = ({ calls }) => calls.some(({ op }) => op === "key" || op === "reset");
const after = (key, change) => (seats, calls) => {
  if (calls.some((body) => body.key === key)) change(seats);
};

test("each move reaches its own player and the teammate sees the result first", async () => {
  const service = fake({
    onCall({ op, key }, [native, web]) {
      if (op !== "key") return;
      if (key === "A") assert.equal(web.phase, STUNNED);
      if (key === "P") assert.equal(native.hp, 0, "native has not seen the kill");
    },
  });
  const result = await run(service, { save: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.targets, ["native", "web"]);
  assert.deepEqual(pressed(service), ["all:T", "native:B", "web:A", "web:P"]);
  assert.deepEqual(result.actions.map(({ key, clients }) => [key, clients]), [
    ["T", [{ name: "native", activated: 7 }, { name: "web", activated: 7 }]],
    ["native:B", [{ name: "native", activated: 7, serial: 1, command: "throw" }]],
    ["web:A", [{ name: "web", activated: 7, serial: 1, command: "attack" }]],
    ["web:P", [{ name: "web", activated: 7, serial: 2, command: "pickup" }]],
  ]);
  assert.deepEqual(result.encounters.map(({ stored }) => stored.bag), [0, DROP]);
  assert.deepEqual(result.cases.map(({ name }) => name), ["native", "web"]);
});

test("a teammate that never sees the result stops the run", async () => {
  for (const [keys, message] of [
    [["native:B", "web:A"], /Timed out waiting for native:B \(key 1 of 2\)\. web has not seen the stun/],
    [["web:B", "web:A", "web:P"], /Timed out waiting for web:A \(key 2 of 3\)\. native has not seen the kill/],
  ]) {
    const blind = keys.length === 2 ? { phase: READY } : { phase: STUNNED, hp: 0 };
    const service = fake({ onPoll: ([native, web]) => Object.assign(keys.length === 2 ? web : native, blind) });
    await assert.rejects(run(service, { keys }, 300), message);
    assert.equal(pressed(service).length, keys.length - 1);
  }
});

test("a stun that wears off still counts once each player has seen it", async () => {
  let seen = 0;
  const service = fake({
    // Play reads a settled world twice. The stun is gone by the second time.
    onPoll(seats) {
      if (seats.every(({ phase }) => phase === STUNNED) && ++seen === 2) for (const seat of seats) seat.phase = READY;
    },
  });
  assert.equal((await run(service, { keys: ["native:B"] })).ok, true);
});

test("a move without its player, or with a wrong one, never touches the world", async () => {
  const cases = [
    [{}, { keys: ["T", "B"] }, /^Choose who presses B: native:B or web:B$/],
    [{}, { keys: ["A"] }, /Choose who presses A/],
    [{}, { keys: ["P"] }, /Choose who presses P/],
    [{}, { keys: ["Enter"] }, /Choose who presses Enter/],
    [{}, { keys: ["T", "ios:B"] }, /Invalid move 'ios:B'/],
    [{}, { keys: ["native:"] }, /Invalid move 'native:'/],
    [{}, { keys: ["web:BA"] }, /Invalid move 'web:BA'/],
    [{}, { target: "native" }, /^native:B already names its player\. Remove --target native$/],
    [{ duo: false }, {}, /^native:B needs a two-player world\. Run \.\/rend dev --duo --restart$/],
    [{ targets: ["native"] }, {}, /started without web/],
  ];
  for (const [world, options, message] of cases) {
    const service = fake(world);
    await assert.rejects(run(service, { ...options, fresh: true }), { message });
    assert.ok(!changedWorld(service), String(message));
  }
});

test("solo play still sends B to every client", async () => {
  const service = fake({ duo: false, onPoll: (seats) => seats.forEach((seat) => { delete seat.world; delete seat.partner; }) });
  assert.equal((await run(service, { keys: ["T", "B"] })).ok, true);
  assert.deepEqual(pressed(service), ["all:T", "all:B"]);
});

test("--target sends plain keys to one player but still watches both", async () => {
  const service = fake();
  const result = await run(service, { target: "web", keys: ["T", "B", "A", "P"], save: true });
  assert.deepEqual(result.targets, ["web"]);
  assert.deepEqual(pressed(service), ["web:T", "web:B", "web:A", "web:P"]);
  assert.deepEqual(result.encounters.map(({ name }) => name), ["native", "web"]);
  assert.deepEqual(result.cases.map(({ name }) => name), ["web"]);
});

test("a fresh run resets both players into one new world", async () => {
  const service = fake();
  const result = await run(service, { fresh: true, save: true });
  assert.deepEqual(service.calls.filter(({ op }) => op === "reset"), [{ op: "reset", target: "all" }]);
  assert.deepEqual(service.calls.at(-1).fromReset, { native: 1, web: 1 });
  assert.deepEqual(result.encounters.map(({ world }) => world), ["world-1", "world-1"]);
});

test("a reset by one player waits for the other to follow, even from offline", async () => {
  const service = fake();
  Object.assign(service.seats[1], { status: 2, online: false, error: "Gateway closed" });
  const result = await run(service, { target: "native", keys: ["T", "B"], fresh: true, save: true });
  assert.deepEqual(service.calls.filter(({ op }) => op === "reset"), [{ op: "reset", target: "native" }]);
  assert.deepEqual(service.calls.at(-1).fromReset, { native: 1 });
  assert.deepEqual(result.encounters.map(({ world }) => world), ["world-1", "world-1"]);
  assert.deepEqual(result.encounters[1].requests, []);

  const left = fake({ onPoll: ([, web]) => (web.world = "world-0") });
  await assert.rejects(run(left, { target: "native", keys: ["T"], fresh: true }, 300),
    /Timed out waiting for the reset\. web has not followed native to the new world/);
  assert.deepEqual(pressed(left), []);
});

test("conflicting players are refused before the first key", async () => {
  const cases = [
    [([, web]) => (web.world = "branch"), /native and web are in different worlds/],
    [([native, web]) => (web.ids.hero = native.ids.hero), /control the same character/],
    [(seats) => seats.forEach((seat) => (seat.ids.loot = "motes")), /own the same drop/],
    [([, web]) => Object.assign(web, { status: 2, error: "Gateway closed" }), /^web is offline[^]*Gateway closed/],
    [([native]) => (native.partner = false), /Timed out[^]*native does not see its partner online/],
    [([, web]) => delete web.world, /Timed out[^]*web has not reported its world/],
  ];
  for (const [change, message] of cases) {
    const service = fake({ onPoll: change });
    await assert.rejects(run(service, {}, 100), { message });
    assert.deepEqual(pressed(service), []);
  }

  const crowded = fake();
  crowded.seats.push(newSeat("web-2"));
  await assert.rejects(run(crowded), /exactly one web client/);
});

test("a branch, a reset or a teammate's own input stops the run", async () => {
  const cases = [
    // A branch restores the same characters, so only the world id differs.
    [(seats) => seats.forEach((seat) => (seat.world = "branch")), /native moved to another world during native:B/],
    [([, web]) => (web.ids.hero = "someone else"), /web moved to another world during native:B/],
    [([, web]) => web.requests.push({ serial: 9, command: "attack", status: "accepted" }), /web sent another request/],
    [([, web]) => Object.assign(web, { status: 2 }), /web is offline at native:B/],
    [([, web]) => (web.stored.bag = 5), /web's stored bag changed from 0 to 5 during native:B/],
    [(seats) => seats.pop(), /clients changed from native, web to native/],
  ];
  for (const [change, message] of cases) {
    const service = fake({ onPoll: after("B", (seats) => seats.length > 1 && change(seats)) });
    await assert.rejects(run(service), message);
    assert.deepEqual(pressed(service), ["all:T", "native:B"]);
  }
});

test("only the player who owns the drop can pick it up", async () => {
  const service = fake();
  await assert.rejects(run(service, { keys: ["native:B", "web:A", "native:P"] }), (error) => {
    assert.match(error.message, /^The drop belongs to web, so native cannot use native:P \(key 3 of 3\)$/);
    assert.deepEqual(error.reply.actions.map(({ key }) => key), ["native:B", "web:A"]);
    return true;
  });
  assert.deepEqual(pressed(service), ["native:B", "web:A"]);
});

test("a reconnect waits until the teammate sees its partner again", async () => {
  let polls = 0;
  const service = fake({
    onPoll: after("C", ([native]) => (native.partner = ++polls > 6)),
    onCall({ op, key }, [native]) {
      if (op === "key" && key === "B") assert.ok(native.partner, "pressed while the partner was away");
    },
  });
  assert.equal((await run(service, { keys: ["web:C", "native:B"] })).ok, true);
});
