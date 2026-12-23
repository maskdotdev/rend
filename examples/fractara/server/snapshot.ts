// Copies everything a running disposable world has stored into a fresh clone of
// its template. The source gateway stays connected and its database is only read.
// PostgreSQL moves the rows itself through private files, so none pass through here.
import type { SQL } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

const LOOPBACK = "127.0.0.1";
const DATABASE = /^fractara_playtest_[0-9a-f]{16}_browser_proof$/;
// Excludes quotes and backslashes, so paths in the cluster can be SQL literals.
const DATA_DIRECTORY = /^\/[^'\\]*\/rend-fractara-pg-[A-Za-z0-9]{6}\/data$/;
const TABLE = "r";
const SEQUENCE = "S";
// Statements per round trip. Worlds have hundreds of tables, most of them small.
const BATCH_SIZE = 64;

const PLACE = `SELECT current_database()::text AS db, host(inet_server_addr()) AS host,
  current_setting('data_directory') AS data,
  EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database()
    AND backend_type = 'client backend' AND usename <> current_user) AS "inUse"`;

// As the first statement, this fixes the snapshot and only then reads the clock.
// Everything visible was therefore committed by atMs.
const MOMENT = `SELECT ceil(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS "atMs",
  EXISTS (SELECT FROM pg_largeobject_metadata) AS "largeObjects"`;

// Partitions are listed as tables, and their parents store nothing. Binary COPY
// embeds type OIDs. Clones of one template share those, so they are compared too.
// Triggers marked ALWAYS or REPLICA would still fire during the load.
const LAYOUT = `SELECT c.oid::text AS oid, c.relkind::text AS kind,
    format('%I.%I', n.nspname, c.relname) AS name, a.columns, a.types,
    c.relkind IN ('m', 'f') OR EXISTS (SELECT FROM pg_trigger t
      WHERE t.tgrelid = c.oid AND t.tgenabled IN ('A', 'R')) AS unsupported
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL (SELECT string_agg(format('%I', attname), ', ' ORDER BY attnum) AS columns,
      string_agg(format('%s:%s', atttypid, atttypmod), ',' ORDER BY attnum) AS types
    FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0 AND NOT attisdropped AND attgenerated = '') a
  WHERE c.relkind IN ('${TABLE}', '${SEQUENCE}', 'm', 'f')
    AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  ORDER BY c.oid`;

type Connection = Pick<SQL, "unsafe">;
interface Place { db: string; host: string | null; data: string; inUse: boolean }
interface Relation { oid: string; kind: string; name: string; columns: string; types: string; unsupported: boolean }
interface TableCopy { name: string; columns: string; file: string; rows: number }
/** `last` stays text, because a bigint may not fit a JavaScript number. */
interface SequenceState { name: string; last: string; called: boolean }
interface Snapshot { atMs: number; layout: Relation[]; tables: TableCopy[]; sequences: SequenceState[] }

/** Refuses anything but two generated databases in one private cluster. Returns its directory. */
async function sharedCluster(source: Connection, destination: Connection): Promise<string> {
  const [[from], [to]]: Place[][] = await Promise.all([source.unsafe(PLACE), destination.unsafe(PLACE)]);
  for (const { db, host, data } of [from, to]) {
    if (!DATABASE.test(db) || host !== LOOPBACK || !DATA_DIRECTORY.test(data)) {
      throw Error("Snapshots require generated Fractara playtest databases in a private loopback cluster");
    }
  }
  if (from.data !== to.data) throw Error("The snapshot source and destination are in different clusters");
  if (from.db === to.db) throw Error("The snapshot source and destination are the same database");
  // Also catches swapped arguments before they can erase a live world.
  if (to.inUse) throw Error("The snapshot destination is already in use");
  return dirname(to.data);
}

/** Runs statements of one kind in order, in batches. Returns the row count of each. */
async function runAll(tx: Connection, command: "COPY" | "DELETE", statements: string[]): Promise<number[]> {
  const counts: number[] = [];
  for (let start = 0; start < statements.length; start += BATCH_SIZE) {
    const batch = statements.slice(start, start + BATCH_SIZE);
    const reply = await tx.unsafe(batch.join(";\n")).simple();
    // Bun wraps receipts in an array only when there are several.
    const receipts = batch.length === 1 ? [reply] : reply;
    if (receipts?.length !== batch.length) {
      throw Error(`PostgreSQL sent ${receipts?.length ?? 0} receipts for ${batch.length} ${command} statements`);
    }
    for (const receipt of receipts) {
      // Bun reports a count of 0 for a reply it did not recognize.
      if (receipt?.command !== command || !Number.isSafeInteger(receipt.count) || receipt.count < 0) {
        throw Error(`PostgreSQL did not report a ${command} row count`);
      }
      counts.push(receipt.count);
    }
  }
  return counts;
}

async function capture(tx: Connection, dir: string): Promise<Snapshot> {
  const [{ atMs, largeObjects }] = await tx.unsafe(MOMENT);
  if (largeObjects) throw Error("Snapshots do not support large objects");
  const layout: Relation[] = await tx.unsafe(LAYOUT);
  const unsupported = layout.filter((relation) => relation.unsupported).map(({ name }) => name);
  if (unsupported.length) throw Error(`Snapshots do not support ${unsupported.join(", ")}`);

  const targets = layout
    .filter(({ kind }) => kind === TABLE)
    .map(({ name, columns }, index) => ({ name, columns, file: join(dir, `${index}.copy`) }));
  const copied = await runAll(tx, "COPY", targets.map(({ name, columns, file }) =>
    `COPY ${name} (${columns}) TO '${file}' (FORMAT binary)`));
  const tables: TableCopy[] = targets.map((target, index) => ({ ...target, rows: copied[index] }));
  // Sequences ignore snapshots. Read last, they are never behind the copied rows.
  const sequences: SequenceState[] = [];
  for (const { name } of layout.filter(({ kind }) => kind === SEQUENCE)) {
    const [state] = await tx.unsafe(`SELECT last_value::text AS last, is_called AS called FROM ${name}`);
    sequences.push({ name, last: state.last, called: state.called });
  }
  return { atMs, layout, tables, sequences };
}

async function restore(tx: Connection, { layout, tables, sequences }: Snapshot) {
  const actual: Relation[] = await tx.unsafe(LAYOUT);
  if (JSON.stringify(actual) !== JSON.stringify(layout)) {
    throw Error("The snapshot source and destination have different schemas");
  }
  // Skips foreign keys and ordinary triggers. The copied rows already reflect both.
  await tx.unsafe("SET LOCAL session_replication_role = replica");
  await runAll(tx, "DELETE", tables.map(({ name }) => `DELETE FROM ONLY ${name}`));
  const filled = tables.filter(({ rows }) => rows > 0);
  const loaded = await runAll(tx, "COPY", filled.map(({ name, columns, file }) =>
    `COPY ${name} (${columns}) FROM '${file}' (FORMAT binary)`));
  for (const [index, { name, rows }] of filled.entries()) {
    if (loaded[index] !== rows) throw Error(`Loaded ${loaded[index]} of ${rows} rows into ${name}`);
  }
  for (const { name, last, called } of sequences) {
    await tx.unsafe("SELECT setval($1::text::regclass, $2::text::bigint, $3::boolean)", [name, last, called]);
  }
}

/**
 * Replaces all rows and sequence states in `destination` with one consistent
 * snapshot of `source`. Both need superuser connections. `destination` must be
 * an unused clone of the same template. On failure, dispose of it, because
 * sequence changes do not roll back.
 *
 * `tables` includes empty ones. `atMs` is the server's clock at the snapshot.
 */
export async function copySnapshot(
  source: SQL,
  destination: SQL,
): Promise<{ tables: number; rows: number; atMs: number }> {
  const cluster = await sharedCluster(source, destination);
  // Only the owner can enter it. The server runs as the same user.
  const dir = await mkdtemp(join(cluster, "snapshot-"));
  try {
    const snapshot = await source.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", (tx) => capture(tx, dir));
    await destination.begin((tx) => restore(tx, snapshot));
    const { atMs, tables } = snapshot;
    return { tables: tables.length, rows: tables.reduce((sum, { rows }) => sum + rows, 0), atMs };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
