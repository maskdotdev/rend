// Offline checks. The fake databases move real files but do not parse SQL, so
// isolation, catalog queries and binary COPY still need a run on PostgreSQL 16.
import type { SQL } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copySnapshot } from "./snapshot";

const SOURCE = "fractara_playtest_0123456789abcdef_browser_proof";
const DESTINATION = "fractara_playtest_fedcba9876543210_browser_proof";
const AT_MS = 1_790_000_000_123;
// One more than JavaScript numbers can represent exactly.
const BIG = "9007199254740993";

const relation = (oid: string, kind: string, name: string, columns: string) =>
  ({ oid, kind, name, columns, types: "25:-1", unsupported: false });
const LAYOUT = [
  relation("10", "r", "public.players", "id, name"),
  relation("11", "S", "public.events_id_seq", "last_value"),
  relation("12", "r", `game."Odd ""name"`, `"order"`),
  relation("13", "r", "public.empty", "id"),
];
type State = { rows: Record<string, string[]>; sequences: Record<string, { last: string; called: boolean }> };
const played = (): State => ({
  rows: { "public.players": ["a", "b"], [`game."Odd ""name"`]: ["c"], "public.empty": [] },
  sequences: { "public.events_id_seq": { last: BIG, called: false } },
});
const seeded = (): State => ({
  rows: { "public.players": ["template"], [`game."Odd ""name"`]: [], "public.empty": ["template"] },
  sequences: { "public.events_id_seq": { last: "1", called: true } },
});

let cluster = "";
beforeEach(() => {
  cluster = mkdtempSync(join(realpathSync(tmpdir()), "rend-fractara-pg-"));
});
afterEach(() => rmSync(cluster, { recursive: true, force: true }));

interface Options {
  place?: object;
  layout?: object[];
  largeObjects?: boolean;
  /** Replaces the reply to matching statements, or throws. */
  intercept?: (text: string) => unknown;
}

function fake(db: string, state: State, { place, layout = LAYOUT, largeObjects = false, intercept }: Options = {}) {
  const log: string[] = [];
  const directories: { path: string; mode: number }[] = [];
  const answer = (text: string, params: any[] = []): unknown => {
    if (text.includes("data_directory")) {
      return [{ db, host: "127.0.0.1", data: join(cluster, "data"), inUse: false, ...place }];
    }
    if (text.includes("clock_timestamp")) return [{ atMs: AT_MS, largeObjects }];
    if (text.includes("FROM pg_class")) return layout;
    if (text.startsWith("SET LOCAL ")) return [];
    const [, name, , direction, file] = text.match(/^COPY (.+) \((.+)\) (TO|FROM) '(.+)' \(FORMAT binary\)$/) ?? [];
    if (direction === "TO") {
      directories.push({ path: dirname(file), mode: statSync(dirname(file)).mode & 0o777 });
      writeFileSync(file, JSON.stringify(state.rows[name]), { flag: "wx" });
      return { command: "COPY", count: state.rows[name].length };
    }
    if (direction === "FROM") {
      const rows = JSON.parse(readFileSync(file, "utf8"));
      state.rows[name].push(...rows);
      return { command: "COPY", count: rows.length };
    }
    if (text.startsWith("DELETE FROM ONLY ")) {
      state.rows[text.slice("DELETE FROM ONLY ".length)] = [];
      return [];
    }
    if (text.startsWith("SELECT last_value::text")) return [state.sequences[text.split(" FROM ")[1]]];
    if (text.startsWith("SELECT setval(")) {
      const [sequence, last, called] = params;
      state.sequences[sequence] = { last, called };
      return [];
    }
    throw Error(`Unexpected statement: ${text}`);
  };
  const unsafe = async (text: string, params?: any[]) => {
    log.push(text);
    return intercept?.(text) ?? answer(text, params);
  };
  const begin = async (...args: any[]) => {
    const work = args.pop();
    log.push(["BEGIN", ...args].join(" "));
    try {
      const result = await work({ unsafe });
      log.push("COMMIT");
      return result;
    } catch (error) {
      log.push("ROLLBACK");
      throw error;
    }
  };
  return { sql: { unsafe, begin } as unknown as SQL, state, log, directories };
}
const at = (log: string[], start: string) => log.findIndex((text) => text.startsWith(start));

test("replaces template state with the source's rows and exact sequences", async () => {
  const source = fake(SOURCE, played());
  const destination = fake(DESTINATION, seeded());
  expect(await copySnapshot(source.sql, destination.sql)).toEqual({ tables: 3, rows: 3, atMs: AT_MS });
  expect(destination.state).toEqual(played());
  expect(source.state).toEqual(played());
});

