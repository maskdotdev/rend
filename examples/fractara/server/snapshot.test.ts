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
  /** Replaces the whole reply to a batch, given its receipts and statements. */
  tamper?: (receipts: any[], batch: string[]) => unknown;
}

/** Like Bun's results, an empty array with extra properties. */
const receipt = (command: string, count: unknown) => Object.assign([], { command, count });
/** Bun wraps receipts in an array only when there are several. */
const bunReply = (receipts: any[]) => (receipts.length === 1 ? receipts[0] : receipts);
/** Splits on semicolons outside quotes. A doubled quote reads as two quoted parts. */
const split = (text: string) => (text.match(/(?:"[^"]*"|'[^']*'|[^;"'])+/g) ?? []).map((part) => part.trim());

function fake(
  db: string,
  state: State,
  { place, layout = LAYOUT, largeObjects = false, intercept, tamper = bunReply }: Options = {},
) {
  const log: string[] = [];
  const batches: string[][] = [];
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
      return receipt("COPY", state.rows[name].length);
    }
    if (direction === "FROM") {
      const rows = JSON.parse(readFileSync(file, "utf8"));
      state.rows[name].push(...rows);
      return receipt("COPY", rows.length);
    }
    if (text.startsWith("DELETE FROM ONLY ")) {
      const cleared = text.slice("DELETE FROM ONLY ".length);
      const count = state.rows[cleared].length;
      state.rows[cleared] = [];
      return receipt("DELETE", count);
    }
    if (text.startsWith("SELECT last_value::text")) return [state.sequences[text.split(" FROM ")[1]]];
    if (text.startsWith("SELECT setval(")) {
      const [sequence, last, called] = params;
      state.sequences[sequence] = { last, called };
      return [];
    }
    throw Error(`Unexpected statement: ${text}`);
  };
  const run = (text: string, params?: any[]) => {
    log.push(text);
    return intercept?.(text) ?? answer(text, params);
  };
  // Like PostgreSQL, stops a batch at its first error.
  const runBatch = async (text: string) => {
    const batch = split(text);
    batches.push(batch);
    return tamper(batch.map((statement) => run(statement)), batch);
  };
  // As in Bun, a query runs only once it is awaited.
  const unsafe = (text: string, params?: any[]) => ({
    simple: () => runBatch(text),
    then: (resolve: any, reject: any) => (async () => run(text, params))().then(resolve, reject),
  });
  const begin = async (...args: any[]) => {
    const work = args.pop();
    log.push(["BEGIN", ...args].join(" "));
    const before = structuredClone(state.rows);
    try {
      const result = await work({ unsafe });
      log.push("COMMIT");
      return result;
    } catch (error) {
      state.rows = before;
      log.push("ROLLBACK");
      throw error;
    }
  };
  return { sql: { unsafe, begin } as unknown as SQL, state, log, batches, directories };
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
    destination: { intercept: (text) => (text.startsWith("COPY") ? receipt("COPY", 0) : undefined) },
  }, "Loaded 0 of 2 rows into public.players"],
  // An unrecognized reply must not pass for an empty table.
  ["the row count is unknown", {
    source: { intercept: (text) => (text.startsWith("COPY") ? receipt("", 0) : undefined) },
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

// Two full batches and a lone statement. One empty table leaves exactly two to load.
const MANY = 129;
const EMPTY = 5;
// In the second batch of every phase.
const MIDDLE = 100;
// Valid quoted identifiers can contain a separator, a format specifier and quotes.
const manyName = (index: number) => `game."t;%s ""${index}"`;
const MANY_LAYOUT = Array.from({ length: MANY }, (_, index) => relation(`${index}`, "r", manyName(index), `"a;b", "%I"`));
const manyState = (rows: (index: number) => string[]): State =>
  ({ rows: Object.fromEntries(MANY_LAYOUT.map(({ name }, index) => [name, rows(index)])), sequences: {} });
const manyPlayed = () => manyState((index) =>
  Array.from({ length: index === EMPTY ? 0 : 1 + (index % 4) }, (_, row) => `${index}:${row}`));
const manySeeded = () => manyState(() => ["template"]);

type Side = "source" | "destination";
const COPY_TO = /^COPY .+ TO '/;
const DELETE = /^DELETE FROM ONLY /;
const COPY_FROM = /^COPY .+ FROM '/;
const phases: [string, Side, RegExp][] = [
  ["COPY TO", "source", COPY_TO],
  ["DELETE", "destination", DELETE],
  ["COPY FROM", "destination", COPY_FROM],
];
/** Sizes of the batches made up entirely of one phase's statements. */
const sizes = (batches: string[][], phase: RegExp) =>
  batches.filter((batch) => batch.every((text) => phase.test(text))).map((batch) => batch.length);
const isMiddle = (text: string) => text.includes(manyName(MIDDLE));

test("batches each phase and gives every table its own rows", async () => {
  const source = fake(SOURCE, manyPlayed(), { layout: MANY_LAYOUT });
  const destination = fake(DESTINATION, manySeeded(), { layout: MANY_LAYOUT });
  const rows = Object.values(manyPlayed().rows).flat().length;
  expect(await copySnapshot(source.sql, destination.sql)).toEqual({ tables: MANY, rows, atMs: AT_MS });
  expect(destination.state).toEqual(manyPlayed());
  expect(sizes(source.batches, COPY_TO)).toEqual([64, 64, 1]);
  expect(source.batches).toHaveLength(3);
  // All deletes come first, because no batch mixes phases.
  expect(sizes(destination.batches.slice(0, 3), DELETE)).toEqual([64, 64, 1]);
  expect(sizes(destination.batches.slice(3), COPY_FROM)).toEqual([64, 64]);
  expect(destination.batches).toHaveLength(5);
});

test("sends no empty batches", async () => {
  const empty = () => manyState(() => []);
  const destination = fake(DESTINATION, manySeeded(), { layout: MANY_LAYOUT });
  await copySnapshot(fake(SOURCE, empty(), { layout: MANY_LAYOUT }).sql, destination.sql);
  expect(destination.state).toEqual(empty());
  expect(destination.batches).toHaveLength(3);

  const source = fake(SOURCE, played(), { layout: [LAYOUT[1]] });
  const tableless = fake(DESTINATION, seeded(), { layout: [LAYOUT[1]] });
  expect(await copySnapshot(source.sql, tableless.sql)).toEqual({ tables: 0, rows: 0, atMs: AT_MS });
  expect([...source.batches, ...tableless.batches]).toEqual([]);
});

/** Runs a copy that must fail on one side, and checks that nothing is left behind. */
async function failCleanly(side: Side, options: Options, message: string, layout = MANY_LAYOUT) {
  const source = fake(SOURCE, manyPlayed(), { layout, ...(side === "source" ? options : {}) });
  const destination = fake(DESTINATION, manySeeded(), { layout, ...(side === "destination" ? options : {}) });
  await expect(copySnapshot(source.sql, destination.sql)).rejects.toThrow(message);
  const failed = side === "source" ? source : destination;
  expect(failed.log.at(-1)).toBe("ROLLBACK");
  if (side === "source") expect(destination.log).not.toContain("BEGIN");
  expect(source.state).toEqual(manyPlayed());
  expect(destination.state).toEqual(manySeeded());
  expect(readdirSync(cluster)).toEqual([]);
  return failed;
}

const damages: [string, (receipts: any[]) => unknown, string][] = [
  ["a missing receipt", (receipts) => receipts.slice(1), "63 receipts for 64"],
  ["an extra receipt", (receipts) => [...receipts, receipts[0]], "65 receipts for 64"],
  ["one receipt for the whole batch", (receipts) => receipts[0], "0 receipts for 64"],
  ["no reply", () => undefined, "0 receipts for 64"],
  ["an unrecognized receipt", (receipts) => receipts.with(9, receipt("", 0)), "row count"],
  ["another command's receipt", (receipts) => receipts.with(9, receipt("SELECT", 1)), "row count"],
  ["a negative count", (receipts) => receipts.with(9, receipt(receipts[9].command, -1)), "row count"],
  ["a receipt without a count", (receipts) => receipts.with(9, receipt(receipts[9].command, undefined)), "row count"],
];
const loneDamages: [string, (receipts: any[]) => unknown][] = [
  ["two receipts", ([only]) => [only, only]],
  ["no reply", () => undefined],
  ["an unrecognized receipt", () => receipt("", 0)],
];
for (const [name, side, phase] of phases) {
  test(`an error inside a ${name} batch rolls back`, async () => {
    const { log } = await failCleanly(side, {
      intercept: (text) => {
        if (phase.test(text) && isMiddle(text)) throw Error("disk full");
      },
    }, "disk full");
    expect(isMiddle(log[log.length - 2])).toBe(true);
  });

  test.each(damages)(`refuses %s from a ${name} batch`, async (_, damage, message) => {
    const { batches } = await failCleanly(side, {
      tamper: (receipts, batch) =>
        phase.test(batch[0]) && batch.some(isMiddle) ? damage(receipts) : bunReply(receipts),
    }, message);
    // Nothing is sent after the bad reply.
    const last = batches[batches.length - 1];
    expect(phase.test(last[0]) && last.some(isMiddle)).toBe(true);
  });

  test.each(loneDamages)(`refuses %s from a lone ${name}`, async (_, damage) => {
    await failCleanly(side, {
      tamper: (receipts, [only]) => (phase.test(only) ? damage(receipts) : bunReply(receipts)),
    }, "row count", MANY_LAYOUT.slice(0, 1));
  });
}

test.each([["fewer", -1], ["more", 1]] as [string, number][])("refuses %s rows than one table in a batch had", async (_, off) => {
  const rows = manyPlayed().rows[manyName(MIDDLE)].length;
  await failCleanly("destination", {
    intercept: (text) => (COPY_FROM.test(text) && isMiddle(text) ? receipt("COPY", rows + off) : undefined),
  }, `Loaded ${rows + off} of ${rows} rows into ${manyName(MIDDLE)}`);
});
