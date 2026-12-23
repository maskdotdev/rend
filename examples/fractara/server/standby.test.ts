// Runs spares and the real pool bookkeeping over fake worlds that open when a test says so.
// An unhandled rejection anywhere here fails the run.
import { peek } from "bun";
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { standby } from "./standby";
import { finishAll, managePool } from "./world";

/** Long enough for a busy host to claim a ready spare in time. */
const SHORT_MS = 150;
const SETTLE_MS = 5;
const WAIT_MS = 2_000;

/** Every start in the current test. None may be left hanging. */
const attempts: Promise<void>[] = [];

afterEach(() => {
  setSystemTime();
  expect(attempts.splice(0).map((start) => peek.status(start))).not.toContain("pending");
});

const settle = () => Bun.sleep(SETTLE_MS);
async function until(done: () => boolean) {
  const deadline = performance.now() + WAIT_MS;
  while (!done()) {
    if (performance.now() > deadline) throw Error("Timed out waiting");
    await Bun.sleep(1);
  }
}

/** World n is named "n" and starts when `starts[n]` settles. */
function setup(lifetimeMs?: number) {
  const starts: PromiseWithResolvers<void>[] = [];
  const closed: string[] = [];
  /** Ids of worlds that cannot close, and of worlds that are no longer usable. */
  const faults = { close: new Set<string>(), bad: new Set<string>() };
  /** Closing worlds wait for this. */
  const slow = { close: Promise.resolve() };
  const base = managePool(
    { freshUntil: Infinity, close: async () => {} },
    async () => { throw Error("The template never goes stale"); },
    async (_, alive) => {
      const id = String(starts.length);
      const gate = Promise.withResolvers<void>();
      starts.push(gate);
      attempts.push(gate.promise);
      await gate.promise;
      alive();
      const close = async () => {
        closed.push(id);
        await slow.close;
        if (faults.close.has(id)) throw Error(`drop ${id} failed`);
      };
      return { id, close };
    },
    async () => {},
  );
  const spares = standby({
    open: base.open, usable: ({ id }) => !faults.bad.has(id), close: (world) => world.close(),
  }, lifetimeMs);
  let closing: Promise<void> | undefined;
  /** Falls back and closes in the same order as Duo and the worker. */
  const pool = {
    ...spares,
    open: async () => (await spares.take()) ?? base.open(),
    close: () => (closing ??= finishAll([base.close(), spares.close()])),
  };
  return { spares, pool, starts, closed, faults, slow };
}

/** A setup whose first spare is ready. */
async function primed(lifetimeMs?: number) {
  const all = setup(lifetimeMs);
  all.pool.prime();
  await until(() => all.starts.length === 1);
  all.starts[0].resolve();
  await until(() => all.pool.status() === "ready");
  return all;
}

/** A setup whose first spare went bad. A prime() noticed, and it closes when `shut` settles. */
async function replacing() {
  const all = await primed();
  const shut = Promise.withResolvers<void>();
  all.slow.close = shut.promise;
  all.faults.bad.add("0");
  all.pool.prime();
  await until(() => all.closed.length === 1);
  return { ...all, shut };
}

test("an unprimed pool opens normally and never starts a spare", async () => {
  const { pool, starts, closed } = setup();
  const opening = pool.open();
  await until(() => starts.length === 1);
  starts[0].resolve();
  expect((await opening).id).toBe("0");
  await settle();
  expect([starts.length, pool.status()]).toEqual([1, "idle"]);
  await pool.close();
  expect(closed).toEqual(["0"]);
});

test("repeated primes start one spare, which is handed out once", async () => {
  const { pool, starts, closed } = setup();
  pool.prime();
  pool.prime();
  expect(pool.status()).toBe("starting");
  await until(() => starts.length === 1);
  starts[0].resolve();
  await until(() => pool.status() === "ready");
  pool.prime();
  await settle();
  expect(starts).toHaveLength(1);

  expect((await pool.open()).id).toBe("0");
  expect(pool.status()).toBe("idle");
  const next = pool.open();
  await until(() => starts.length === 2);
  starts[1].resolve();
  expect((await next).id).toBe("1");
  expect(closed).toEqual([]);
  await pool.close();
});

