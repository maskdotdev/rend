// Stops the real driver while stub builds hang and a stub cluster is running.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TIMEOUT_MS = 15_000;
const BUILDS = 2;

let dir = "";
let driver: ChildProcess;
let exited: Promise<number | string | null>;
const at = (path: string) => join(dir, path);
const lines = (path: string) => (existsSync(at(path)) ? readFileSync(at(path), "utf8").trim().split("\n") : []);
const script = (path: string, body: string) => writeFileSync(at(path), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const until = async (done: () => boolean) => {
  while (!done()) await Bun.sleep(5);
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "rend-worker-test-")));
  const modules = {
    "root/packages/shared/src/aoi-v3": ["index.ts", "export {};"],
    "root/packages/client/tests/playtest": ["geodata.ts", `import { appendFileSync } from "node:fs";
      export const geodataCache = () =>
        ({ env: {}, stop: () => appendFileSync(${JSON.stringify(at("calls"))}, "geodata stop\\n") });`],
    "root/scripts": ["frac-dev.ts", "export const provisionLocalRuntimeLogin = async () => {};"],
  };
  for (const [path, [name, source]] of Object.entries(modules)) {
    mkdirSync(at(path), { recursive: true });
    writeFileSync(join(at(path), name), source);
  }
  for (const path of ["root/server", "pg", "bin", "tmp"]) mkdirSync(at(path));
  script("bin/go", `echo $$ >> ${JSON.stringify(at("builds"))}; exec sleep 60`);
  script("pg/initdb", `case "$1" in --version) echo "initdb (PostgreSQL) 16.8";; *) mkdir "$2";; esac`);
  // Stopping takes long enough for a second signal to arrive meanwhile.
  script("pg/pg_ctl", `for last; do :; done
    case "$last" in start) touch "$2/postmaster.pid";; esac
    echo "pg_ctl $last" >> ${JSON.stringify(at("calls"))}
    case "$last" in stop) sleep 0.3; rm "$2/postmaster.pid";; esac`);
  driver = spawn(process.execPath,
    ["--no-env-file", join(import.meta.dir, "worker.ts"), at("root"), at("pg"), at("cache")],
    { stdio: ["pipe", "pipe", "inherit"], env: { PATH: `${at("bin")}:${process.env.PATH}`, TMPDIR: at("tmp") } });
  exited = new Promise((resolve) => driver.once("exit", (code, signal) => resolve(signal ?? code)));
});
afterEach(() => {
  driver.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

const signalTwice = (name: NodeJS.Signals) => async () => {
  driver.kill(name);
  await until(() => lines("calls").includes("pg_ctl stop"));
  driver.kill(name);
};
const causes: [string, () => unknown, number][] = [
  ["stdin ends", () => driver.stdin!.end(), 0],
  ["SIGINT arrives twice", signalTwice("SIGINT"), 0],
  ["SIGTERM arrives twice", signalTwice("SIGTERM"), 0],
  ["stdout breaks while stdin stays open", () => {
    driver.stdout!.destroy();
    // Inspection answers at once, even during startup.
    driver.stdin!.write(JSON.stringify({ key: "a", id: 1, op: "inspect" }) + "\n");
  }, 0],
  ["a request is malformed", () => driver.stdin!.write("not json\n"), 1],
];
for (const [name, cause, status] of causes) {
  test(`cancels startup and removes everything when ${name}`, async () => {
    await until(() => lines("calls").includes("pg_ctl start") && lines("builds").length === BUILDS);
    await cause();
    expect(await exited).toBe(status);
    expect(lines("calls")).toEqual(["pg_ctl start", "pg_ctl stop", "geodata stop"]);
    for (const pid of lines("builds")) expect(() => process.kill(Number(pid), 0)).toThrow();
    expect(readdirSync(at("tmp"))).toEqual([]);
    expect(readdirSync(at("cache"))).toEqual(["fractara-builds"]);
  }, TIMEOUT_MS);
}
