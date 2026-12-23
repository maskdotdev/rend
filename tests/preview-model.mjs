// Walks every reachable state of a small live reload model. Each transition runs in the real coordinator,
// and what the hosts then show is compared with the model. Builds and host replies are scripted.
// Usage: node --test tests/preview-model.mjs
import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

const TICKS = 3; // hosts count ticks modulo this, which keeps the model finite
const GAMES = { A: "1", B: "1", C: "2", E: "f" }; // B changes only art, C also the game, E fails its replay check
const REVISIONS = ["A", "B", "C"], VERDICTS = ["accept", "refuse", "leave"];
// Replace only the compiler, replay worker, file watcher and native window. The queue,
// request matching, browser stream and command code are the real ones.
let world;
globalThis.previewWorld = () => world;
const real = (name) => new URL(`../tools/preview/${name}`, import.meta.url).href;
const stub = (from, source) => `data:text/javascript,${encodeURIComponent(`export * from "${from}";${source}`)}`;
const STUBS = {
  "./objects.mjs": "data:text/javascript,export const createPruner = () => () => {}",
  "node:fs": stub("node:fs", "export const watch = () => ({ on() {}, close() {} });"),
  "./build.mjs": stub(real("build.mjs"), `export const buildDesktop = async () => "desktop";
    export const createBuilder = () => async () => previewWorld().build();`),
  "./replay.mjs": stub(real("replay.mjs"), "export const replay = async (file) => previewWorld().replay(file);"),
  "./targets.mjs": stub(real("targets.mjs"), "export const openDesktop = async () => previewWorld().openDesktop();"),
};
registerHooks({
  resolve: (name, context, next) => context.parentURL?.startsWith(real("")) && name in STUBS
    ? { url: STUBS[name], shortCircuit: true } : next(name, context),
});
const { preview } = await import(real("preview.mjs"));
const { Target } = await import(real("targets.mjs"));

// Coordinator mistakes, planted between it and its hosts so that they do not depend on its source.
const FAULTS = {
  "a dropped rollback": (target, revision, send) => revision === world.action.revision ? send() : undefined,
  "an ignored refusal": (target, revision, send) => send().catch(() => {}),
  "a forgotten host": (target, revision, send) => target.name === "web" ? undefined : send(),
};
const request = Target.prototype.request;
Target.prototype.request = async function (type, body) {
  const send = () => request.call(this, type, body);
  if (!world.fault || type !== "load" || world.action.type !== "build") return send();
  return world.fault(this, letter(body.revision), send);
};

const letter = (revision) => revision ? revision[0].toUpperCase() : null;
const manifest = (name) => ({ revision: name.toLowerCase().repeat(16), game: GAMES[name].repeat(16) });

/// A host that switches only when it accepts, and keeps its game through a switch.
function createHost(name, reply, leave) {
  const host = { revision: null, tick: 0, notice: false, leave() { world.hosts[name] = null; leave(); } };
  host.receive = ({ type, id, revision, ticks, error }) => {
    if (type === "notice") host.notice = error !== null;
    if (type !== "load" && type !== "call") return;
    const verdict = type === "load" && letter(revision) === world.action.revision ? world.action[name] : "accept";
    if (verdict === "leave") return host.leave();
    if (verdict === "refuse" || (type === "call" && !host.revision)) {
      return reply({ type: "rejected", id, revision: host.revision ?? "", error: "refused" });
    }
    if (type === "load") host.revision = revision;
    else host.tick = (host.tick + ticks) % TICKS;
    const state = Array(32).fill(0).with(0, 1).with(1, host.tick);
    reply({ type: "frame", id, revision: host.revision, paused: true, state, hash: 1, draws: 1, activated: 0, command: 0 });
  };
  return world.hosts[name] = host;
}
function openDesktop() {
  const target = new Target("native", (message) => host.receive(message), () => {});
  const host = createHost("native", (receipt) => target.receive(receipt), () => target.close("window closed"));
  return target;
}
function openTab() {
  let key;
  const write = (text) => {
    const message = JSON.parse(text.slice("data: ".length));
    if (message.type === "hello") key = message.key; else host.receive(message);
  };
  const response = Object.assign(new EventEmitter(), { writeHead() {}, end() {}, write });
  const host = createHost("web", (receipt) => world.app.receive(key, receipt), () => response.emit("close"));
  return response;
}