test("only one of two racing opens takes a starting spare", async () => {
  const { pool, starts } = setup();
  pool.prime();
  const first = pool.open();
  const second = pool.open();
  expect(pool.status()).toBe("idle");
  pool.prime();
  await until(() => starts.length === 2);
  await settle();
  expect(starts).toHaveLength(2);
  for (const start of starts) start.resolve();
  expect([(await first).id, (await second).id]).toEqual(["0", "1"]);
  await pool.close();
});

test("a world that was handed out outlives the spare's deadline", async () => {
  const { pool, closed } = await primed(SHORT_MS);
  await pool.open();
  await Bun.sleep(2 * SHORT_MS);
  expect(closed).toEqual([]);
  await pool.close();
  expect(closed).toEqual(["0"]);
});

test("an unused spare closes at its deadline and is not replenished", async () => {
  const { pool, starts, closed } = await primed(SHORT_MS);
  await until(() => closed.length === 1);
  await settle();
  expect([starts.length, pool.status()]).toEqual([1, "idle"]);
  pool.prime();
  expect(pool.status()).toBe("starting");
  await until(() => starts.length === 2);
  starts[1].resolve();
  await pool.close();
});

test("a spare past its deadline is refused even if the timer is late", async () => {
  const { pool, starts, closed } = await primed();
  setSystemTime(new Date(Date.now() + 60_000));
  expect(pool.status()).toBe("idle");
  const opening = pool.open();
  await until(() => starts.length === 2);
  starts[1].resolve();
  expect((await opening).id).toBe("1");
  expect(closed).toEqual(["0"]);
  await pool.close();
});

test("a claim stops waiting at the deadline and the late spare is closed", async () => {
  const { pool, starts, closed } = setup(SHORT_MS);
  pool.prime();
  const opening = pool.open();
  await until(() => starts.length === 2);
  starts[1].resolve();
  expect((await opening).id).toBe("1");
  // The expired one is still starting, so another has to wait for it.
  pool.prime();
  await settle();
  expect(starts).toHaveLength(2);
  starts[0].resolve();
  await until(() => starts.length === 3);
  expect(closed).toEqual(["0"]);
  starts[2].resolve();
  await pool.close();
});

test("a failed prime is silent, can be retried, and falls back for a waiting open", async () => {
  const { pool, starts } = setup();
  pool.prime();
  await until(() => starts.length === 1);
  starts[0].reject(Error("port taken"));
  await until(() => pool.status() === "idle");
  await settle();

  pool.prime();
  const opening = pool.open();
  await until(() => starts.length === 2);
  starts[1].reject(Error("port taken"));
  await until(() => starts.length === 3);
  starts[2].resolve();
  expect((await opening).id).toBe("2");
  await pool.close();
});

test("a spare that went bad is never handed out, and only a prime replaces it", async () => {
  for (const next of ["take", "prime"] as const) {
    const { spares, pool, starts, closed, faults } = await primed();
    faults.bad.add("0");
    expect(pool.status()).toBe("idle");
    if (next === "take") {
      expect(await spares.take()).toBeUndefined();
      await until(() => closed.length === 1);
      await settle();
      expect(starts).toHaveLength(1);
    }
    spares.prime();
    await until(() => starts.length === 2);
    expect(closed).toEqual(["0"]);
    starts[1].resolve();
    expect((await spares.take())?.id).toBe("1");
    await pool.close();
    expect(closed).toEqual(["0", "1"]);
  }
});

