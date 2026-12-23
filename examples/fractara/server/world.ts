// Disposable Fractara worlds. Each has its own gateway and database, cloned from
// an offline template that the real seeder prepared in a private cluster.
import { SQL } from "bun";
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, rename } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Host, Image, Proof, SeatLogin, SharedPool } from "./shared";
import { copySnapshot } from "./snapshot";

const LOOPBACK = "127.0.0.1";
const INHERITED = ["PATH", "HOME", "USER", "TMPDIR", "LANG", "SHELL", "SYSTEMROOT"];
// Only `go build` sees these.
const GO_PATHS = ["GOPATH", "GOCACHE", "GOMODCACHE"];
const GATEWAY_ROLE = "fractara_gateway";
// Seeded sessions and the loot bonus last 30 minutes, so clones of a template
// this young keep at least 20.
const TEMPLATE_MAX_AGE_MS = 10 * 60_000;
const GATEWAY_START_MS = 180_000;
const HEALTH_TIMEOUT_MS = 1_000;
const HEALTH_POLL_MS = 100;
const STOP_GRACE_MS = 5_000;
const PORT_ATTEMPTS = 3;
const OUTPUT_TAIL = 4_096;
// Several gateways share the cluster, each with its own connection pool.
const MAX_CONNECTIONS = 300;

type Env = Record<string, string>;
type Place = { id: string; lat: number; lng: number };
export type Character = Place & { username: string; level: number; zone_id: string; cell_id: string };
export type Mob = Place & {
  species: string; world_zone_id: string; cell_id: string; health: number; loot_item_id: string;
};
export type LootState = { kills: number; ground: number; bag: number };
export interface World {
  url: string;
  origin: string;
  /** Session token. Worlds cloned from one template share it. Never log it. */
  token: string;
  character: Character;
  mob: Mob;
  lootState(): Promise<LootState>;
  close(): Promise<void>;
}
export interface Pool {
  open(): Promise<World>;
  close(): Promise<void>;
}
interface Closable {
  close(): Promise<void>;
}
interface Template extends Closable {
  freshUntil: number;
  admin: SQL;
  db: string;
  /** One per player, in the seeder's order. */
  logins: SeatLogin[];
  mob: Mob;
  ownerUrl(db: string): string;
  runtimeUrl(db: string): string;
}
/** How to seed a template. `read` may still change the database at `ownerUrl`. */
interface Fixture {
  players: number;
  flags: string[];
  read(manifest: string, db: string, ownerUrl: string): Promise<{ characters: Character[]; mob: Mob }>;
}
/** What a new gateway starts from. */
interface Origin {
  /** A sealed database, either the template or a checkpoint. */
  image: string;
  rollSecret: string;
  /** Throws once the world is no longer wanted. */
  alive(): void;
}
interface Tools {
  server: string;
  postgresBin: string;
  /** Paths, once built. */
  seeder: Promise<string>;
  gateway: Promise<string>;
  /** Aborted when the pool closes or fails to start. */
  signal: AbortSignal;
  geodata: Env;
  provision(ownerUrl: string, password: string): Promise<void>;
}

const secret = () => randomBytes(32).toString("hex");
// The seeder accepts only this generated shape.
const databaseName = () => `fractara_playtest_${randomBytes(8).toString("hex")}_browser_proof`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function localEnvironment(names = INHERITED): Env {
  const env: Env = {};
  for (const key of names) if (process.env[key]) env[key] = process.env[key]!;
  return env;
}

export function redact(text: string, secrets: string[]): string {
  return secrets.reduce((safe, value) => (value ? safe.replaceAll(value, "[redacted]") : safe), text);
}

