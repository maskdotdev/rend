// Offline checks. Stub tools stand in for Fractara, Go and PostgreSQL.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupStack, localEnvironment, managePool, onFreePort, readManifest, redact, startPool } from "./world";

const db = "fractara_playtest_0123456789abcdef_browser_proof";
const place = { id: "a", lat: 1, lng: 2 };
const manifest = { database: db, character: { ...place, username: "Playtester" }, mob: { ...place, species: "phase_skitterer" } };

test("children inherit only allowlisted variables", () => {
  process.env.REND_WORLD_TEST_SECRET = "private";
  try {
    const env = localEnvironment();
    expect(env.PATH).toBe(process.env.PATH!);
    expect(env).not.toHaveProperty("REND_WORLD_TEST_SECRET");
  } finally {
    delete process.env.REND_WORLD_TEST_SECRET;
  }
});

test("redaction removes every copy and ignores empty secrets", () => {
  expect(redact("a key, a key, a token", ["key", "token", ""])).toBe("a [redacted], a [redacted], a [redacted]");
});

test("the manifest objects pass through unchanged and a wrong fixture is refused", () => {
  expect(readManifest(JSON.stringify(manifest), db)).toEqual({ character: manifest.character, mob: manifest.mob });
  for (const wrong of [
    { ...manifest, database: "other" },
    { ...manifest, character: { id: "a", lat: 1 } },
    { ...manifest, mob: { ...manifest.mob, species: "wolf" } },
    { ...manifest, mob: undefined },
  ]) expect(() => readManifest(JSON.stringify(wrong), db)).toThrow("Unexpected Fractara fixture");
});

test("cleanup runs every step once, newest first, and reports failures", async () => {
  const ran: number[] = [];
  const cleanup = cleanupStack();
  cleanup.add(() => ran.push(1));
  cleanup.add(() => {
    ran.push(2);
    throw Error("stuck");
  });
  cleanup.add(async () => ran.push(3));
  const first = cleanup.run();
  expect(cleanup.run()).toBe(first);
  await expect(first).rejects.toThrow("stuck");
  expect(ran).toEqual([3, 2, 1]);
});

describe("onFreePort", () => {
  test("retries a taken port with a different one, up to a limit", async () => {
    const ports: number[] = [];
    const taken = onFreePort(async (port) => {
      ports.push(port);
      throw Error("bind: address already in use");
    });
    await expect(taken).rejects.toThrow("in use");
    expect(ports).toHaveLength(3);
    expect(new Set(ports).size).toBe(3);
  });

  test("does not retry other failures", async () => {
    let calls = 0;
    await expect(onFreePort(async () => {
      calls++;
      throw Error("bad schema");
    })).rejects.toThrow("bad schema");
    expect(calls).toBe(1);
  });
});

