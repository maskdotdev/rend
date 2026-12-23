// Plays a list of keys for `./rend live play`. A key counts only once every client
// has used it, and once the server has accepted whatever request it sent.
// In a two-player world, `native:B` moves one player and the other must see the result.
import timers from "node:timers/promises"; // Tests cannot mock a named import.

// For a client to connect, or the server to answer an action.
const waitLimit = 60_000;
// For one world to open. Its gateway alone may take 180 seconds to start.
const worldLimit = 240_000;
const firstDelay = 20;
const maxDelay = 200;

// Checkpoint words and codes from examples/fractara/src/state.blood.
const PENDING = 8;
const SERIAL = 21;
const ONLINE = 1;
const OFFLINE = 2;

// Encounter phases from examples/fractara/src/logic.blood.
const STUNNED = 1;
const DEFEATED = 2;
const COLLECTED = 3;

const PLAYERS = ["native", "web"];
const MOVE = /^(native|web):([A-Z12]|Enter|Esc)$/;
// Two players must not both send these. Enter stands for whichever of them is next.
const ONE_PLAYER_KEYS = ["B", "A", "P", "Enter"];

// Splits `native:B` into its player and key. Any other key goes to `target`.
function parseMoves(keys, target, duo, Failure) {
  return keys.map((label) => {
    if (label.includes(":")) {
      const [, to, key] = MOVE.exec(label) ?? [];
      if (!key) throw new Failure(`Invalid move '${label}'. Use native:KEY or web:KEY, for example native:B`);
      if (!duo) throw new Failure(`${label} needs a two-player world. Run ./rend dev --duo --restart`);
      if (target !== "all") throw new Failure(`${label} already names its player. Remove --target ${target}`);
      return { label, to, key };
    }
    if (duo && target === "all" && ONE_PLAYER_KEYS.includes(label)) {
      throw new Failure(`Choose who presses ${label}: ${PLAYERS.map((name) => `${name}:${label}`).join(" or ")}`);
    }
    return { label, to: target, key: label };
  });
}

/**
 * Runs `keys` on every client that matches `target`. `call` sends one request to the
 * preview. A `Failure` carries the finished actions and the last encounters seen.
 * `limit`, in ms, replaces the deadline of every wait.
 */
