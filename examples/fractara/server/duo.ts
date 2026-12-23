// One real world, one reusable server image, at most one alternate timeline.
// The preview holds both clients during a switch. Never activate the new
// sockets until both hosts have independently restored the saved Blood frame.
import { isDeepStrictEqual } from "node:util";
import type { EncounterCheckpoint, Notice } from "./encounter";
import { Pair, type PairPrefix } from "./pair";
import { sameProgress } from "./proof";
import type { FractaraCatalog } from "./projection";
import type { Checkpoint, Player, Proof, SharedPool, SharedWorld } from "./shared";
import { standby } from "./standby";
import { finishAll } from "./world";

export const PLAYERS = ["native", "web"] as const;
const PHASE = { ready: 0, stunned: 1, dropped: 2, collected: 3 };
const HERO = { native: 4, web: 5 };

export type Views = Record<Player, {
  world: string;
  serial: number;
  hero: number;
  phase: number;
  bag: number;
  ground: number;
  bolas: number;
}>;

export type Control = "worlds" | "checkpoint" | "branch" | "return" | "commit" | "abort";
type Seen = ReturnType<Pair["observations"]>;
type Moment = { prefix: PairPrefix; seen: Seen };
type Saved = Moment & { image: Checkpoint };
type Alternate = { pair: Pair; parked: Proof; prefixMatched: boolean };
type Switch = { action: "branch" | "return"; alternate: Alternate };
type Emit = (player: Player, world: string, notice: Notice) => void;

// Proofs come from PostgreSQL. Views come from the two held clients. The
// request histories come from the gateways. None substitutes for another.
function checkViews(pair: Pair, views: Views, proof: Proof): PairPrefix {
  const prefix = pair.checkpoint();
  for (const p of PLAYERS) {
    const v = views?.[p], stored = proof.seats[p];
    if (!v || v.world !== pair.world.id || v.hero !== HERO[p] ||
        v.serial !== prefix.seats[p].lastSerial || v.phase !== PHASE[proof.phase] ||
        v.bag !== stored.bag || v.ground !== stored.ground || v.bolas !== stored.bolas) {
      throw Error(`The ${p} view and the server are out of step. Let both players settle, then retry.`);
    }
  }
  if (proof.owner !== prefix.winner || prefix.collected !== (proof.phase === "collected")) {
    throw Error("The server and the players disagree about the reward.");
  }
  return prefix;
}

/** What a refused save calls each observed field. A new field must be named here. */
const KINDS = {
  player: "character", level: "level", health: "health", maxHealth: "health", gold: "gold",
  bolas: "items", bag: "items", ground: "drop", foe: "foe",
} satisfies Record<keyof Seen[Player], string>;
const FIELDS = Object.keys(KINDS) as (keyof typeof KINDS)[];

/** Names the seats and kinds that differ, never an id or a value. */
function describeChanges(before: Moment, after: Moment): string {
  const seats = PLAYERS.flatMap((p) => {
    const changed = FIELDS.filter((field) => !isDeepStrictEqual(before.seen[p][field], after.seen[p][field]));
    const kinds = new Set<string>(changed.map((field) => KINDS[field]));
    if (!isDeepStrictEqual(before.prefix.seats[p], after.prefix.seats[p])) kinds.add("request history");
    return kinds.size ? [`${p} ${[...kinds].join(" and ")}`] : [];
  });
  // Outside the seats, a prefix holds only who won and whether it was collected.
  return seats.join(", ") || "shared reward";
}

function checkRestore(saved: Saved, pair: Pair, proof: Proof) {
  const before = saved.image.proof;
  if (before.stunUntil > 0 && before.phase === "stunned" && before.stunUntil <= Date.now()) {
    throw Error("The server stun expired. Save another checkpoint or replay the client recording offline.");
  }
  if (!sameProgress(before, proof) || before.phase !== proof.phase ||
      before.hp !== proof.hp || before.stunUntil !== proof.stunUntil ||
      !isDeepStrictEqual(pair.checkpoint(), saved.prefix)) {
    throw Error("The new server did not restore the checkpoint. The original is still live.");
  }
}

function resetPrefix(serial: number, requested: boolean): EncounterCheckpoint {
  return { connections: 1, lastSerial: serial, requests: requested ? [{
    serial, command: "reset", selectedId: null, sentId: null, serverId: null, status: "accepted",
  }] : [] };
}

const dispose = (pair: Pair) => pair.close().finally(() => pair.world.close());

export class Duo {
  private original: Pair;
  private alternate?: Alternate;
  private staged?: Switch;
  private saved?: Saved;
  // The stored original can still receive a timer expiry. Deliver it only
  // after the original clients are back. The fact values are absolute.
  private deferred = new WeakMap<Pair, Map<string, [Player, Notice]>>();
  private attached = new Map<Player, number>();
  private retiring = new Set<Promise<void>>();
  private cleanupError?: Error;
  private closed = false;
  /** The next hunt, prepared where neither player can see it. */
  private readonly spare = standby<Pair>({
    open: () => this.warm(),
    // A session joined for a player who has since left would look like a teammate.
    usable: (pair) => PLAYERS.every((p) => !pair.isAttached(p) || (this.attached.has(p) && pair.isOnline(p))),
    close: dispose,
  });