describe("managePool", () => {
  const template = (name: string, log: string[], freshUntil = Infinity) =>
    ({ name, freshUntil, close: async () => void log.push(`template ${name}`) });

  test("parallel opens share one refresh of a stale template", async () => {
    const log: string[] = [];
    let prepared = 0;
    const pool = managePool(template("old", log, 0), async () => {
      prepared++;
      await Bun.sleep(5);
      return template("new", log);
    }, async ({ name }) => ({ name, close: async () => void log.push(`world ${name}`) }), async () => void log.push("release"));
    const worlds = await Promise.all([pool.open(), pool.open()]);
    expect(worlds.map((world) => world.name)).toEqual(["new", "new"]);
    expect(prepared).toBe(1);
    await pool.close();
    expect(log).toEqual(["template old", "world new", "world new", "template new", "release"]);
  });

  /** A pool with one open and one pending world on a template that was then replaced. */
  const replaced = async (log: string[], closeOld = async () => void log.push("template old")) => {
    const old = { ...template("old", log), close: closeOld };
    const ready = Promise.withResolvers<void>();
    let starts = 0;
    const pool = managePool(old, async () => template("new", log), async ({ name }) => {
      if (++starts === 2) await ready.promise;
      return { name, close: async () => void log.push(`world ${name}`) };
    }, async () => void log.push("release"));
    const active = await pool.open();
    const pending = pool.open();
    old.freshUntil = 0;
    expect((await pool.open()).name).toBe("new");
    return { pool, active, pending, ready };
  };

  test("a replaced template closes with its last world, pending ones included", async () => {
    const log: string[] = [];
    const { pool, active, pending, ready } = await replaced(log);
    await Promise.all([active.close(), active.close()]);
    expect(log).toEqual(["world old"]);
    ready.resolve();
    await (await pending).close();
    expect(log).toEqual(["world old", "world old", "template old"]);
    await pool.close();
    expect(log.slice(3)).toEqual(["world new", "template new", "release"]);
  });

  test("a failed open releases a replaced template", async () => {
    const log: string[] = [];
    const { pool, active, pending, ready } = await replaced(log);
    await active.close();
    ready.reject(Error("no gateway"));
    await expect(pending).rejects.toThrow("no gateway");
    expect(log).toEqual(["world old", "template old"]);
    await pool.close();
  });

  test("closing the pool waits for a replaced template and reports its failure", async () => {
    const log: string[] = [];
    const { pool, active, pending, ready } = await replaced(log, async () => {
      await Bun.sleep(5);
      log.push("template old");
      throw Error("still running");
    });
    ready.resolve();
    await active.close();
    await (await pending).close();
    await expect(pool.close()).rejects.toThrow("still running");
    expect(log).toContain("template old");
    expect(log.at(-1)).toBe("release");
  });

  test("closed worlds can be collected while the pool stays open", async () => {
    const count = 50;
    const refs: WeakRef<object>[] = [];
    const pool = managePool(template("only", []), async () => template("unused", []), async () => {
      const world = { close: async () => {} };
      refs.push(new WeakRef(world));
      return world;
    }, async () => {});
    for (let i = 0; i < count; i++) await (await pool.open()).close();
    // Weak references hold until the current job ends.
    await Bun.sleep(1);
    Bun.gc(true);
    // The collector scans the stack conservatively, so a few may survive.
    expect(refs.filter((ref) => ref.deref()).length).toBeLessThan(count / 2);
    await pool.close();
  });

  test("a failed refresh can be tried again", async () => {
    let attempt = 0;
    const pool = managePool(template("old", [], 0), async () => {
      if (++attempt === 1) throw Error("seeder failed");
      return template("new", []);
    }, async ({ name }) => ({ name, close: async () => {} }), async () => {});
    await expect(pool.open()).rejects.toThrow("seeder failed");
    expect((await pool.open()).name).toBe("new");
    await pool.close();
  });

  test("closing during a refresh releases both templates before the binaries", async () => {
    const log: string[] = [];
    const ready = Promise.withResolvers<void>();
    const pool = managePool(template("old", log, 0), async () => {
      await ready.promise;
      return template("new", log);
    }, async (_, alive) => {
      alive();
      throw Error("opened after shutdown");
    }, async () => void log.push("release"));
    const opening = pool.open();
    const closing = pool.close();
    await Bun.sleep(1);
    expect(log).toEqual([]);
    ready.resolve();
    await expect(opening).rejects.toThrow("closed");
    await closing;
    expect(log).toEqual(["template old", "template new", "release"]);
  });

  test("closing waits for a world that is still opening and refuses new ones", async () => {
    const log: string[] = [];
    const ready = Promise.withResolvers<void>();
    const pool = managePool(template("only", log), async () => template("unused", log), async (_, alive) => {
      await ready.promise;
      expect(alive).toThrow("closed");
      return { close: async () => void log.push("world") };
    }, async () => void log.push("release"));
    const opening = pool.open();
    const closed = pool.close();
    await expect(pool.open()).rejects.toThrow("closed");
    expect(log).toEqual([]);
    ready.resolve();
    await Promise.all([opening, closed, pool.close()]);
    expect(log).toEqual(["world", "template only", "release"]);
  });

  test("a world that fails to close does not stop the rest", async () => {
    const log: string[] = [];
    const pool = managePool(template("only", log), async () => template("unused", log), async () => ({
      close: async () => {
        throw Error("drop failed");
      },
    }), async () => void log.push("release"));
    await pool.open();
    await expect(pool.close()).rejects.toThrow("drop failed");
    expect(log).toEqual(["template only", "release"]);
  });
});