/// Performs a path in a fresh coordinator and returns what its last action left behind.
async function run(path, fault) {
  const hosts = { native: null, web: null };
  const build = () => manifest(world.action.revision); // throws without a revision, like a compile error
  const replay = (file) => { if (file.includes(manifest("E").game)) throw new Error("fails its check"); };
  const app = preview({ root: "/", dir: "/", targets: ["native", "web"], paused: true, url: "" });
  const perform = {
    start: () => app.start(), build: () => app.request({ op: "reload" }),
    step: ({ target }) => app.request({ op: "step", target, ticks: 1 }),
    join: () => app.join(openTab()), close: ({ target }) => hosts[target].leave(),
  };
  let ok;
  for (const action of path) {
    world = { app, hosts, action, fault, build, replay, openDesktop };
    ok = await (async () => (await perform[action.type](action))?.ok ?? true)().catch(() => "failed");
    await new Promise((resolve) => setImmediate(resolve)); // joining returns before its load
  }
  const { revision, error, clients } = app.status();
  const show = (host) => host && { revision: letter(host.revision), tick: host.tick };
  const seen = { ok, native: show(hosts.native), web: show(hosts.web) }, notice = hosts.web?.notice ?? null;
  app.close();
  if (ok === "failed") return seen;
  const reported = Object.fromEntries(clients.map((c) => [c.name, { revision: letter(c.revision), tick: c.state[1] }]));
  return { ...seen, active: letter(revision), error: error !== null, notice, reported };
}

// The model. A host is null when closed, and has a null revision while it shows nothing.
function actions(state) {
  if (!state) return VERDICTS.map((native) => ({ type: "start", revision: "A", native }));
  const verdicts = (host, revision) => host && host.revision !== revision ? VERDICTS : ["accept"];
  const open = ["native", "web"].filter((name) => state[name]);
  return [
    ...REVISIONS.flatMap((revision) => verdicts(state.native, revision).flatMap((native) =>
      verdicts(state.web, revision).map((web) => ({ type: "build", revision, native, web })))),
    { type: "build", revision: null }, { type: "build", revision: "E" },
    ...(state.web ? [] : VERDICTS.map((web) => ({ type: "join", revision: state.active, web }))),
    ...open.map((target) => ({ type: "close", target })),
    ...(open.length === 2 ? [...open, "all"] : open).map((target) => ({ type: "step", target })),
  ];
}
function transition(state, action) {
  const { type, revision, target } = action, names = ["native", "web"];
  const after = structuredClone(state) ?? { native: null, web: null, active: "A", error: false };
  const opened = (verdict) => verdict === "leave" ? null : { revision: verdict === "accept" ? revision : null, tick: 0 };
  if (type === "start") after.native = opened(action.native);
  if (type === "close") after[target] = null;
  if (type === "step") {
    const hosts = names.filter((name) => target === "all" || target === name).map((name) => after[name]);
    for (const host of hosts) if (host.revision) host.tick = (host.tick + 1) % TICKS;
    return { ok: hosts.every((host) => host.revision !== null), after };
  }
  if (type === "join") {
    after.web = opened(action.web);
    after.error ||= action.web === "refuse";
  }
  if (type === "build") {
    if (!REVISIONS.includes(revision)) return { ok: true, after: { ...after, error: true } };
    // One refusal keeps every host on the active revision. A host that leaves has no say.
    after.error = names.some((name) => action[name] === "refuse");
    if (!after.error) after.active = revision;
    for (const name of names) {
      if (action[name] === "leave") after[name] = null;
      // A host stays blank only if it refused the active revision itself.
      else if (after[name] && !(action[name] === "refuse" && revision === state.active)) after[name].revision = after.active;
    }
  }
  return { ok: type !== "start" || action.native === "accept" || "failed", after };
}
function expected({ ok, after: { native, web, active, error } }) {
  if (ok === "failed") return { ok, native, web };
  const reported = Object.fromEntries(Object.entries({ native, web }).filter(([, host]) => host?.revision));
  return { ok, native, web, active, error, notice: web && error, reported };
}

/// Breadth first, so a failure has the shortest path. A failed start ends the session.
async function explore(fault) {
  const seen = new Set(["null"]), queue = [{ state: null, path: [] }], edges = {};
  for (const { state, path } of queue) {
    for (const action of actions(state)) {
      const next = transition(state, action), steps = [...path, action];
      const want = expected(next), got = await run(steps, fault);
      if (!isDeepStrictEqual(got, want)) return { failure: { steps, want, got } };
      edges[action.type] = (edges[action.type] ?? 0) + 1;
      const key = JSON.stringify(next.after);
      if (next.ok === "failed" || seen.has(key)) continue;
      queue.push({ state: next.after, path: steps });
      seen.add(key);
    }
  }
  return { states: seen.size, edges };
}

mock.method(console, "error", () => {}); // the coordinator logs every refusal
test("hosts agree with the model on every reachable transition", async () => {
  const { failure, ...counts } = await explore();
  assert.equal(failure, undefined, JSON.stringify(failure, null, 1));
  // Not started, then 3 active revisions x 4 native hosts x (5 tabs with an error or 4 without).
  assert.deepEqual(counts, { states: 109, edges: { start: 3, build: 1728, join: 72, close: 165, step: 228 } });
});
for (const [name, fault] of Object.entries(FAULTS)) {
  test(`${name} is detected`, async () => {
    assert.equal((await explore(fault)).failure?.steps.at(-1).type, "build");
  });
}
