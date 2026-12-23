// One player's session with a disposable world. Requests from the game go to the
// real gateway, and what the gateway then shows comes back as absolute facts.
import { connect, type Gateway, type WireEvent } from "./gateway";
import { command, Projection, type FractaraCatalog, type Geo, type Snapshot } from "./projection";
import { redact, type Pool, type World } from "./world";

/** One external fact for the game. The caller adds the receipt serial. */
export interface Notice {
  tag: number;
  value: number;
  aux: number;
  /**
   * Only on an active STUNNED: the server's absolute deadline, whose remaining
   * ticks were `aux` when sent. For the host's delivery, never a checkpoint.
   */
  expiresAtMs?: number;
}

export const Tag = {
  FRESH: 1, HERO: 2, LIFE: 3, INVENTORY: 4, MOB: 5, HEALTH: 6, READY: 7,
  STUNNED: 8, DROP: 9, BAG: 10, OFFLINE: 11, REJECT: 12, CONNECTING: 13,
  PARTNER_WIN: 14,
} as const;

/** The game never sees server ids, only these handles. Zero means absent. */
export const Handle = { HERO: 1, MOB: 2, LOOT: 3 } as const;

/** What a shared hunt adds to one player's view. The worker keeps it current for both seats. */
export interface DuoView {
  /** Replaces `Handle.HERO`. It says which player this is and whether the teammate is present. */
  hero(): number;
  /** 1 once the teammate's kill left a drop, 2 once they picked it up. Never how much. */
  partnerWin(): 0 | 1 | 2;
}

/** OFFLINE codes mean the view cannot be trusted until a reconnect. REJECT codes leave it valid. */
export const Code = {
  WORLD: 1, CONNECTION: 2, UNCONFIRMED: 3, MISMATCH: 4,
  INVALID: 5, TARGET: 6, REFUSED: 7, RESISTED: 8, SURVIVED: 9,
} as const;

const Pending = { THROW: 1, ATTACK: 2, PICKUP: 3, RECONNECT: 4, RESET: 5 } as const;
const COMMAND_NAMES = ["none", "throw", "attack", "pickup", "reconnect", "reset"];
const ACTIONS = {
  [Pending.THROW]: { name: "bolas", handle: Handle.MOB, idField: "mob_id", result: "combat.bolas.thrown" },
  [Pending.ATTACK]: { name: "attack", handle: Handle.MOB, idField: "mob_id", result: "combat.mob.attacked" },
  [Pending.PICKUP]: {
    name: "pickup", handle: Handle.LOOT, idField: "world_item_id", result: "inventory.world_item.picked_up",
  },
} as const;
const RIFT_MOTE = "rift_mote";

const TICKS_PER_SECOND = 60;
const SETTLE_TIMEOUT_MS = 6_000;
/** Timers can stall while the computer sleeps, so a long stun rereads the clock this often. */
const STUN_CHECK_MS = 1_000;
const METERS_PER_DEGREE = 111_000;
const ERROR_LENGTH = 240;
const REQUEST_HISTORY = 32;
/** The only server text a request record keeps as is. */
const ID = /^[\w.:|-]{1,200}$/;
/** Facts that may change between joins. The others are sent only when joining. */
const LIVE_TAGS: ReadonlySet<number> = new Set([
  Tag.LIFE, Tag.INVENTORY, Tag.HEALTH, Tag.STUNNED, Tag.DROP, Tag.BAG, Tag.PARTNER_WIN,
]);
/** In a shared hunt the hero's handle also carries the teammate's presence. */
const DUO_LIVE_TAGS: ReadonlySet<number> = new Set([...LIVE_TAGS, Tag.HERO]);

export interface RequestRecord {
  serial: number;
  command: string;
  /** What the game's handle meant, what was sent, and what the server says it acted on. */
  selectedId: string | null;
  sentId: string | null;
  serverId: string | null;
  status: "pending" | "accepted" | "rejected" | "failed";
  stunMs?: number;
  killed?: boolean;
  quantity?: number;
  error?: string;
}