  constructor(
    private pool: SharedPool, first: SharedWorld, private catalog: FractaraCatalog, private emit: Emit,
    private parts?: ConstructorParameters<typeof Pair>[3],
  ) {
    this.original = this.make(first);
  }

  private get active() { return this.alternate?.pair ?? this.original; }

  private make(world: SharedWorld) {
    const pair: Pair = new Pair(world, this.catalog, (player, notice) => {
      const key = `${player}-${notice.tag}`;
      if (pair === this.active && !this.staged) {
        // A newer value can arrive before resume's next turn.
        this.deferred.get(pair)?.delete(key);
        return this.emit(player, world.id, notice);
      }
      // Ignore a new pair's initial join. Its two clients restore their own
      // saved frames. Keep real updates received while a switch is in flight.
      if (pair !== this.original && pair !== this.staged?.alternate.pair) return;
      const updates = this.deferred.get(pair) ?? new Map<string, [Player, Notice]>();
      updates.set(key, [player, notice]);
      this.deferred.set(pair, updates);
    }, this.parts);
    return pair;
  }

  private resume(pair: Pair) {
    // Let the client controller acknowledge the switch first.
    setImmediate(() => {
      if (pair !== this.active || this.staged) return;
      for (const [player, notice] of this.deferred.get(pair)?.values() ?? []) {
        this.emit(player, pair.world.id, notice);
      }
      this.deferred.delete(pair);
    });
  }

  async join(player: Player, serial: number) {
    await this.active.join(player, serial ? resetPrefix(serial, false) : undefined);
    this.attached.set(player, serial);
  }

  async leave(player: Player) {
    // A replacement browser must never inherit the old browser's vote to switch.
    if (this.staged) this.abort();
    this.attached.delete(player);
    const updates = this.deferred.get(this.active);
    if (updates) for (const [key, [owner]] of updates) if (owner === player) updates.delete(key);
    await this.active.leave(player);
  }

  /** Prepares the next reset ahead of time, unless that is done or under way. */
  prime() { this.spare.prime(); }

  standby() { return this.spare.status(); }

  /** Opens a world and, if both players are here, joins its two real sessions. */
  private async warm() {
    const pair = this.make(await this.pool.open());
    if (this.attached.size < PLAYERS.length) return pair;
    try {
      await pair.joinBoth();
      return pair;
    } catch (error) {
      await finishAll([dispose(pair)]);
      throw error;
    }
  }

  private async openNext() {
    const pair = (await this.spare.take()) ?? this.make(await this.pool.open());
    if (!this.closed) return pair;
    await dispose(pair);
    throw Error("The hunt is closed.");
  }

  inspect(player: Player) { return this.active.inspect(player); }

  async act(player: Player, world: string, pending: number, target: number, serial: number) {
    if (world && world !== this.active.world.id) return;
    if (this.staged) throw Error("A world switch is already in progress.");
    if (!Number.isSafeInteger(serial) || serial <= (this.attached.get(player) ?? 0)) return;
    await this.active.act(player, pending, target, serial);
    this.attached.set(player, serial);
  }

  // A reset from either player's window starts both over. If both clients
  // requested it in the same turn, keep both serials on that single new hunt.
  async reset(world: string, requested: Map<Player, number>) {
    if (world && world !== this.active.world.id) return;
    if (this.staged) throw Error("A world switch is already in progress.");
    for (const [player, serial] of requested) {
      if (!Number.isSafeInteger(serial) || serial <= (this.attached.get(player) ?? 0)) requested.delete(player);
    }
    if (!requested.size) return;
    if (this.alternate) {
      for (const [player, serial] of requested) {
        await this.active.refuseReset(player, serial, "Use ./rend live return before resetting the hunt.");
        this.attached.set(player, serial);
      }
      return;
    }
    const previous = this.original;
    const next = await this.openNext();
    this.original = next;
    this.saved = undefined;
    this.retire(previous);
    const joins = Array.from(this.attached, ([player, serial]) => {
      const start = requested.get(player) ?? serial;
      const prefix = resetPrefix(start, requested.has(player));
      this.attached.set(player, start);
      return next.isAttached(player) ? next.adopt(player, prefix) : next.join(player, prefix);
    });
    await Promise.all(joins);
  }

  private retire(pair: Pair) {
    const close = dispose(pair)
      .catch(error => { this.cleanupError ??= error; })
      .finally(() => this.retiring.delete(close));
    this.retiring.add(close);
  }