export async function play({ target, keys, fresh, save }, call, Failure, limit) {
  const progress = { targets: [], actions: [], encounters: [] };
  const serials = new Map(); // The last request serial of each client.
  const heroes = new Map(); // Each client's character. Another one means another world.
  let duo = false;
  let moves = [];
  let watched = []; // Every client observed. With two players, that includes one not in `targets`.
  let world; // The id of the two players' world, once they are known to share it.
  let holdup = ""; // What the current wait still lacks. Only two players set it.

  const namesFor = (to) => watched.filter((name) => to === "all" || name.startsWith(to));

  function checkClients(replies, expected) {
    const names = replies.map(({ name }) => name).sort();
    if (names.join() !== expected.join()) {
      throw new Failure(`The clients changed from ${expected.join(", ")} to ${names.join(", ") || "none"}`);
    }
  }

  function waitFor(reason) {
    holdup = `. ${reason}`;
    return false;
  }

  // Calls `check` until it returns a result. It returns nothing while there is more to wait for.
  async function poll(what, check, wait = waitLimit, cap = maxDelay) {
    const deadline = Date.now() + (limit ?? wait);
    holdup = "";
    for (let delay = firstDelay; ; delay = Math.min(delay * 1.5, cap)) {
      const result = await check();
      if (result) return result;
      if (Date.now() + delay > deadline) throw new Failure(`Timed out waiting for ${what}${holdup}`);
      await timers.setTimeout(delay);
    }
  }

  async function connect() {
    const status = await call({ op: "status", target: "all" });
    if (status.game !== "fractara") {
      throw new Failure("play needs Fractara. Run ./rend dev --game fractara --restart");
    }
    duo = status.duo === true;
    moves = parseMoves(keys, target, duo, Failure);
    // Even a move by one player needs the other one there to see it.
    const wanted = duo ? PLAYERS : target === "all" ? status.targets : [target];
    const missing = wanted.find((name) => !status.targets.includes(name));
    if (missing) throw new Failure(`This preview was started without ${missing}`);
    watched = await poll(`${wanted.join(" and ")} to connect. Check ./rend live status`, async () => {
      const { clients } = await call({ op: "status", target: "all" });
      const names = clients.map(({ name }) => name).filter((name) => wanted.some((want) => name.startsWith(want)));
      const extra = duo && wanted.find((want) => names.filter((name) => name.startsWith(want)).length > 1);
      if (extra) throw new Failure(`Two players need exactly one ${extra} client. Close the extra one`);
      return wanted.every((want) => names.some((name) => name.startsWith(want))) && names.sort();
    });
    progress.targets = namesFor(target);
  }

  // True once a client is online with nothing pending and its request, if any, was accepted.
  function isSettled(seat, serial, what) {
    const { name, requests, ids, status, pending } = seat;
    const request = requests?.find((entry) => entry.serial === serial);
    if (request?.status === "rejected" || request?.status === "failed") {
      throw new Failure(`${name}: ${request.command} was ${request.status} after ${what}. ${request.error ?? ""}`.trim());
    }
    // An idle teammate must not have sent anything either.
    const latest = serial ?? (duo ? serials.get(name) : undefined);
    if (latest !== undefined && requests?.at(-1)?.serial > latest) {
      throw new Failure(`${name} sent another request during ${what}`);
    }
    if (heroes.has(name) && ids && ids.hero !== heroes.get(name)) {
      throw new Failure(`${name} moved to another world during ${what}`);
    }
    // A branch may keep the same characters. Only the world's own id tells it from the original.
    if (world && seat.world && seat.world !== world) {
      throw new Failure(`${name} moved to another world during ${what}. Check ./rend live worlds`);
    }
    // A pending reconnect or reset can still bring the client back. The first world clears
    // the client's `pending` as it opens, so an early reset may be pending only on the server.
    if (status >= OFFLINE && !pending && request?.status !== "pending") {
      throw new Failure(`${name} is offline at ${what}. ${seat.error ?? ""}`.trim() + "\nUse ./rend live key C to reconnect or --fresh to start a new hunt.");
    }
    const answered = serial === undefined || request?.status === "accepted";
    return answered && status === ONLINE && !pending && seat.online === true && Boolean(seat.stored && ids?.hero);
  }

  // True once two settled players share a world, see each other online, and have both seen
  // a throw or a kill. `witnesses` remembers who has seen it, because a stun wears off.
  function isShared(seats, sent, witnesses, what) {
    const [one, two] = seats;
    const both = `${one.name} and ${two.name}`;
    if (one.ids.hero === two.ids.hero) throw new Failure(`${both} control the same character at ${what}`);
    if (one.ids.loot && one.ids.loot === two.ids.loot) throw new Failure(`${both} own the same drop at ${what}`);
    const unnamed = seats.find((seat) => !seat.world);
    if (unnamed) return waitFor(`${unnamed.name} has not reported its world`);
    if (one.world !== two.world) {
      throw new Failure(`${both} are in different worlds at ${what}. Check ./rend live worlds or use --fresh`);
    }
    const alone = seats.find(({ partner }) => partner !== true);
    if (alone) return waitFor(`${alone.name} does not see its partner online`);

    const commands = seats.map(({ name, requests }) => requests?.find(({ serial }) => serial === sent.get(name))?.command);
    const thrown = commands.includes("throw");
    const picked = commands.includes("pickup");
    if (!thrown && !picked && !commands.includes("attack")) return true;
    // The teammate learns the outcome, never the other player's reward.
    const expected = picked ? COLLECTED : thrown ? STUNNED : DEFEATED;
    for (const { name, phase } of seats) {
      if (phase >= expected) witnesses.add(name);
    }
    const unaware = seats.find(({ name }) => !witnesses.has(name));
    return !unaware || waitFor(`${unaware.name} has not seen the ${thrown ? "stun" : picked ? "pickup" : "kill"}`);
  }

  // `sent` maps a client to the serial that it is waiting for.
  async function settle(what, sent = new Map(), wait = waitLimit) {
    const witnesses = new Set();
    const findLate = (seats) => seats.filter((seat) => !isSettled(seat, sent.get(seat.name), what))[0];
    const isTeammate = ({ name }) => duo && sent.size > 0 && !sent.has(name);
    async function observe() {
      const { encounters } = await call({ op: "encounter", target: duo ? "all" : target });
      progress.encounters = encounters;
      checkClients(encounters, watched);
      const teammates = encounters.filter(isTeammate);
      const actors = encounters.filter((seat) => !isTeammate(seat));
      let late = findLate(actors);
      // After a reset by one player, the other may still be in the old world, even offline.
      const behind = !late && !world && teammates.find((seat) => seat.world !== actors[0].world);
      if (behind) return waitFor(`${behind.name} has not followed ${actors[0].name} to the new world`);
      late ??= findLate(teammates);
      if (late) return duo && waitFor(`${late.name} is not ready`);
      return (!duo || isShared(encounters, sent, witnesses, what)) && encounters;
    }
    // A report can arrive ahead of the final queued facts. Read again behind
    // those facts immediately. Back off only if a client is actually waiting.
    return poll(what, async () => (await observe()) && observe(), wait, wait === waitLimit ? 80 : maxDelay);
  }

  // Sends one input and returns what each client did with it.
  async function press(body, what, to = target) {
    const { frames } = await call({ ...body, target: to });
    checkClients(frames, namesFor(to));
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

  // The client would only ignore this pickup. Say whose it is instead.
  function checkOwner({ key, to }, what) {
    const owner = duo && key === "P" && progress.encounters.find(({ stored }) => stored.ground > 0);
    if (owner && !owner.name.startsWith(to)) {
      throw new Failure(`The drop belongs to ${owner.name}, so ${to} cannot use ${what}`);
    }
  }

  // Nothing one player does may change what the other has stored.
  function checkTeammate(before, after, sent, what) {
    for (const { name, stored } of after) {
      const had = before.find((seat) => seat.name === name).stored.bag;
      if (sent.has(name) || stored.bag === had) continue;
      throw new Failure(`${name}'s stored bag changed from ${had} to ${stored.bag} during ${what}`);
    }
  }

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
    }
    // A client that sent the reset has already told us its serial.
    if (watched.some((name) => !serials.has(name))) {
      const { frames } = await call({ op: "inspect", target: duo ? "all" : target });
      checkClients(frames, watched);
      for (const { name, state } of frames) if (!serials.has(name)) serials.set(name, state[SERIAL]);
    }
    for (const { name, ids } of progress.encounters) heroes.set(name, ids.hero);
    if (duo) world = progress.encounters[0].world;

    const ready = performance.now();
    let encounters;
    for (const [i, move] of moves.entries()) {
      const what = `${move.label} (key ${i + 1} of ${moves.length})`;
      const began = performance.now();
      const before = progress.encounters;
      checkOwner(move, what);
      const clients = await press({ op: "key", key: move.key }, what, move.to);
      const sent = sentBy(clients);
      encounters = sent.size ? await settle(what, sent) : null;
      if (duo && encounters) checkTeammate(before, encounters, sent, what);
      for (const client of clients) {
        const seat = encounters?.find(({ name }) => name === client.name);
        const request = seat?.requests.find(({ serial }) => serial === client.serial);
        if (request) client.command = request.command;
      }
      progress.actions.push({ key: move.label, ms: Math.round(performance.now() - began), clients });
    }
    encounters ??= await settle("the last key");
    const ms = Math.round(performance.now() - ready);
    if (save) {
      progress.cases = (await call({ op: "save", target, fromReset })).cases;
      checkClients(progress.cases, progress.targets);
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