describe("startPool failures leave nothing behind", () => {
  // A busy host can take seconds to start the stubs. The limit stays below
  // STUCK_BUILD_S, so a start that waits for a stuck build still fails.
  const PROCESS_TEST_MS = 30_000;
  const STUCK_BUILD_S = 60;
  const processTest = (name: string, run: () => Promise<void>) => test(name, run, PROCESS_TEST_MS);
  const { PATH, TMPDIR, GOPATH, GOCACHE, GOMODCACHE } = process.env;
  const saved = { PATH, TMPDIR, GOPATH, GOCACHE, GOMODCACHE };
  let dir = "";
  const at = (path: string) => join(dir, path);
  const script = (path: string, body: string) => writeFileSync(at(path), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const lines = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), "utf8").trim().split("\n") : []);
  const calls = () => lines("calls");
  const start = (root = "root", signal?: AbortSignal) =>
    startPool({ root: at(root), postgresBin: at("pg"), cache: at("cache"), signal });
  /** Polls for a stub's progress. Fails at once if the start ends without it. */
  const until = async (starting: Promise<unknown>, reached: () => boolean) => {
    let outcome: string | undefined;
    starting.then(() => (outcome = "success"), (error) => (outcome = String(error)));
    while (!reached()) {
      if (outcome !== undefined) throw Error(`The start ended too early: ${outcome}`);
      await Bun.sleep(5);
    }
  };
  // Each checkout has a directory here. This lists the files inside them.
  const savedBinaries = () =>
    readdirSync(at("cache/fractara-builds"), { recursive: true }).map(String).filter((path) => path.includes("/"));

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "rend-world-test-")));
    for (const path of ["root/packages/client/tests/playtest", "root/scripts", "root/server", "pg", "bin", "tmp"]) {
      mkdirSync(at(path), { recursive: true });
    }
    const calls = JSON.stringify(at("calls"));
    writeFileSync(at("root/packages/client/tests/playtest/geodata.ts"), `import { appendFileSync } from "node:fs";
      export const geodataCache = (path) => {
        appendFileSync(${calls}, "geodata " + path + "\\n");
        return { env: {}, stop: () => appendFileSync(${calls}, "geodata stop\\n") };
      };`);
    writeFileSync(at("root/scripts/frac-dev.ts"), "export const provisionLocalRuntimeLogin = async () => {};");
    // Called as: go build -o OUTPUT [FLAGS] PACKAGE
    script("bin/go", `for last; do :; done
      if [ -x "$3" ]; then echo "kept $(cat "$3")"; else echo "built $last"; fi >> ${JSON.stringify(at("builds"))}
      echo "$last" > "$3"; chmod +x "$3"`);
    script("pg/initdb", `case "$1" in --version) echo "initdb (PostgreSQL) 16.8";; *) mkdir "$2";; esac`);
    // "Starts" without listening, so the first connection is refused.
    script("pg/pg_ctl", `for last; do :; done; echo "pg_ctl $last" >> ${calls}
      case "$last" in start) touch "$2/postmaster.pid";; stop) rm "$2/postmaster.pid";; esac`);
    process.env.PATH = `${at("bin")}:${saved.PATH}`;
    process.env.TMPDIR = at("tmp");
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const expectClean = () => {
    // Only the saved binaries stay.
    expect(readdirSync(at("cache"))).toEqual(["fractara-builds"]);
    expect(readdirSync(at("tmp"))).toEqual([]);
    expect(calls()[0]).toBe(`geodata ${at("root/.cache/playtest/geodata")}`);
    expect(calls().at(-1)).toBe("geodata stop");
  };

  processTest("a failed Go build", async () => {
    script("bin/go", 'echo partial > "$3"; echo broken build >&2; exit 1');
    await expect(start()).rejects.toThrow("broken build");
    expectClean();
    expect(savedBinaries()).toEqual([]);
  });

  processTest("another PostgreSQL version, without waiting for the builds", async () => {
    script("bin/go", `exec sleep ${STUCK_BUILD_S}`);
    script("pg/initdb", 'echo "initdb (PostgreSQL) 15.2"');
    await expect(start()).rejects.toThrow("PostgreSQL 16");
    expectClean();
  });

  processTest("a cluster that started while the binaries were building", async () => {
    // Stops waiting if the test ends first.
    script("bin/go", `while [ -e "$0" ] && ! grep -qs "pg_ctl start" ${JSON.stringify(at("calls"))}; do sleep 0.01; done
      echo broken build >&2; exit 1`);
    await expect(start()).rejects.toThrow("broken build");
    expect(calls().slice(1)).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    expectClean();
  });

  processTest("saved binaries seed later builds of the same checkout only", async () => {
    const seeder = "./tools/cmd/browserjourneyseed";
    const seederBuilds = () => readFileSync(at("builds"), "utf8").split("\n").filter((line) => line.endsWith(seeder));
    // Each start fails at the database, which is after its seeder was saved.
    await Promise.allSettled([start(), start()]);
    const before = seederBuilds().length;
    expect(before).toBe(2);
    await Promise.allSettled([start()]);
    expect(seederBuilds().slice(before)).toEqual([`kept ${seeder}`]);
    cpSync(at("root"), at("other"), { recursive: true });
    await Promise.allSettled([start("other")]);
    expect(seederBuilds().at(-1)).toBe(`built ${seeder}`);
    expect(savedBinaries().filter((path) => path.endsWith("browserjourneyseed"))).toHaveLength(2);
    expect(readdirSync(at("cache"))).toEqual(["fractara-builds"]);
  });

  processTest("a cluster that cannot start", async () => {
    script("pg/pg_ctl", "echo no shared memory >&2; exit 1");
    await expect(start()).rejects.toThrow("no shared memory");
    expectClean();
  });

  processTest("a database error after the cluster starts", async () => {
    await expect(start()).rejects.toThrow();
    expect(calls().slice(1)).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    expectClean();
  });

  processTest("a cluster that exits although pg_ctl reports a failed stop", async () => {
    script("pg/pg_ctl", `for last; do :; done; echo "pg_ctl $last" >> ${JSON.stringify(at("calls"))}
      case "$last" in start) touch "$2/postmaster.pid";; stop) rm "$2/postmaster.pid"; exit 1;; esac`);
    await expect(start()).rejects.toThrow();
    expect(calls().slice(1)).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    expectClean();
  });

  processTest("cancelling while the binaries build", async () => {
    // Records SIGINT, so falling back to SIGKILL fails here however slow the host is.
    const builds = JSON.stringify(at("builds"));
    script("bin/go", `trap 'echo interrupted >> ${builds}; kill $!; exit 130' INT
      sleep ${STUCK_BUILD_S} > /dev/null 2>&1 &
      echo waiting >> ${builds}
      wait`);
    const cancel = new AbortController();
    const starting = start("root", cancel.signal);
    await until(starting, () => calls().includes("pg_ctl start") && lines("builds").length === 2);
    cancel.abort();
    await expect(starting).rejects.toThrow("closed");
    expect(lines("builds")).toEqual(["waiting", "waiting", "interrupted", "interrupted"]);
    expect(calls().slice(1)).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    expectClean();
  });

  processTest("cancelling during initdb, which never starts the server", async () => {
    script("bin/go", `exec sleep ${STUCK_BUILD_S}`);
    // Finishes only after the cancel, or if the test ends first.
    script("pg/initdb", `case "$1" in --version) echo "initdb (PostgreSQL) 16.8";;
      *) mkdir "$2"; echo initdb >> ${JSON.stringify(at("calls"))}
        while [ -e "$0" ] && [ ! -e ${JSON.stringify(at("cancelled"))} ]; do sleep 0.01; done;; esac`);
    const cancel = new AbortController();
    const starting = start("root", cancel.signal);
    await until(starting, () => calls().includes("initdb"));
    cancel.abort();
    writeFileSync(at("cancelled"), "");
    await expect(starting).rejects.toThrow("closed");
    expect(calls().slice(1)).toEqual(["initdb", "geodata stop"]);
    expectClean();
  });

  test("cancelling before anything starts", async () => {
    await expect(start("root", AbortSignal.abort())).rejects.toThrow();
    expect(calls()).toEqual([]);
    expect(existsSync(at("cache"))).toBe(false);
  });

  processTest("only builds see the Go directories", async () => {
    const record = (file: string) => `echo "$GOPATH $GOCACHE $GOMODCACHE" >> ${JSON.stringify(at(file))}`;
    script("bin/go", `${record("build-env")}; echo built > "$3"; chmod +x "$3"`);
    script("pg/initdb", `${record("other-env")}
      case "$1" in --version) echo "initdb (PostgreSQL) 16.8";; *) mkdir "$2";; esac`);
    Object.assign(process.env, { GOPATH: "/go/path", GOCACHE: "/go/cache", GOMODCACHE: "/go/mod" });
    await expect(start()).rejects.toThrow();
    const seen = (file: string) => new Set(readFileSync(at(file), "utf8").split("\n").map((line) => line.trim()));
    expect(seen("build-env")).toEqual(new Set(["/go/path /go/cache /go/mod", ""]));
    expect(seen("other-env")).toEqual(new Set([""]));
  });
});