/** Undo steps, newest first. Every step runs once, even if another one fails. */
export function cleanupStack() {
  const steps: (() => unknown)[] = [];
  let running: Promise<void> | undefined;
  const drain = async () => {
    const errors: unknown[] = [];
    while (steps.length) {
      try {
        await steps.pop()!();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, `Cleanup failed: ${errors.map(messageOf).join("; ")}`);
  };
  return {
    add: (step: () => unknown) => void steps.push(step),
    run: () => (running ??= drain()),
  };
}
type Cleanup = ReturnType<typeof cleanupStack>;

/** Runs `work`, undoing its partial effects if it throws. */
async function guarded<T>(work: (cleanup: Cleanup) => Promise<T>): Promise<T> {
  const cleanup = cleanupStack();
  try {
    return await work(cleanup);
  } catch (error) {
    try {
      await cleanup.run();
    } catch (failure) {
      throw new AggregateError([error, failure], `${messageOf(error)}. ${messageOf(failure)}`);
    }
    throw error;
  }
}

/** Waits for everything, then reports all failures together. */
export async function finishAll(work: Iterable<unknown>) {
  const results = await Promise.allSettled(work);
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, errors.map(messageOf).join("; "));
}

/** Asks a child to stop, then kills it after a grace period. */
async function terminate(child: Bun.Subprocess, signal: "SIGINT" | "SIGTERM") {
  child.kill(signal);
  const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
  await child.exited;
  clearTimeout(timer);
}

interface Execution {
  cwd?: string;
  env?: Env;
  input?: string;
  secrets?: string[];
  signal?: AbortSignal;
}

async function execute(
  command: string[],
  { cwd, env = {}, input, secrets = [], signal }: Execution = {},
): Promise<string> {
  signal?.throwIfAborted();
  const child = Bun.spawn(command, {
    cwd,
    env: { ...localEnvironment(), ...env },
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  // SIGINT lets Go remove its work directory.
  const interrupt = () => void terminate(child, "SIGINT");
  signal?.addEventListener("abort", interrupt);
  // The pipes also stay open until any compiler that Go started has finished.
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]).finally(() => signal?.removeEventListener("abort", interrupt));
  signal?.throwIfAborted();
  if (code !== 0) {
    throw Error(`${command[0].split("/").at(-1)} failed (${code}): ${redact(stderr, secrets).trim().slice(-OUTPUT_TAIL)}`);
  }
  return stdout.trim();
}

// A port is handed out once per process. Parallel worlds cannot collide, and a
// client of a closed world cannot reconnect to a later one.
const issuedPorts = new Set<number>();

async function freePort(): Promise<number> {
  for (;;) {
    const probe = createServer();
    const port = await new Promise<number>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(0, LOOPBACK, () => resolve((probe.address() as { port: number }).port));
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (issuedPorts.has(port)) continue;
    issuedPorts.add(port);
    return port;
  }
}

/** Another process can take a port before our child binds it. Only then, retry. */
export async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start(await freePort());
    } catch (error) {
      if (attempt === PORT_ATTEMPTS || !/address already in use/i.test(messageOf(error))) throw error;
    }
  }
}

/**
 * Starts a private password-protected PostgreSQL 16 cluster on loopback.
 * Cancelling takes effect between steps, so no server is left half started.
 */
