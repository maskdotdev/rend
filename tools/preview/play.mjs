// Plays a list of keys for `./rend live play`. A key counts only once every client
// has used it, and once the server has accepted whatever request it sent.
import timers from "node:timers/promises"; // Tests cannot mock a named import.

// For a client to connect, or the server to answer an action.
const waitLimit = 60_000;
// For one world to open. Its gateway alone may take 180 seconds to start.
const worldLimit = 240_000;
const firstDelay = 20;
const maxDelay = 500;

// Checkpoint words and codes from examples/fractara/src/state.blood.
const PENDING = 8;
const SERIAL = 21;
const ONLINE = 1;
const OFFLINE = 2;

/**
 * Runs `keys` on every client that matches `target`. `call` sends one request to the
 * preview. A `Failure` carries the finished actions and the last encounters seen.
 * `limit`, in ms, replaces the deadline of every wait.
 */
export async function play({ target, keys, fresh, save }, call, Failure, limit) {
  const progress = { targets: [], actions: [], encounters: [] };
  const serials = new Map(); // The last request serial of each client.
  const heroes = new Map(); // Each client's character. Another one means another world.

  function checkClients(replies) {
    const names = replies.map(({ name }) => name).sort();
    if (names.join() !== progress.targets.join()) {
      throw new Failure(`The clients changed from ${progress.targets.join(", ")} to ${names.join(", ") || "none"}`);
    }
  }

  // Calls `check` until it returns a result. It returns nothing while there is more to wait for.
  async function poll(what, check, wait = waitLimit) {
    const deadline = Date.now() + (limit ?? wait);
    for (let delay = firstDelay; ; delay = Math.min(delay * 1.5, maxDelay)) {
      const result = await check();
      if (result) return result;
      if (Date.now() + delay > deadline) throw new Failure(`Timed out waiting for ${what}`);
      await timers.setTimeout(delay);
    }
  }

  async function connect() {
    const status = await call({ op: "status", target: "all" });
    if (status.game !== "fractara") {
      throw new Failure("play needs Fractara. Run ./rend dev --game fractara --restart");
    }
    const wanted = target === "all" ? status.targets : [target];
    const missing = wanted.find((name) => !status.targets.includes(name));
    if (missing) throw new Failure(`This preview was started without ${missing}`);
    progress.targets = await poll(`${wanted.join(" and ")} to connect. Check ./rend live status`, async () => {
      const { clients } = await call({ op: "status", target: "all" });
      const names = clients.map(({ name }) => name).filter((name) => wanted.some((want) => name.startsWith(want)));
      return wanted.every((want) => names.some((name) => name.startsWith(want))) && names.sort();
    });
  }

  // True once a client is online with nothing pending and its request, if any, was accepted.
  function isSettled(seat, serial, what) {
    const { name, requests, ids, status, pending } = seat;
    const request = requests?.find((entry) => entry.serial === serial);
    if (request?.status === "rejected" || request?.status === "failed") {
      throw new Failure(`${name}: ${request.command} was ${request.status} after ${what}. ${request.error ?? ""}`.trim());
    }
    if (serial !== undefined && requests?.at(-1)?.serial > serial) {
      throw new Failure(`${name} sent another request during ${what}`);
    }
    if (heroes.has(name) && ids && ids.hero !== heroes.get(name)) {
      throw new Failure(`${name} moved to another world during ${what}`);
    }
    // A pending reconnect or reset can still bring the client back. The first world clears
    // the client's `pending` as it opens, so an early reset may be pending only on the server.
    if (status >= OFFLINE && !pending && request?.status !== "pending") {
      throw new Failure(`${name} is offline at ${what}. ${seat.error ?? ""}`.trim() + "\nUse ./rend live key C to reconnect or --fresh to start a new hunt.");
    }
    const answered = serial === undefined || request?.status === "accepted";
    return answered && status === ONLINE && !pending && seat.online === true && Boolean(seat.stored && ids?.hero);
  }

  // `sent` maps a client to the serial that it is waiting for.
  async function settle(what, sent = new Map(), wait = waitLimit) {
    async function observe() {
      const { encounters } = await call({ op: "encounter", target });
      progress.encounters = encounters;
      checkClients(encounters);
      const settled = encounters.map((seat) => isSettled(seat, sent.get(seat.name), what)).every(Boolean);
      return settled && encounters;
    }
    // A report can arrive ahead of the final queued facts. Read again behind
    // those facts immediately. Back off only if a client is actually waiting.
    return poll(what, async () => (await observe()) && observe(), wait);
  }

  // Sends one input and returns what each client did with it.
  async function press(body, what) {
    const { frames } = await call({ ...body, target });
    checkClients(frames);
    return frames.map(({ name, activated, state }) => {
      if (!activated) throw new Failure(`${name} ignored ${what}. Check ./rend live inspect --target ${name}`);
      const serial = state[SERIAL];
      const expected = serials.get(name) + (state[PENDING] ? 1 : 0);
      if (serials.has(name) && serial !== expected) throw new Failure(`Another input reached ${name} before ${what}`);
      serials.set(name, serial);
      return { name, activated, ...(state[PENDING] && { serial }) };
    });
  }

  const sentBy = (clients) => new Map(clients.filter((c) => c.serial !== undefined).map((c) => [c.name, c.serial]));

  async function run() {
    const started = performance.now();
    let fromReset;
    await connect();
    if (fresh) {
      const sent = sentBy(await press({ op: "reset" }, "the reset"));
      if (sent.size !== progress.targets.length) throw new Failure("The reset did not reach the server");
      fromReset = Object.fromEntries(sent);
      // Right after a launch, the reset waits until the first world has opened or failed.
      await settle("the reset", sent, 2 * worldLimit);
    } else {
      await settle("the encounter to start", undefined, worldLimit);
      const { frames } = await call({ op: "inspect", target });
      checkClients(frames);
      for (const { name, state } of frames) serials.set(name, state[SERIAL]);
    }
    for (const { name, ids } of progress.encounters) heroes.set(name, ids.hero);

    const ready = performance.now();
    let encounters;
    for (const [i, key] of keys.entries()) {
      const what = `${key} (key ${i + 1} of ${keys.length})`;
      const began = performance.now();
      const clients = await press({ op: "key", key }, what);
      const sent = sentBy(clients);
      encounters = sent.size ? await settle(what, sent) : null;
      for (const client of clients) {
        const seat = encounters?.find(({ name }) => name === client.name);
        const request = seat?.requests.find(({ serial }) => serial === client.serial);
        if (request) client.command = request.command;
      }
      progress.actions.push({ key, ms: Math.round(performance.now() - began), clients });
    }
    encounters ??= await settle("the last key");
    const ms = Math.round(performance.now() - ready);
    if (save) {
      progress.cases = (await call({ op: "save", target, fromReset })).cases;
      checkClients(progress.cases);
    }
    for (const seat of encounters) {
      for (const field of ["bag", "ground"]) {
        if (seat[field] === seat.stored[field]) continue;
        const file = progress.cases?.find(c => c.name === seat.name)?.file;
        throw new Failure(`${seat.name} ${field} showed ${seat[field]}, storage has ${seat.stored[field]}.` +
          (file ? `\nReplay this failure with ./rend live replay "${file}"` : ""));
      }
    }
    return { ok: true, ...progress, setupMs: Math.round(ready - started), ms };
  }

  try {
    return await run();
  } catch (error) {
    error.reply = { ...error.reply, ...progress };
    throw error;
  }
}