test("primes during a close start one spare after it, and are then used up", async () => {
  const { spares, pool, starts, closed, faults, shut } = await replacing();
  pool.prime();
  pool.prime();
  await settle();
  expect([starts.length, pool.status()]).toEqual([1, "idle"]);
  expect(await spares.take()).toBeUndefined();
  shut.resolve();
  await until(() => starts.length === 2);
  expect(pool.status()).toBe("starting");
  starts[1].resolve();
  await until(() => pool.status() === "ready");

  faults.bad.add("1");
  expect(await spares.take()).toBeUndefined();
  await until(() => closed.length === 2);
  await settle();
  expect([starts.length, pool.status()]).toEqual([2, "idle"]);
  await pool.close();
});

test("a replacement that fails to start is not retried", async () => {
  const { pool, starts, shut } = await replacing();
  shut.resolve();
  await until(() => starts.length === 2);
  starts[1].reject(Error("port taken"));
  await until(() => pool.status() === "idle");
  await settle();
  expect(starts).toHaveLength(2);
  await pool.close();
});

test("closing cancels a replacement, even as the old spare finishes closing", async () => {
  for (const order of ["close first", "shut first"]) {
    const { pool, starts, closed, shut } = await replacing();
    if (order === "shut first") shut.resolve();
    const closing = pool.close();
    pool.prime();
    shut.resolve();
    await closing;
    await settle();
    expect([order, starts.length, pool.status(), closed]).toEqual([order, 1, "idle", ["0"]]);
  }
});

test("a replacement never starts if the old spare fails to close", async () => {
  const { pool, starts, faults, shut } = await replacing();
  faults.close.add("0");
  shut.resolve();
  await settle();
  pool.prime();
  await settle();
  expect([starts.length, pool.status()]).toEqual([1, "idle"]);
  await expect(pool.close()).rejects.toThrow("drop 0 failed");
});

test("closing interrupts a starting spare and the open that waits for it", async () => {
  const { spares, pool, starts, closed } = setup();
  pool.prime();
  const opening = pool.open();
  // Bun's `rejects` blocks until the promise settles, so it cannot wait here.
  const refused = opening.then(() => "opened", (error) => error.message);
  await until(() => starts.length === 1);
  const closing = pool.close();
  expect(spares.close() === spares.close()).toBe(true);
  expect(await refused).toContain("closed");
  pool.prime();
  expect(pool.status()).toBe("idle");
  starts[0].resolve();
  await closing;
  await expect(pool.open()).rejects.toThrow("closed");
  expect([starts.length, closed]).toEqual([1, []]);
});

test("closing reclaims the ready spare along with every open world", async () => {
  const { pool, starts, closed } = await primed();
  await pool.open();
  pool.prime();
  await until(() => starts.length === 2);
  starts[1].resolve();
  await until(() => pool.status() === "ready");
  await pool.close();
  expect(closed.sort()).toEqual(["0", "1"]);
});

test("closing waits for an expired spare that is still starting", async () => {
  const { pool, starts } = setup(SHORT_MS);
  pool.prime();
  await until(() => pool.status() === "idle");
  let done = false;
  const closing = pool.close().then(() => (done = true));
  await settle();
  expect(done).toBe(false);
  starts[0].resolve();
  await closing;
});

test("a spare that fails to close stops priming and is reported by close", async () => {
  const { pool, starts, closed, faults } = await primed(SHORT_MS);
  faults.close.add("0");
  await until(() => closed.length === 1);
  await settle();
  pool.prime();
  await settle();
  expect([starts.length, pool.status()]).toEqual([1, "idle"]);
  await expect(pool.close()).rejects.toThrow("drop 0 failed");
});

test("a failed prime that could not undo its work is reported by close", async () => {
  const { pool, starts } = setup();
  pool.prime();
  await until(() => starts.length === 1);
  starts[0].reject(new AggregateError([Error("drop failed")], "Cleanup failed: drop failed"));
  await until(() => pool.status() === "idle");
  pool.prime();
  await settle();
  expect(starts).toHaveLength(1);
  await expect(pool.close()).rejects.toThrow("drop failed");
});