/** What a branch needs to continue a session's request history in another world. */
export interface EncounterCheckpoint {
  requests: RequestRecord[];
  connections: number;
  lastSerial: number;
}

export interface Inspection {
  /** Read from the database for verification only. Null before the first join. */
  stored: { bag: number; ground: number; kills: number } | null;
  ids: { hero: string; mob: string; loot: string | null };
  /** The latest requests, oldest first. */
  requests: RequestRecord[];
  /** Sessions joined so far, across every world. */
  connections: number;
  online: boolean;
  error: string | null;
}

class Problem extends Error {
  constructor(readonly tag: number, readonly code: number, message: string) {
    super(message);
  }
}
const offline = (code: number, message: string) => new Problem(Tag.OFFLINE, code, message);
const reject = (code: number, message: string) => new Problem(Tag.REJECT, code, message);

const idOf = (value: unknown) => (typeof value === "string" && ID.test(value) ? value : null);
/** Rounds up, so a mob with a sliver of health is never shown as dead. */
const whole = (value: number | null | undefined) => Math.max(0, Math.ceil(value ?? 0));

export function remainingTicks(expiresAtMs: number, nowMs: number): number {
  return whole(((expiresAtMs - nowMs) * TICKS_PER_SECOND) / 1_000);
}

/** Removes addresses, tokens and generated names, then shortens. */
export function sanitize(error: unknown, token = ""): string {
  return redact(error instanceof Error ? error.message : String(error), [token])
    .replace(/\b\w+:\/\/\S+|\b(?:127\.0\.0\.1|localhost)(?::\d+)?/g, "[address]")
    .replace(/[\w-]{32,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ERROR_LENGTH);
}

function metersBetween(a: Geo | null | undefined, b: Geo | null | undefined): number {
  if (!a || !b) return 0;
  const turn = ((a.lng - b.lng + 540) % 360) - 180;
  const east = turn * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.round(Math.hypot(a.lat - b.lat, east) * METERS_PER_DEGREE);
}

/** The motes this character's kill left on the ground. */
const dropOf = (view: Snapshot) =>
  view.riftMotes.find((mote) => mote.droppedByCharacterId === view.character.characterId && whole(mote.quantity) > 0);

const hasReward = (view: Snapshot) => dropOf(view) !== undefined || whole(view.inventory.riftMotes) > 0;

/** The mob can respawn, so evidence of the kill, by either player, outranks its row. */
const isDefeated = (view: Snapshot, duo?: DuoView) =>
  view.kill !== null || hasReward(view) || (duo?.partnerWin() ?? 0) > 0;

/** True once a new session shows the player, the bag and some stage of the encounter. */
function isSettled(view: Snapshot, duo?: DuoView): boolean {
  const { character, inventory, mob } = view;
  const known = [character.level, character.gold, character.health, character.maxHealth, inventory.bolas, inventory.riftMotes];
  const mobShown = Boolean(mob?.inView) && mob!.health !== null && mob!.maxHealth !== null;
  return view.view.synced && view.view.catalogMatched && inventory.synced && !known.includes(null) &&
    (mobShown || isDefeated(view, duo));
}

function resolveHandle(handle: number, view: Snapshot, duo?: DuoView): string | null {
  if (handle === (duo?.hero() ?? Handle.HERO)) return view.character.characterId;
  if (handle === Handle.LOOT) return dropOf(view)?.worldItemId ?? null;
  const alive = handle === Handle.MOB && view.mob?.inView && whole(view.mob.health) > 0 && !isDefeated(view, duo);
  return alive ? view.mob!.mobId : null;
}

/**
 * Everything the game may know, in tag order. A stun's `aux` is its deadline in
 * ms, or 0 once it has ended or run out. The gateway shares this machine's clock.
 * A teammate's reward appears only as a stage, never as a quantity or an id.
 */
export function factsOf(view: Snapshot, nowMs = Date.now(), duo?: DuoView): Notice[] {
  const { character, inventory, mob } = view;
  const drop = dropOf(view);
  const defeated = isDefeated(view, duo);
  const partnerWin = hasReward(view) ? 0 : (duo?.partnerWin() ?? 0);
  // After the teammate's win, a mob in view is a respawn outside this hunt.
  const foe = partnerWin === 0 && mob?.inView ? mob : null;
  const goal = partnerWin > 0 ? null : defeated && drop ? drop.position : mob?.position;
  const facts: Notice[] = [
    { tag: Tag.HERO, value: duo?.hero() ?? Handle.HERO, aux: whole(character.level) },
    { tag: Tag.LIFE, value: whole(character.health), aux: whole(character.maxHealth) },
  ];
  if (inventory.synced) facts.push({ tag: Tag.INVENTORY, value: whole(inventory.bolas), aux: whole(character.gold) });
  facts.push(
    foe ? { tag: Tag.MOB, value: Handle.MOB, aux: whole(foe.level) } : { tag: Tag.MOB, value: 0, aux: 0 },
    { tag: Tag.HEALTH, value: defeated ? 0 : whole(mob?.health), aux: whole(mob?.maxHealth) },
    { tag: Tag.READY, value: metersBetween(character.position, goal), aux: 0 },
  );
  if (!defeated) {
    const deadline = view.stun?.expiresAtMs ?? 0;
    facts.push({ tag: Tag.STUNNED, value: Handle.MOB, aux: deadline > nowMs ? deadline : 0 });
  }
  if (whole(inventory.riftMotes) > 0) {
    if (inventory.synced) facts.push({ tag: Tag.BAG, value: whole(inventory.riftMotes), aux: 0 });
  } else if (drop) facts.push({ tag: Tag.DROP, value: Handle.LOOT, aux: whole(drop.quantity) });
  // The server removes expired loot. Its row, not our clock, says it is gone.
  else if (view.view.synced) facts.push({ tag: Tag.DROP, value: 0, aux: 0 });
  if (partnerWin > 0) facts.push({ tag: Tag.PARTNER_WIN, value: partnerWin, aux: 0 });
  return facts;
}

const factKey = ({ value, aux }: Notice) => `${value}:${aux}`;
/** What a fresh game already assumes, so it is told only when it learned otherwise. */
const ABSENT = new Map<number, string>([[Tag.STUNNED, `${Handle.MOB}:0`], [Tag.DROP, "0:0"]]);
const isAbsent = (fact: Notice) => ABSENT.get(fact.tag) === factKey(fact);
const stunIn = (facts: Notice[]) => facts.find(({ tag }) => tag === Tag.STUNNED);

/** Replaced only by tests. */
const LIVE = {
  connect,
  project: (world: World, catalog: FractaraCatalog): Pick<Projection, "receive" | "snapshot"> =>
    new Projection(world.character.id, world.mob.id, catalog),
};

/**
 * The caller runs start, act and close one at a time. Failures reach the game
 * as notices and inspect as text, so only close, and misuse of start, throw.
 */
export class Encounter {
  private world: World | null = null;
  private gateway: Gateway | null = null;
  private projection: ReturnType<typeof LIVE.project> | null = null;
  /** Facts flow only while joined and while no request is being judged. */
  private live = false;
  /** Why this session can no longer be trusted. */
  private lost: Problem | null = null;
  private wake: () => void = () => {};
  /** What the game was last told, by tag. */
  private shown = new Map(ABSENT);
  /** Runs only while the game shows an active stun from this session. */
  private stunTimer?: ReturnType<typeof setTimeout>;
  private readonly requests: RequestRecord[] = [];
  private lastSerial = 0;
  private connections = 0;
  /** The current world was joined at least once. */
  private joined = false;
  private error: string | null = null;
  private started = false;
  /** A start or an action has not finished yet. */
  private busy = false;
  private closed = false;

  constructor(
    private readonly pool: Pool,
    private readonly catalog: FractaraCatalog,
    private readonly emit: (notice: Notice) => void,
    private readonly parts = LIVE,
    /** Present only in a shared hunt. */
    private readonly duo?: DuoView,
  ) {}

  /**
   * With a `prefix`, a session that joins continues that history, and its own
   * join stands for the ones already counted. A failed join restores nothing.
   */
  async start(prefix?: EncounterCheckpoint): Promise<void> {
    if (this.started || this.closed) throw new Error("An encounter starts once");
    this.started = true;
    this.busy = true;
    try {
      await this.openFresh();
      if (prefix && this.live) this.restore(prefix);
    } catch (error) {
      await this.fail(error);
    } finally {
      this.busy = false;
    }
  }

  /** A detached copy. Throws unless the session is online with nothing in progress. */
  checkpoint(): EncounterCheckpoint {
    if (this.busy || !this.live) throw new Error("A checkpoint needs an idle, online encounter");
    const { requests, connections, lastSerial } = this;
    return structuredClone({ requests, connections, lastSerial });
  }

  /** The durable facts seen on this connection, independent of copied request history. */
  observation() {
    if (!this.live || !this.projection) throw Error("The player is offline.");
    const view = this.projection.snapshot();
    const { character, inventory, mob } = view;
    // As in factsOf(), the credited bag takes precedence over a stale
    // world-item row until the gateway delivers its removal.
    const drop = whole(inventory.riftMotes) > 0 ? undefined : dropOf(view);
    const alive = !isDefeated(view, this.duo) && mob?.inView;
    return {
      player: character.characterId, level: character.level, health: character.health,
      maxHealth: character.maxHealth, gold: character.gold, bolas: inventory.bolas, bag: inventory.riftMotes,
      ground: drop ? [drop.worldItemId, drop.quantity] : null,
      // A killed mob may be absent on rejoin. The server proof checks the
      // exact stun deadline. The gateway may only have its rounded tick.
      foe: alive ? [mob.mobId, mob.health, mob.maxHealth, (view.stun?.expiresAtMs ?? 0) > Date.now()] : null,
    };
  }

  /** On a late join the mob's effects sometimes follow its first row. */
  async waitForStun() {
    await this.until(view => (view.stun?.expiresAtMs ?? 0) > Date.now(), "the saved stun");
  }

  /**
   * Hands a session that joined unseen to its player, with that player's history.
   * Sends FRESH and every current fact. CONNECTING is left out, since it is over.
   */
  adopt(prefix: EncounterCheckpoint): void {
    if (this.busy || !this.live) throw new Error("Only an idle, online encounter can be adopted");
    this.restore(prefix);
    this.shown = new Map(ABSENT);
    this.send(Tag.FRESH);
    this.publish(true);
  }

  /**
   * Call after anything in the `DuoView` changes. While a request is judged or
   * the session is offline nothing is sent, and the next publish catches up.
   */
  refreshPartner(): void {
    // The teammate's win can be what a join or a throw is waiting for.
    this.wake();
    if (this.live) this.publish();
  }

  /** Handles each serial once. A repeated or older one is ignored. */
  async act(pending: number, target: number, serial: number, refusal?: string): Promise<void> {
    if (this.closed || !Number.isSafeInteger(serial) || serial <= this.lastSerial) return;
    this.lastSerial = serial;
    this.error = null;
    const request: RequestRecord = {
      serial, command: COMMAND_NAMES[pending] ?? "unknown", selectedId: null, sentId: null, serverId: null, status: "pending",
    };
    this.requests.push(request);
    if (this.requests.length > REQUEST_HISTORY) this.requests.shift();
    this.busy = true;
    try {
      if (refusal) throw reject(Code.REFUSED, refusal);
      // The partner's victory can overtake an input from the previous frame.
      // Keep the rejected gesture in the audit trail. The session is healthy.
      if (this.live && this.duo?.partnerWin() && target === Handle.MOB &&
          (pending === Pending.ATTACK || pending === Pending.THROW)) {
        request.status = "rejected";
        request.error = "Your teammate already defeated the Skitterer.";
        this.send(Tag.REJECT, Code.TARGET);
        return;
      }
      if (pending === Pending.RECONNECT) await this.reconnect();
      else if (pending === Pending.RESET) await this.openFresh();
      else await this.play(request, pending, target);
      request.status = "accepted";
    } catch (error) {
      request.error = await this.fail(error);
      request.status = error instanceof Problem && error.tag === Tag.REJECT ? "rejected" : "failed";
    } finally {
      this.busy = false;
    }
  }

  async inspect(): Promise<Inspection> {
    const world = this.joined ? this.world : null;
    let stored: Inspection["stored"] = null;
    try {
      stored = world && (await world.lootState());
    } catch (error) {
      // A reset can close the database during the read.
      if (this.world === world) throw new Error(sanitize(error, world?.token));
    }
    const current = this.world;
    const view = this.projection?.snapshot();
    return {
      stored: current === world ? stored : null,
      ids: {
        hero: current?.character.id ?? "",
        mob: current?.mob.id ?? "",
        loot: (view && dropOf(view)?.worldItemId) ?? null,
      },
      requests: this.requests.map((request) => ({ ...request })),
      connections: this.connections,
      online: this.gateway !== null && this.lost === null,
      error: this.error,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.wake();
    await this.leaveWorld();
  }

  private restore(prefix: EncounterCheckpoint): void {
    const { requests, connections, lastSerial } = structuredClone(prefix);
    this.requests.splice(0, this.requests.length, ...requests);
    this.connections = connections;
    this.lastSerial = lastSerial;
  }

  private send(tag: number, value = 0, aux = 0): void {
    this.emit({ tag, value, aux });
  }

  private async disconnect(): Promise<void> {
    this.live = false;
    clearTimeout(this.stunTimer);
    const { gateway } = this;
    this.gateway = null;
    await gateway?.close();
  }

  private async leaveWorld(): Promise<void> {
    await this.disconnect();
    const { world } = this;
    this.world = null;
    this.projection = null;
    this.joined = false;
    await world?.close();
  }

  private async openFresh(): Promise<void> {
    this.live = false;
    this.shown = new Map(ABSENT);
    this.send(Tag.FRESH);
    this.send(Tag.CONNECTING);
    await this.leaveWorld();
    this.world = await this.pool.open();
    await this.join(this.world);
  }

  private async reconnect(): Promise<void> {
    if (!this.world) return this.openFresh();
    this.send(Tag.CONNECTING);
    await this.disconnect();
    await this.join(this.world);
  }

  /** Starts from an empty projection, so everything shown comes from this session. */
  private async join(world: World): Promise<void> {
    const projection = this.parts.project(world, this.catalog);
    this.projection = projection;
    this.lost = null;
    const onEvent = (event: WireEvent) => {
      if (this.projection !== projection) return;
      try {
        projection.receive(event);
      } catch (error) {
        // The projection throws on a catalog from another server build.
        return this.lose(offline(Code.MISMATCH, sanitize(error, world.token)));
      }
      if (event.event === "phx_close" || event.event === "phx_error") {
        return this.lose(offline(Code.CONNECTION, "The gateway ended a channel"));
      }
      this.wake();
      if (this.live) this.publish();
    };
    const onLost = (error: Error) => {
      if (this.projection === projection) this.lose(offline(Code.CONNECTION, sanitize(error, world.token)));
    };
    const gateway = await this.parts.connect(world, onEvent, onLost);
    if (this.closed) return gateway.close();
    this.gateway = gateway;
    await this.until((view) => isSettled(view, this.duo), "the world to load");
    this.connections += 1;
    this.joined = true;
    this.resume(true);
  }

  /** Ends the session. While a request is being judged, its outcome is reported first. */
  private lose(problem: Problem): void {
    this.lost ??= problem;
    this.wake();
    if (this.live) this.reportLoss();
  }

  private reportLoss(): void {
    const { gateway, lost } = this;
    if (!gateway || !lost) return;
    this.goOffline(lost.code, lost.message);
    // Already reported. Nothing here waits for the old socket to finish.
    gateway.close().catch(() => {});
  }

  /** Lets facts flow again, unless the session was lost while they were held back. */
  private resume(joining = false): void {
    if (this.lost) return this.reportLoss();
    this.live = this.gateway !== null;
    if (this.live) this.publish(joining);
  }

  /** Sends every fact when joining, and afterwards only the ones that changed. */
  private publish(joining = false): void {
    const facts = factsOf(this.projection!.snapshot(), Date.now(), this.duo);
    const liveTags = this.duo ? DUO_LIVE_TAGS : LIVE_TAGS;
    for (const fact of facts) {
      const changed = liveTags.has(fact.tag) && this.shown.get(fact.tag) !== factKey(fact);
      if (changed || (joining && !isAbsent(fact))) this.show(fact);
    }
    this.watchStun(stunIn(facts)?.aux ?? 0);
  }

  private show(fact: Notice): void {
    const { tag, value, aux } = fact;
    this.shown.set(tag, factKey(fact));
    if (tag !== Tag.STUNNED || aux === 0) return this.send(tag, value, aux);
    // At least one tick, because zero is what ends a stun.
    this.emit({ tag, value, aux: Math.max(1, remainingTicks(aux, Date.now())), expiresAtMs: aux });
  }

  /** Follows the deadline the game was last shown. Zero stops watching. */
  private watchStun(deadline: number): void {
    clearTimeout(this.stunTimer);
    if (deadline === 0) return;
    const wait = Math.min(Math.max(1, deadline - Date.now()), STUN_CHECK_MS);
    this.stunTimer = setTimeout(() => this.expireStun(deadline), wait);
  }

  /**
   * The server may never announce the end, and a paused game does not count it.
   * Sent even while a request is being judged, since it says nothing about that.
   */
  private expireStun(deadline: number): void {
    if (Date.now() < deadline) return this.watchStun(deadline);
    if (this.lost || !this.projection) return;
    // A kill or a newer stun that is still held back replaces this one.
    const stun = stunIn(factsOf(this.projection.snapshot(), Date.now(), this.duo));
    if (stun?.aux === 0) this.show(stun);
  }

  /** Resolves on the first event after which `done` holds. */
  private until(done: (view: Snapshot) => boolean, what: string): Promise<Snapshot> {
    const { promise, resolve, reject: abandon } = Promise.withResolvers<Snapshot>();
    const timer = setTimeout(
      () => abandon(offline(Code.UNCONFIRMED, `Timed out waiting for ${what}`)),
      SETTLE_TIMEOUT_MS,
    );
    this.wake = () => {
      if (this.lost) return abandon(this.lost);
      if (this.closed || !this.projection) return abandon(offline(Code.CONNECTION, "Encounter closed"));
      try {
        const view = this.projection.snapshot();
        if (done(view)) resolve(view);
      } catch (error) {
        // The first check runs synchronously. Reject through the same promise
        // as later events so even a broken projection cleans up its timer.
        abandon(error);
      }
    };
    this.wake();
    return promise.finally(() => {
      clearTimeout(timer);
      this.wake = () => {};
    });
  }

  /** Sends one command, then waits until the projection shows its accepted result. */
  private async play(request: RequestRecord, pending: number, target: number): Promise<void> {
    const action = ACTIONS[pending as keyof typeof ACTIONS];
    if (!action) throw reject(Code.INVALID, "Unknown request");
    const { gateway, projection } = this;
    if (!gateway || !projection) throw offline(Code.CONNECTION, "Not connected");
    const before = projection.snapshot();
    request.selectedId = resolveHandle(target, before, this.duo);
    if (target !== action.handle || !request.selectedId) {
      throw reject(Code.TARGET, `Handle ${target} is not a target for ${request.command}`);
    }

    // Hold facts back until the reply is checked, then show them together.
    this.live = false;
    const { command: name, payload } = command(action.name, request.selectedId);
    request.sentId = payload[action.idField];
    const { ack } = await gateway.send(name, payload);
    if (ack.status === "rejected") {
      throw reject(Code.REFUSED, `The server refused ${request.command}: ${ack.error?.code ?? "unknown"}`);
    }
    const result = ack.result ?? {};
    request.serverId = idOf(result[action.idField]);
    const expect = (agrees: boolean) => {
      if (!agrees) throw offline(Code.MISMATCH, `The ${request.command} reply does not match the request`);
    };
    const sameTarget = result[action.idField] === request.sentId;
    expect(ack.status === "accepted" && result.result_type === action.result && sameTarget);

    if (pending === Pending.THROW) {
      if (result.resisted === true) throw reject(Code.RESISTED, "The mob resisted the bolas");
      request.stunMs = whole(result.immobilize_duration_ms);
      // Only an active stun answers the game's throw. In a shared hunt it may be the
      // teammate's longer one, or their kill may end it before it is seen here.
      const { duo } = this;
      const stunnedUntil = duo ? 0 : (before.stun?.expiresAtMs ?? 0);
      const stunned = (view: Snapshot) => (view.stun?.expiresAtMs ?? 0) > Math.max(stunnedUntil, Date.now());
      await this.until((view) => stunned(view) || (duo !== undefined && isDefeated(view, duo)), "the stun");
    } else if (pending === Pending.ATTACK) {
      expect(result.requested_mob_id === request.sentId);
      request.killed = result.killed === true;
      if (!request.killed) throw reject(Code.SURVIVED, "The mob survived the attack");
      const view = await this.until((view) => view.kill !== null && dropOf(view) !== undefined, "the kill and its drop");
      request.quantity = whole(dropOf(view)!.quantity);
    } else {
      const { quantity } = result;
      expect(result.character_id === before.character.characterId && result.item_id === RIFT_MOTE);
      expect(Number.isSafeInteger(quantity) && quantity > 0 && result.remaining_quantity === 0);
      request.quantity = quantity;
      const total = whole(before.inventory.riftMotes) + quantity;
      await this.until(({ inventory }) => inventory.synced && whole(inventory.riftMotes) >= total, "the motes in the bag");
    }
    this.resume();
  }

  private goOffline(code: number, message: string): void {
    this.live = false;
    clearTimeout(this.stunTimer);
    this.gateway = null;
    this.error = message;
    this.send(Tag.OFFLINE, code);
  }

  /** Reports a failed request and returns its safe message. */
  private async fail(error: unknown): Promise<string> {
    const message = sanitize(error, this.world?.token);
    if (error instanceof Problem && error.tag === Tag.REJECT) {
      this.error = message;
      if (!this.lost) this.resume();
      this.send(Tag.REJECT, error.code);
      // The refusal is real, but so is a connection that died right after it.
      if (this.lost) this.reportLoss();
      return message;
    }
    const code = error instanceof Problem ? error.code : this.world ? Code.CONNECTION : Code.WORLD;
    await this.disconnect();
    this.goOffline(code, message);
    return message;
  }
}

/**
 * Runs one client's requests in order, starting before the pool is ready. No
 * world exists while it waits. A close then means none is needed, and a reset
 * that comes first opens the first world itself instead of replacing one.
 */
export class Seat {
  private game: Encounter | null = null;
  private idle: Promise<void> = Promise.resolve();
  /** The first action, if it came before the pool was ready. */
  private early: number | null = null;
  private closed = false;

  /** `create` waits for the pool. Work that has not begun when `signal` aborts is skipped. */
  constructor(private readonly create: () => Promise<Encounter>, private readonly signal: AbortSignal) {}

  start(): Promise<void> {
    return this.queue(async () => {
      const game = await this.create();
      if (this.closed || this.signal.aborted) return;
      this.game = game;
      // An early reset is next in the queue.
      if (this.early !== Pending.RESET) await game.start();
    });
  }

  act(pending: number, target: number, serial: number): Promise<void> {
    if (!this.game) this.early ??= pending;
    return this.queue(async () => {
      if (!this.signal.aborted) await this.game?.act(pending, target, serial);
    });
  }

  close(): Promise<void> {
    this.closed = true;
    return this.queue(async () => this.game?.close());
  }

  /** Never queued. Null until the pool is ready. */
  async inspect(): Promise<Inspection | null> {
    return this.game?.inspect() ?? null;
  }

  private queue(step: () => Promise<void>): Promise<void> {
    const task = this.idle.then(step);
    this.idle = task.catch(() => {});
    return task;
  }
}
