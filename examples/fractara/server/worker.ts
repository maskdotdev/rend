// Private test driver. stdin and stdout are pipes owned by this preview.
// No socket, SQL address, authorization token or raw Phoenix frame crosses them.
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Encounter, Seat, type Notice } from "./encounter";
import { Duo, PLAYERS, type Control, type Views } from "./duo";
import type { Player } from "./shared";
import { startPool, startDuoPool } from "./world";

const [root, postgresBin, cache, mode] = process.argv.slice(2);
const stopping = new AbortController();
const { signal } = stopping;
const send = (reply: object) => {
  if (!signal.aborted) process.stdout.write(JSON.stringify(reply) + "\n");
};
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 700) : "Fixture failed";

type Request = {
  key: string;
  id: number;
  op: "start" | "act" | "inspect" | "close" | "world" | "reset";
  requests: { key: string; serial: number }[];
  name: Player;
  world: string;
  action: Control;
  views?: Views;
  pending: number;
  target: number;
  serial: number;
};

const seats = new Map<string, Seat>();
const input = createInterface({ input: process.stdin });
async function prepare() {
  const catalog = await import(pathToFileURL(join(root, "packages/shared/src/aoi-v3/index.ts")).href);
  const options = { root, postgresBin, cache, signal };
  if (mode !== "duo") return { pool: await startPool(options), catalog, room: undefined };
  const pool = await startDuoPool(options);
  // Start one gateway during native compilation and browser launch.
  const cancel = () => { pool.close().catch(() => {}); };
  signal.addEventListener("abort", cancel);
  try {
    const first = await pool.open();
    duo = new Duo(pool, first, catalog, (seat, world, notice) => {
      for (const [key, player] of players) if (player === seat) send({ key, world, notice });
    });
    return { pool, catalog, room: duo };
  } catch (error) {
    await pool.close();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
// Unlike solo sessions, these two seats share a turn order. The queue also
// fences a checkpoint behind every action already submitted by either client.
// Inspection stays independent so it can show startup and pending actions.
let turns: Promise<unknown> = Promise.resolve();
const players = new Map<string, Player>();
let duo: Duo | undefined;

async function sharedTurn(req: Request) {
  const { key, op, id } = req;
  const { room } = await ready;
  if (!room || signal.aborted) return;
  if (op === "world") {
    const result = await room.control(req.action, req.views);
    send({ key, id, result: { ...result, standby: room.standby() } });
    return;
  }
  if (op === "start") {
    if (!PLAYERS.includes(req.name) || [...players.values()].includes(req.name)) throw Error("Seat already occupied");
    players.set(key, req.name);
    try {
      await room.join(req.name, req.serial);
      if (players.size === 2) room.prime();
    } catch (error) {
      players.delete(key);
      throw error;
    }
    return;
  }
  if (op === "reset") {
    const batch = new Map<Player, number>();
    for (const input of req.requests) {
      const player = players.get(input.key);
      if (player) batch.set(player, input.serial);
    }
    if (batch.size) {
      await room.reset(req.world, batch);
      if (players.size === 2) room.prime();
    }
    return;
  }
  const player = players.get(key);
  if (!player) return;
  if (op === "close") {
    players.delete(key);
    await room.leave(player);
  } else if (op === "act") {
    await room.act(player, req.world, req.pending, req.target, req.serial);
    if (req.pending === 1 || req.pending === 3) room.prime();
  }
}

async function group(req: Request) {
  const { key, id } = req;
  const player = players.get(key);
  if (req.op === "inspect") {
    send({ key, id, result: player && duo ? await duo.inspect(player) : null });
    return;
  }
  const work = turns.then(() => sharedTurn(req));
  turns = work.catch(() => {});
  await work;
}

const ready = prepare();
ready.then(() => send({ ready: true }), error => send({ fatal: message(error) }));

// An independent queue per seat lets the desktop and web start in parallel.
// Inspection never waits for the pool, the gateway or a command to resolve.
async function run(req: Request) {
  if (mode === "duo") return group(req);
  const { key, op, id } = req;
  const seat = seats.get(key);
  if (op === "inspect") {
    send({ key, id, result: seat ? await seat.inspect() : null });
  } else if (op === "start") {
    if (seat) throw Error("Already connected");
    const emit = (notice: Notice) => send({ key, notice });
    const opened = new Seat(async () => {
      const { pool, catalog, room } = await ready;
      if (room) throw Error("Each shared seat belongs to the pair.");
      return new Encounter(pool, catalog, emit);
    }, signal);
    seats.set(key, opened);
    await opened.start();
  } else if (op === "act") {
    await seat?.act(req.pending, req.target, req.serial);
  } else if (op === "close") {
    seats.delete(key);
    await seat?.close();
  }
}

input.on("line", line => {
  if (signal.aborted) return;
  const req: Request = JSON.parse(line);
  run(req).catch(error => {
    const keys = req.op === "reset" ? req.requests.map(item => item.key) : [req.key];
    for (const key of keys) send({ key, id: req.id, error: message(error) });
  });
});

/** Interrupts any work, removes everything this process started, then exits. */
async function stop(status = 0) {
  if (signal.aborted) return;
  stopping.abort();
  try {
    const resources = await ready.catch(error => {
      // A cancelled start is expected. An aggregate means its cleanup failed.
      if (error instanceof AggregateError) throw error;
    });
    // Close the pool without waiting for the seats. That refuses new worlds and
    // stops the gateways, which ends whatever a busy seat is waiting for.
    const closed = resources?.pool.close();
    for (const seat of seats.values()) seat.close().catch(() => {});
    await Promise.all([closed, resources?.room?.close()]);
  } catch (error) {
    status = 1;
    console.error("Fractara cleanup failed:", message(error));
  } finally {
    process.exit(status);
  }
}
function crash(error: unknown) {
  if (signal.aborted) return;
  console.error("Fractara driver failed:", message(error));
  stop(1);
}
input.on("close", () => stop());
process.stdout.on("error", () => stop());
// These stay installed, so a second Ctrl-C cannot kill the cleanup.
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop());
process.on("uncaughtException", crash);
process.on("unhandledRejection", crash);
