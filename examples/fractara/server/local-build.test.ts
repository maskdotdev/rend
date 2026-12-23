// Offline checks with a fake Go. They cover which file is launched, not how long
// macOS takes to scan it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildLocal } from "./local-build";

const ARGS = ["-tags=devfixture", "./cmd/tool"];
// Spans several comparison chunks and ends inside one.
const LARGE = "x".repeat((5 << 19) + 7);

let dir = "";
let saved = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rend-local-build-"));
  saved = join(dir, "saved-tool");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (path: string) => readFileSync(path, "utf8");
const inode = (path: string) => statSync(path).ino;
function pool(name: string): string {
  mkdirSync(join(dir, name));
  return join(dir, name, "tool");
}

/** Like Go, keeps a current output and otherwise rewrites it in place. */
const go = (source: string, after?: (output: string) => void) => async (command: string[]) => {
  const output = command[3];
  expect(command).toEqual(["go", "build", "-o", output, ...ARGS]);
  if (!existsSync(output) || read(output) !== source) writeFileSync(output, source, { mode: 0o755 });
  after?.(output);
};
const build = (output: string, source: string, after?: (output: string) => void) =>
  buildLocal(ARGS, output, saved, go(source, after));

test("unchanged builds launch the same file and leave nothing behind", async () => {
  const [a, b, c] = [pool("a"), pool("b"), pool("c")];
  expect(await build(a, LARGE)).toBe(a);
  let runs = 0;
  for (const output of [b, c]) {
    expect(await build(output, LARGE, () => {
      runs++;
      // Go must never see a file that another pool can launch.
      expect(statSync(output).nlink).toBe(1);
      expect(inode(output)).not.toBe(inode(saved));
    })).toBe(output);
    expect(inode(output)).toBe(inode(a));
  }
  expect(runs).toBe(2);
  expect(statSync(c).mode & 0o777).toBe(statSync(a).mode & 0o777);
  expect(inode(saved)).toBe(inode(a));
  expect(readdirSync(dir).sort()).toEqual(["a", "b", "c", "saved-tool"]);
  for (const name of ["a", "b", "c"]) expect(readdirSync(join(dir, name))).toEqual(["tool"]);
  // Closing a pool removes only its own link.
  rmSync(join(dir, "a"), { recursive: true });
  expect(read(b)).toBe(LARGE);
  expect(read(saved)).toBe(LARGE);
});

test("a changed build is saved without touching a running pool", async () => {
  const [a, b] = [pool("a"), pool("b")];
  await build(a, LARGE);
  const before = inode(a);
  const changed = `${LARGE.slice(0, -1)}y`;
  await build(b, changed);
  expect([read(a), read(b), read(saved)]).toEqual([LARGE, changed, changed]);
  expect(inode(a)).toBe(before);
  expect(readdirSync(join(dir, "b"))).toEqual(["tool"]);
});

test("a pool launches its own build when another one publishes meanwhile", async () => {
  const output = pool("a");
  await build(pool("first"), "old");
  await build(output, "old", () => {
    writeFileSync(join(dir, "other"), "new", { mode: 0o755 });
    renameSync(join(dir, "other"), saved);
  });
  expect(read(output)).toBe("old");
  // A later rename does not reach it either.
  writeFileSync(join(dir, "other"), "newer", { mode: 0o755 });
  renameSync(join(dir, "other"), saved);
  expect(read(output)).toBe("old");
});

test("concurrent pools each launch what they built", async () => {
  const sources = Array.from({ length: 12 }, (_, i) => `source ${i % 3}`);
  const outputs = sources.map((_, i) => pool(`p${i}`));
  await Promise.all(outputs.map((output, i) => build(output, sources[i])));
  expect(outputs.map(read)).toEqual(sources);
  expect(sources).toContain(read(saved));
});

test("building again at the same path leaves the shared file alone", async () => {
  const [a, b] = [pool("a"), pool("b")];
  await build(a, "old");
  await build(b, "old");
  await build(a, "new");
  expect([read(a), read(b), read(saved)]).toEqual(["new", "old", "new"]);
});

test("a saved file with other permissions is replaced, not launched", async () => {
  const [a, b] = [pool("a"), pool("b")];
  await build(a, "same");
  await build(b, "same", () => chmodSync(saved, 0o777));
  expect(inode(b)).not.toBe(inode(a));
  expect(statSync(b).mode & 0o002).toBe(0);
  expect(inode(saved)).toBe(inode(b));
});

test("falls back to copies when files cannot be linked", async () => {
  const [a, b] = [pool("a"), pool("b")];
  // Occupied names make both links fail.
  const block = (output: string) => {
    for (const suffix of [".saved", ".next"]) writeFileSync(output + suffix, "", { mode: 0o755 });
  };
  await build(a, "same", block);
  await build(b, "same", block);
  expect([read(a), read(b), read(saved)]).toEqual(["same", "same", "same"]);
  expect(new Set([a, b, saved].map(inode)).size).toBe(3);
  expect(statSync(saved).mode & 0o111).toBe(0o111);
});

test("a failed build keeps the saved binary", async () => {
  await build(pool("a"), "old");
  const before = inode(saved);
  const failed = build(pool("b"), "broken", () => {
    throw Error("exit 1");
  });
  await expect(failed).rejects.toThrow("exit 1");
  expect(read(saved)).toBe("old");
  expect(inode(saved)).toBe(before);
});