async function startCluster(bin: string, password: string, cleanup: Cleanup, signal: AbortSignal): Promise<string> {
  const initdb = join(bin, "initdb");
  const control = join(bin, "pg_ctl");
  const env = { LC_ALL: "C" };
  if (!/PostgreSQL\) 16\./.test(await execute([initdb, "--version"], { env, signal }))) {
    throw Error("Fractara test worlds require PostgreSQL 16");
  }
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "rend-fractara-pg-"));
  const data = join(dir, "data");
  const log = join(dir, "server.log");
  const passwordFile = join(dir, "password");
  cleanup.add(async () => {
    const running = () => existsSync(join(data, "postmaster.pid"));
    // The original working directory can disappear with a temporary checkout.
    // Ctrl-C reaches our children too. pg_ctl can fail although the server stopped.
    const stop = (mode: string) =>
      execute([control, "-D", data, "-w", "-m", mode, "stop"], { env, cwd: dir }).catch((error) => {
        if (running()) throw error;
      });
    if (running()) await stop("fast").catch(() => stop("immediate"));
    // Kept if both stops fail, so an orphaned server can still be found.
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(passwordFile, password + "\n", { mode: 0o600 });
  await execute([initdb, "-D", data, "--no-sync", "--no-locale", "--encoding=UTF8", "--auth=scram-sha-256",
    "--pwfile", passwordFile, "-U", "postgres"], { env });
  rmSync(passwordFile);
  signal.throwIfAborted();
  return onFreePort(async (port) => {
    rmSync(log, { force: true });
    try {
      // -F skips fsync. This data never needs to survive a crash.
      await execute([control, "-D", data, "-l", log, "-w", "-o",
        `-h ${LOOPBACK} -k '' -p ${port} -F -c max_connections=${MAX_CONNECTIONS}`, "start"], { env });
    } catch (error) {
      const detail = existsSync(log) ? redact(readFileSync(log, "utf8"), [password]).slice(-OUTPUT_TAIL) : "";
      throw Error(`${messageOf(error)}\n${detail}`);
    }
    return `${LOOPBACK}:${port}`;
  });
}

export function readManifest(text: string, db: string): { character: Character; mob: Mob } {
  const { database, character, mob } = JSON.parse(text);
  const placed = (at?: Place) => Boolean(at?.id) && Number.isFinite(at!.lat) && Number.isFinite(at!.lng);
  if (database !== db || !placed(character) || !placed(mob) || mob.species !== "phase_skitterer") {
    throw Error("Unexpected Fractara fixture manifest");
  }
  return { character, mob };
}

const SOLO: Fixture = {
  players: 1,
  flags: ["--loot-bonus"],
  async read(manifest, db) {
    const { character, mob } = readManifest(manifest, db);
    return { characters: [character], mob };
  },
};

/** One connection, closed when `work` ends. */
async function withDatabase<T>(url: string, work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(url, { max: 1 });
  try {
    return await work(sql);
  } finally {
    await sql.close();
  }
}

/** PostgreSQL refuses to clone a database that is in use. Keeps everyone out. */
const seal = (admin: SQL, db: string) => admin.unsafe(`ALTER DATABASE ${db} WITH ALLOW_CONNECTIONS false`);

function prepareTemplate(tools: Tools, fixture: Fixture): Promise<Template> {
  return guarded(async (cleanup) => {
    const ownerPassword = secret();
    const runtimePassword = secret();
    const tokens = Array.from({ length: fixture.players }, () => randomBytes(32).toString("base64url"));
    const db = databaseName();
    const host = await startCluster(tools.postgresBin, ownerPassword, cleanup, tools.signal);
    // Only now, so a failed build never tears down a cluster that is mid-start.
    const seeder = await tools.seeder;
    const ownerUrl = (name: string) => `postgres://postgres:${ownerPassword}@${host}/${name}?sslmode=disable`;
    const runtimeUrl = (name: string) => `postgres://${GATEWAY_ROLE}:${runtimePassword}@${host}/${name}?sslmode=disable`;
    // One connection, so clones and drops run one at a time.
    const admin = new SQL(ownerUrl("postgres"), { max: 1 });
    cleanup.add(() => admin.close());
    await admin.unsafe(`CREATE DATABASE ${db}`);
    const freshUntil = Date.now() + TEMPLATE_MAX_AGE_MS;
    const manifest = await execute(
      [seeder, "--new-playtest", "--confirm-database", db, "--players", String(fixture.players), ...fixture.flags],
      {
        cwd: tools.server,
        env: { ...tools.geodata, FRACTARA_DATABASE_URL: ownerUrl(db), FRACTARA_DEV_FIXTURES: "browser_journey_v1" },
        input: tokens.join("\n"),
        secrets: [ownerPassword, ...tokens],
        signal: tools.signal,
      },
    );
    const { characters, mob } = await fixture.read(manifest, db, ownerUrl(db));
    const logins = characters.map((character, i) => ({ token: tokens[i], character }));
    await tools.provision(ownerUrl(db), runtimePassword);
    await seal(admin, db);
    return { freshUntil, admin, db, logins, mob, ownerUrl, runtimeUrl, close: cleanup.run };
  });
}

/** Clones a sealed database, including the grants and settings CREATE DATABASE omits. */
async function cloneDatabase(admin: SQL, template: string, db: string) {
  await admin.unsafe(`CREATE DATABASE ${db} TEMPLATE ${template}`);
  await admin.begin(async (tx) => {
    const grants = await tx`SELECT format('GRANT %s ON DATABASE %I TO %s%s', a.privilege_type, ${db}::text,
        CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
        CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) AS statement
      FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname = ${template}::text`;
    if (grants.length) await tx.unsafe(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
    for (const { statement } of grants) await tx.unsafe(statement);
    const settings = await tx`SELECT split_part(entry, '=', 1) AS key, substr(entry, strpos(entry, '=') + 1) AS value,
        format('%s SET %I FROM CURRENT', CASE WHEN s.setrole = 0 THEN format('ALTER DATABASE %I', ${db}::text)
          ELSE format('ALTER ROLE %I IN DATABASE %I', pg_get_userbyid(s.setrole), ${db}::text) END,
          split_part(entry, '=', 1)) AS statement
      FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase, unnest(s.setconfig) entry
      WHERE d.datname = ${template}::text`;
    for (const { key, value, statement } of settings) {
      await tx`SELECT set_config(${key}::text, ${value}::text, true)`;
      await tx.unsafe(statement);
    }
  });
}

/** Starts one gateway and returns once it is healthy. Stops it on any failure. */
async function startGateway(tools: Tools, databaseUrl: string, { rollSecret, alive }: Origin, port: number) {
  const url = `http://${LOOPBACK}:${port}`;
  const secrets = { FRACTARA_OPS_BEARER_TOKEN: secret(), FRACTARA_SECRET: secret(), FRACTARA_ROLL_SECRET: rollSecret };
  const child = Bun.spawn([await tools.gateway], {
    cwd: tools.server,
    env: {
      ...localEnvironment(),
      ...tools.geodata,
      ...secrets,
      FRACTARA_ADDR: `${LOOPBACK}:${port}`,
      FRACTARA_OPS_ADDR: `${LOOPBACK}:0`,
      FRACTARA_CORS_ORIGINS: url,
      FRACTARA_DATABASE_URL: databaseUrl,
      FRACTARA_LOG_LEVEL: "warn",
      // Match the settings of Fractara's own playtest worlds.
      FRACTARA_DEV_BETA_ECONOMY: "true",
      FRACTARA_MAGE_ENABLED: "true",
      FRACTARA_TAVERN_TABLE: "true",
      FRACTARA_CHRISTMAS_RAID_ENABLED: "false",
      FRACTARA_CLERK_ISSUER: "https://clerk.fractara.invalid",
      FRACTARA_CLERK_JWKS_URL: "https://clerk.fractara.invalid/.well-known/jwks.json",
      CLERK_AUTHORIZED_PARTIES: url,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const drain = async (pipe: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    // Keep more than is reported, so a secret cut in half here is never shown.
    for await (const bytes of pipe) output = (output + decoder.decode(bytes, { stream: true })).slice(-2 * OUTPUT_TAIL);
  };
  const drained = Promise.all([drain(child.stdout), drain(child.stderr)]);
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const stop = async () => {
    if (!exited()) await terminate(child, "SIGTERM");
  };
  const check = async () => {
    alive();
    if (!exited()) return;
    await drained;
    const safe = redact(output, [new URL(databaseUrl).password, ...Object.values(secrets)]);
    throw Error(`The gateway exited early: ${safe.slice(-OUTPUT_TAIL)}`);
  };
  try {
    const deadline = Date.now() + GATEWAY_START_MS;
    while (Date.now() < deadline) {
      await check();
      const healthy = await fetch(`${url}/healthz`, { redirect: "error", signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
        .then((response) => response.ok, () => false);
      if (healthy) {
        // An answer from someone else's process must not count as ours.
        await check();
        return { url, stop };
      }
      await Bun.sleep(HEALTH_POLL_MS);
    }
    throw Error("Timed out waiting for the gateway");
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Clones the sealed database `image` under a new name. `cleanup` drops the clone. */
async function cloneFresh({ admin }: Template, image: string, cleanup: Cleanup): Promise<string> {
  const db = databaseName();
  cleanup.add(() => admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`));
  await cloneDatabase(admin, image, db);
  return db;
}

/** Serves a clone of the origin from a new gateway. `cleanup` removes both. */
async function serve(tools: Tools, template: Template, origin: Origin, cleanup: Cleanup) {
  origin.alive();
  const db = await cloneFresh(template, origin.image, cleanup);
  const database = new SQL(template.ownerUrl(db), { max: 1 });
  cleanup.add(() => database.close());
  const gateway = await onFreePort((port) => startGateway(tools, template.runtimeUrl(db), origin, port));
  cleanup.add(gateway.stop);
  return { url: gateway.url, database };
}

/** An unplayed world, whose rolls are its own. */
const freshOrigin = (template: Template, alive: () => void): Origin =>
  ({ image: template.db, rollSecret: secret(), alive });

// Polling a player only needs these three totals. Ledger verification runs
// at a cut, after the server has finished processing both players' requests.
async function lootState(sql: SQL, player: string): Promise<LootState> {
  const [row] = await sql`SELECT
    (SELECT coalesce(sum(quantity),0)::int FROM character_inventory_items
      WHERE character_id=${player} AND base_item_id='rift_mote') AS bag,
    (SELECT coalesce(sum(quantity),0)::int FROM world_items
      WHERE dropped_by_character_id=${player} AND base_item_id='rift_mote') AS ground,
    (SELECT count(*)::int FROM combat_kill_events) AS kills`;
  return { kills: Number(row.kills), ground: Number(row.ground), bag: Number(row.bag) };
}

function openWorld(tools: Tools, template: Template, alive: () => void): Promise<World> {
  return guarded(async (cleanup) => {
    const [{ token, character }] = structuredClone(template.logins);
    const { url, database } = await serve(tools, template, freshOrigin(template, alive), cleanup);
    return {
      url,
      origin: url,
      token,
      character,
      mob: structuredClone(template.mob),
      lootState: () => lootState(database, character.id),
      close: cleanup.run,
    };
  });
}

/** What a duo pool takes from modules that import this one. */
interface DuoParts {
  readProof(sql: SQL, characters: [Character, Character], mob: Mob): Promise<Proof>;
  sameProgress(a: Proof, b: Proof): boolean;
  settledCopy: typeof import("./shared").settledCopy;
}

/** Starts a gateway for two players. */
function openHost(tools: Tools, template: Template, parts: DuoParts, origin: Origin): Promise<Host> {
  return guarded(async (cleanup) => {
    const { url, database } = await serve(tools, template, origin, cleanup);
    const { mob } = template;
    const logins = template.logins as Host["logins"];
    const readProof = (sql: SQL) => parts.readProof(sql, [logins[0].character, logins[1].character], mob);
    const proof = () => readProof(database);
    const copyTo = async (copy: SQL) => {
      const counts = await copySnapshot(database, copy);
      const stored = await readProof(copy);
      await releaseCopiedLease(copy);
      return { ...counts, proof: stored };
    };
    const capture = (alive: () => void) => guarded<Image>(async (undo) => {
      alive();
      const image = await cloneFresh(template, template.db, undo);
      alive();
      const copied = await parts.settledCopy(
        proof, () => withDatabase(template.ownerUrl(image), copyTo), parts.sameProgress);
      await seal(template.admin, image);
      return {
        ...copied,
        // Keep the same roll secret. A new action can still receive a new id.
        start: (alive) => openHost(tools, template, parts, { image, rollSecret: origin.rollSecret, alive }),
        close: undo.run,
      };
    });
    return { url, logins, mob, proof, capture, loot: id => lootState(database, id), close: cleanup.run };
  });
}

/**
 * A copy still names the source's gateway as its owner, which would lock out
 * a branch's gateway. This is what that gateway writes when it stops cleanly.
 */
async function releaseCopiedLease(copy: SQL) {
  const released = await copy`UPDATE gateway_authority
    SET owner_id=NULL, owner_host=NULL, owner_revision=NULL, lease_until=NULL,
      handover_requested_by=NULL, handover_requested_at=NULL, released_by=owner_id, released_at=clock_timestamp()
    WHERE id=1 RETURNING id`;
  if (released.length !== 1) throw Error("The copied world has no gateway authority row");
}

/**
 * Replaces stale templates and closes everything opened, including late opens.
 * Worlds pin their template from before they start until they have closed. A
 * replaced template closes once nothing pins it.
 */
export function managePool<T extends Closable & { freshUntil: number }, W extends Closable>(
  first: T,
  prepare: () => Promise<T>,
  start: (template: T, alive: () => void) => Promise<W>,
  release: () => Promise<void>,
) {
  type Lease = { template: T; pins: number };
  let current: Lease = { template: first, pins: 0 };
  // Opening, open and closing worlds.
  const worlds = new Set<Promise<W>>();
  // Replaced templates that are closing or failed to. close() reports failures.
  const retired = new Set<Promise<void>>();
  let refresh: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  const alive = () => {
    if (closing) throw Error("The world pool is closed");
  };
  const retireIfUnused = (lease: Lease) => {
    if (lease === current || lease.pins) return;
    const closed = lease.template.close();
    retired.add(closed);
    closed.then(() => retired.delete(closed), () => {});
  };
  const replace = async () => {
    const template = await prepare();
    const previous = current;
    current = { template, pins: 0 };
    retireIfUnused(previous);
  };
  const pin = async () => {
    if (Date.now() >= current.template.freshUntil) await (refresh ??= replace().finally(() => (refresh = undefined)));
    // Read and pinned in one step, so it cannot be retired in between.
    const lease = current;
    lease.pins++;
    return lease;
  };
  const shutDown = () => {
    const cleanup = cleanupStack();
    cleanup.add(release);
    cleanup.add(() => finishAll(retired));
    cleanup.add(() => current.template.close());
    cleanup.add(async () => {
      const opened = await Promise.allSettled(worlds);
      await finishAll(opened.map((world) => (world.status === "fulfilled" ? world.value.close() : undefined)));
    });
    return cleanup.run();
  };
  return {
    async open(): Promise<W> {
      alive();
      // A failed open and an explicit close undo the same steps.
      const opening: Promise<W> = guarded(async (cleanup) => {
        cleanup.add(() => worlds.delete(opening));
        const lease = await pin();
        cleanup.add(() => {
          lease.pins--;
          retireIfUnused(lease);
        });
        const world = await start(lease.template, alive);
        cleanup.add(() => world.close());
        return { ...world, close: cleanup.run };
      });
      worlds.add(opening);
      return opening;
    },
    close(): Promise<void> {
      if (!closing) {
        const { promise, resolve } = Promise.withResolvers<void>();
        closing = promise;
        resolve(shutDown());
      }
      return closing;
    },
  };
}

/**
 * Builds a private copy of one command. It starts from the last binary built for
 * this checkout, which Go keeps if it is current and relinks if not. Pools never
 * share a file being written, so they can start together without a lock.
 */
async function build(command: string[], output: string, saved: string, options: Execution): Promise<string> {
  // A copy, never a hard link. Go may rewrite its output in place.
  if (existsSync(saved)) await copyFile(saved, output, constants.COPYFILE_FICLONE);
  await execute(["go", "build", "-o", output, ...command], { ...options, env: localEnvironment(GO_PATHS) });
  const next = `${output}.next`;
  await copyFile(output, next, constants.COPYFILE_FICLONE);
  await rename(next, saved);
  return output;
}

interface PoolOptions {
  root: string;
  postgresBin: string;
  cache: string;
  /** Aborting it cancels the start, which rejects once everything is removed. */
  signal?: AbortSignal;
}

async function launch<W extends Closable>(
  options: PoolOptions,
  fixture: Fixture,
  start: (tools: Tools, template: Template, alive: () => void) => Promise<W>,
): Promise<{ open(): Promise<W>; close(): Promise<void> }> {
  const root = resolve(options.root);
  const cache = resolve(options.cache);
  const postgresBin = resolve(options.postgresBin);
  const load = (path: string) => import(pathToFileURL(join(root, path)).href);
  const [{ geodataCache }, { provisionLocalRuntimeLogin }] = await Promise.all([
    load("packages/client/tests/playtest/geodata.ts"),
    load("scripts/frac-dev.ts"),
  ]);
  options.signal?.throwIfAborted();
  return guarded(async (cleanup) => {
    // Saved binaries are kept per checkout, and on the same filesystem as `bin`
    // so that a rename can publish them.
    const saved = join(cache, "fractara-builds", createHash("sha256").update(root).digest("hex"));
    mkdirSync(saved, { recursive: true });
    const bin = mkdtempSync(join(cache, "fractara-bin-"));
    cleanup.add(() => rmSync(bin, { recursive: true, force: true }));
    const publications = geodataCache(join(root, ".cache/playtest/geodata"));
    cleanup.add(() => publications.stop());
    const server = join(root, "server");
    const work = new AbortController();
    const stopWork = () => work.abort(Error("The world pool is closed"));
    options.signal?.addEventListener("abort", stopWork, { once: true });
    const command = (name: string, args: string[]) =>
      build(args, join(bin, name), join(saved, name), { cwd: server, signal: work.signal });
    const tools: Tools = {
      server,
      postgresBin,
      seeder: command("browserjourneyseed", ["-tags=devfixture", "./tools/cmd/browserjourneyseed"]),
      gateway: command("gateway", ["./cmd/server"]),
      signal: work.signal,
      geodata: publications.env,
      provision: provisionLocalRuntimeLogin,
    };
    const prepare = () => prepareTemplate(tools, fixture);
    // The cluster starts during the builds, and seeding waits only for the seeder.
    const first = await guarded(async (startup) => {
      const starting = [prepare(), tools.seeder, tools.gateway] as const;
      startup.add(async () => {
        stopWork();
        const [template] = await Promise.allSettled(starting);
        if (template.status === "fulfilled") await template.value.close();
      });
      const [template] = await Promise.all(starting);
      work.signal.throwIfAborted();
      return template;
    });
    const pool = managePool(first, prepare, (template, alive) => start(tools, template, alive), cleanup.run);
    return {
      open: pool.open,
      close() {
        // Interrupts a refresh that is seeding. Its cluster is still removed.
        stopWork();
        return pool.close();
      },
    };
  });
}

/** One player per world. */
export const startPool = (options: PoolOptions): Promise<Pool> => launch(options, SOLO, openWorld);

/** Two players per world, with checkpoints and branches. */
export async function startDuoPool(options: PoolOptions): Promise<SharedPool> {
  // Loaded here because these modules import this one.
  const [{ prepareDuo }, { readProof, sameProgress }, { settledCopy, shareWorld }] = await Promise.all([
    import("./duo-fixture"), import("./proof"), import("./shared"),
  ]);
  const parts: DuoParts = { readProof, sameProgress, settledCopy };
  const duo: Fixture = {
    players: 2,
    flags: [],
    read: (manifest, db, ownerUrl) => withDatabase(ownerUrl, (sql) => prepareDuo(sql, manifest, db)),
  };
  return launch(options, duo, async (tools, template, alive) =>
    shareWorld(await openHost(tools, template, parts, freshOrigin(template, alive)), alive));
}