  private async describe(alternate = this.alternate) {
    const [original, branch] = await Promise.all([this.original.world.proof(), alternate?.pair.world.proof()]);
    const image = this.saved?.image;
    const baseline = alternate?.parked;
    return {
      active: alternate ? "branch" : "original",
      original: { id: this.original.world.id, ...original },
      checkpoint: image ? { id: image.id, tables: image.tables, rows: image.rows, atMs: image.atMs, ...image.proof } : null,
      branch: alternate && branch ? { id: alternate.pair.world.id, ...branch } : null,
      ...(alternate && image && branch && {
        matched: sameProgress(image.proof, branch),
        prefixMatched: alternate.prefixMatched,
      }),
      ...(baseline && { originalUnchanged: sameProgress(original, baseline) }),
    };
  }

  private async capture(views: Views) {
    if (this.alternate) throw Error("Return to the original world before saving another checkpoint.");
    const pair = this.original;
    const prefix = checkViews(pair, views, await pair.world.proof());
    const before: Moment = { prefix, seen: pair.observations() };
    const image = await pair.world.checkpoint();
    try {
      const after: Moment = { prefix: checkViews(pair, views, image.proof), seen: pair.observations() };
      if (!isDeepStrictEqual(before, after)) {
        throw Error(`The hunt changed while saving (${describeChanges(before, after)}). Let both players settle, then retry.`);
      }
    } catch (error) {
      await image.close();
      throw error;
    }
    const old = this.saved;
    this.saved = { image, ...before };
    await old?.image.close();
    return this.describe();
  }

  private async branch(views: Views) {
    if (this.alternate) throw Error("Return to the original before starting another branch.");
    const saved = this.saved;
    if (!saved) throw Error("Save a checkpoint in this hunt first.");
    const parked = await this.original.world.proof();
    checkViews(this.original, views, parked);
    if (saved.image.proof.phase === "stunned" && saved.image.proof.stunUntil <= Date.now()) {
      throw Error("The server stun expired. Save another checkpoint or replay the client recording offline.");
    }
    const pair = this.make(await saved.image.fork());
    try {
      await pair.restore(saved.prefix, saved.image.proof.phase === "stunned" ? saved.image.proof.stunUntil : 0);
      // Record the match at rejoin, before a later event or player action
      // legitimately changes this world. Check the database separately.
      const prefixMatched = isDeepStrictEqual(saved.seen, pair.observations())
        && isDeepStrictEqual(saved.prefix, pair.checkpoint());
      const alternate = { pair, parked, prefixMatched };
      const report = await this.describe(alternate);
      if (!report.originalUnchanged || !report.branch) throw Error("The original changed while branching.");
      checkRestore(saved, pair, report.branch);
      if (!prefixMatched) throw Error("The new gateway views did not match the checkpoint. The original is still live.");
      this.staged = { action: "branch", alternate };
      return report;
    } catch (error) {
      this.retire(pair);
      throw error;
    }
  }

  private async back(views: Views) {
    const alternate = this.alternate;
    if (!alternate) throw Error("The original world is already live.");
    checkViews(alternate.pair, views, await alternate.pair.world.proof());
    this.original.checkpoint();
    const original = await this.original.world.proof();
    if (!sameProgress(original, alternate.parked)) throw Error("The original world's records changed while parked.");
    this.staged = { action: "return", alternate };
    const report = await this.describe();
    return { ...report, active: "original", branch: null, matched: undefined };
  }

  private async commit() {
    const staged = this.staged;
    if (!staged) throw Error("There is no prepared world switch.");
    const { action, alternate } = staged;
    const report = await this.describe(alternate);
    if (!report.originalUnchanged || !report.branch) throw Error("The original world changed before activation.");
    const prefix = (action === "branch" ? alternate.pair : this.original).checkpoint();
    if (action === "branch") {
      checkRestore(this.saved!, alternate.pair, report.branch);
      this.alternate = alternate;
    } else {
      this.alternate = undefined;
      this.retire(alternate.pair);
    }
    this.staged = undefined;
    for (const p of PLAYERS) this.attached.set(p, prefix.seats[p].lastSerial);
    this.resume(this.active);
    if (action === "branch") return report;
    return { ...report, active: "original", branch: null, matched: undefined };
  }

  private abort() {
    if (this.staged?.action === "branch") this.retire(this.staged.alternate.pair);
    this.staged = undefined;
    this.resume(this.active);
  }

  async control(action: Control, views?: Views) {
    if (action === "worlds") return this.describe();
    if (action === "abort") {
      this.abort();
      return this.describe();
    }
    if (action === "commit") return this.commit();
    if (this.staged) throw Error("A world switch is already in progress.");
    if (!views) throw Error("Missing client views.");
    if (action === "checkpoint") return this.capture(views);
    if (action === "branch") return this.branch(views);
    if (action === "return") return this.back(views);
    throw Error("Unknown world command.");
  }

  /** Close the pool first, which interrupts a spare that is still starting. */
  async close() {
    this.closed = true;
    const pairs = new Set([this.original, this.alternate?.pair, this.staged?.alternate.pair]);
    await finishAll([this.spare.close(), ...[...pairs].map(pair => pair?.close())]);
    await Promise.all(this.retiring);
    if (this.cleanupError) throw this.cleanupError;
  }
}