test("reads the source in one read-only snapshot, with the clock first and sequences last", async () => {
  const source = fake(SOURCE, played());
  await copySnapshot(source.sql, fake(DESTINATION, seeded()).sql);
  const begin = at(source.log, "BEGIN");
  expect(source.log[begin]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  expect(source.log[begin + 1]).toContain("clock_timestamp()");
  expect(source.log.at(-2)).toStartWith("SELECT last_value::text");
  expect(source.log.at(-1)).toBe("COMMIT");
  for (const text of source.log) expect(text).toMatch(/^(SELECT|COPY .+ TO|BEGIN|COMMIT)\b/);
});

test("clears every table under the replica role before loading only those with rows", async () => {
  const destination = fake(DESTINATION, seeded());
  await copySnapshot(fake(SOURCE, played()).sql, destination.sql);
  const { log } = destination;
  const lastDelete = log.findLastIndex((text) => text.startsWith("DELETE"));
  expect(at(log, "BEGIN")).toBeLessThan(at(log, "SET LOCAL session_replication_role = replica"));
  expect(at(log, "SET LOCAL session_replication_role = replica")).toBeLessThan(at(log, "DELETE"));
  expect(lastDelete).toBeLessThan(at(log, "COPY"));
  expect(log.filter((text) => text.startsWith("DELETE"))).toHaveLength(3);
  expect(log.filter((text) => text.startsWith("COPY"))).toHaveLength(2);
});

test("files stay in one private cluster directory that is removed afterwards", async () => {
  const source = fake(SOURCE, played());
  await copySnapshot(source.sql, fake(DESTINATION, seeded()).sql);
  expect(new Set(source.directories.map(({ path }) => path)).size).toBe(1);
  expect(dirname(source.directories[0].path)).toBe(cluster);
  expect(source.directories[0].mode).toBe(0o700);
  expect(readdirSync(cluster)).toEqual([]);
});

const otherData = "/tmp/rend-fractara-pg-abc123/data";
const places: [string, { source?: object; destination?: object }, string][] = [
  ["another source database", { source: { db: "fractara" } }, "generated Fractara"],
  ["a destination name with a suffix", { destination: { db: `${DESTINATION}_2` } }, "generated Fractara"],
  ["a remote server", { source: { host: "10.0.0.5" } }, "generated Fractara"],
  ["a Unix socket", { destination: { host: null } }, "generated Fractara"],
  ["an ordinary cluster", { destination: { data: "/usr/local/var/postgres" } }, "generated Fractara"],
  ["a path that could end a literal", { source: { data: "/tmp/a'b/rend-fractara-pg-abc123/data" } }, "generated Fractara"],
  ["two clusters", { destination: { data: otherData } }, "different clusters"],
  ["one database twice", { destination: { db: SOURCE } }, "same database"],
  ["a destination with a gateway", { destination: { inUse: true } }, "already in use"],
];
test.each(places)("refuses %s before any transaction", async (_, wrong, message) => {
  const source = fake(SOURCE, played(), { place: wrong.source });
  const destination = fake(DESTINATION, seeded(), { place: wrong.destination });
  await expect(copySnapshot(source.sql, destination.sql)).rejects.toThrow(message);
  expect([...source.log, ...destination.log].filter((text) => !text.includes("data_directory"))).toEqual([]);
  expect(readdirSync(cluster)).toEqual([]);
});

const failing = (start: string) => (text: string) => {
  if (text.startsWith(start)) throw Error("disk full");
};
const failures: [string, { source?: Options; destination?: Options }, string][] = [
  ["the source cannot be written out", { source: { intercept: failing("COPY game") } }, "disk full"],
  ["the destination cannot be loaded", { destination: { intercept: failing("COPY game") } }, "disk full"],
  ["the schemas differ", { destination: { layout: LAYOUT.with(0, { ...LAYOUT[0], types: "26:-1" }) } }, "different schemas"],
  ["a relation is unsupported", { source: { layout: [{ ...LAYOUT[0], unsupported: true }] } }, "public.players"],
  ["large objects exist", { source: { largeObjects: true } }, "large objects"],
  ["rows go missing", {
    destination: { intercept: (text) => (text.startsWith("COPY") ? { command: "COPY", count: 0 } : undefined) },
  }, "Loaded 0 of 2 rows into public.players"],
  // An unrecognized reply must not pass for an empty table.
  ["the row count is unknown", {
    source: { intercept: (text) => (text.startsWith("COPY") ? { command: "", count: 0 } : undefined) },
  }, "row count"],
];
test.each(failures)("rolls back and removes its files when %s", async (_, options, message) => {
  const source = fake(SOURCE, played(), options.source);
  const destination = fake(DESTINATION, seeded(), options.destination);
  await expect(copySnapshot(source.sql, destination.sql)).rejects.toThrow(message);
  expect((options.source ? source : destination).log.at(-1)).toBe("ROLLBACK");
  // The destination is untouched unless the whole source was captured.
  if (options.source) expect(destination.log).not.toContain("BEGIN");
  expect(source.state).toEqual(played());
  expect(readdirSync(cluster)).toEqual([]);
});
