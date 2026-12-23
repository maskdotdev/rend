// Private test driver. stdin and stdout are pipes owned by this preview.
// No socket, SQL address, authorization token or raw Phoenix frame crosses them.
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Encounter, type Notice } from "./encounter";
import { startPool } from "./world";

const [root, postgresBin, cache] = process.argv.slice(2);
const stopping = new AbortController();
const { signal } = stopping;
const send = (reply: object) => {
  if (!signal.aborted) process.stdout.write(JSON.stringify(reply) + "\n");
};
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 700) : "Fixture failed";

type Request = {
  key: string;
  id: number;
  op: "start" | "act" | "inspect" | "close";
  pending: number;
  target: number;
  serial: number;
};
type Seat = { game: Encounter; idle: Promise<void> };

const seats = new Map<string, Seat>();
const input = createInterface({ input: process.stdin });
async function prepare() {
  const catalog = await import(pathToFileURL(join(root, "packages/shared/src/aoi-v3/index.ts")).href);
  const pool = await startPool({ root, postgresBin, cache, signal });
  return { pool, catalog };
}
const ready = prepare();
ready.then(() => send({ ready: true }), error => send({ fatal: message(error) }));

// An independent queue per world lets the desktop and web start in parallel.
// Inspection never waits for the gateway to start or for a command to resolve.
async function run(req: Request) {
  const { key, op, id } = req;
  if (op === "inspect") {
    const seat = seats.get(key);
    const result = seat ? await seat.game.inspect() : null;
    send({ key, id, result });
    return;
  }
  const { pool, catalog } = await ready;
  if (signal.aborted) return;
  if (op === "start") {
    if (seats.has(key)) throw Error("Already connected");
    const emit = (notice: Notice) => send({ key, notice });
    seats.set(key, { game: new Encounter(pool, catalog, emit), idle: Promise.resolve() });
  }
  const seat = seats.get(key);
  if (!seat) return;
  const task = seat.idle.then(async () => {
    if (op === "close") {
      seats.delete(key);
      return seat.game.close();
    }
    if (signal.aborted) return;
    if (op === "start") return seat.game.start();
    if (op === "act") return seat.game.act(req.pending, req.target, req.serial);
  });
  seat.idle = task.catch(() => {});
  await task;
}

input.on("line", line => {
  if (signal.aborted) return;
  const req: Request = JSON.parse(line);
  run(req).catch(error => send({ key: req.key, id: req.id, error: message(error) }));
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
    for (const { game, idle } of seats.values()) idle.then(() => game.close()).catch(() => {});
    await closed;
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
