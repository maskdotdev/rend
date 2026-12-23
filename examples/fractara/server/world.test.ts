// Offline checks. Stub tools stand in for Fractara, Go and PostgreSQL.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    expect(log).toEqual(["world new", "world new", "template new", "template old", "release"]);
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
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  let dir = "";
  const at = (path: string) => join(dir, path);
  const script = (path: string, body: string) => writeFileSync(at(path), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const calls = () => (existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").trim().split("\n") : []);
  const start = () => startPool({ root: at("root"), postgresBin: at("pg"), cache: at("cache") });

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
    script("bin/go", "exit 0");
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
    expect(readdirSync(at("cache"))).toEqual([]);
    expect(readdirSync(at("tmp"))).toEqual([]);
    expect(calls()[0]).toBe(`geodata ${at("root/.cache/playtest/geodata")}`);
    expect(calls().at(-1)).toBe("geodata stop");
  };

  test("a failed Go build", async () => {
    script("bin/go", "echo broken build >&2; exit 1");
    await expect(start()).rejects.toThrow("broken build");
    expectClean();
  });

  test("another PostgreSQL version", async () => {
    script("pg/initdb", 'echo "initdb (PostgreSQL) 15.2"');
    await expect(start()).rejects.toThrow("PostgreSQL 16");
    expectClean();
  });

  test("a cluster that cannot start", async () => {
    script("pg/pg_ctl", "echo no shared memory >&2; exit 1");
    await expect(start()).rejects.toThrow("no shared memory");
    expectClean();
  });

  test("a database error after the cluster starts", async () => {
    await expect(start()).rejects.toThrow();
    expect(calls().slice(1)).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    expectClean();
  });
});
