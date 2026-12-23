// Private test driver. stdin and stdout are pipes owned by this preview.
// No socket, SQL address, authorization token or raw Phoenix frame crosses them.
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Encounter, type Notice } from "./encounter";
import { startPool } from "./world";

const [root, postgresBin, cache] = process.argv.slice(2);
const send = (reply: object) => process.stdout.write(JSON.stringify(reply) + "\n");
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
let closing = false;
async function prepare() {
  const catalog = await import(pathToFileURL(join(root, "packages/shared/src/aoi-v3/index.ts")).href);
  const pool = await startPool({ root, postgresBin, cache });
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
  if (closing) return;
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
    if (closing) return;
    if (op === "start") return seat.game.start();
    if (op === "act") return seat.game.act(req.pending, req.target, req.serial);
  });
  seat.idle = task.catch(() => {});
  await task;
}

input.on("line", line => {
  if (closing) return;
  const req: Request = JSON.parse(line);
  run(req).catch(error => send({ key: req.key, id: req.id, error: message(error) }));
});
async function stop() {
  if (closing) return;
  closing = true;
  const resources = await ready.catch(() => null);
  if (!resources) return;
  try {
    await Promise.allSettled([...seats.values()].map(async seat => {
      await seat.idle;
      await seat.game.close();
    }));
  } finally {
    await resources.pool.close();
  }
}
input.on("close", stop);
process.once("SIGINT", () => input.close());
process.once("SIGTERM", () => input.close());
