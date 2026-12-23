// Runs the real Duo, Pair and Encounter against scripted worlds and two small
// clients, which know only what they were told. The gateway, projection and
// database are faked here and covered by the live run.
import { expect, setSystemTime, test } from "bun:test";
import { Duo, PLAYERS, type Views } from "./duo";
import { Code, Tag, type Notice } from "./encounter";
import type { FractaraCatalog, Snapshot } from "./projection";
import type { Player, Proof, SharedPool, SharedWorld } from "./shared";

const MOB = "geomob|14ae73ebc55ceca3";
const LOOT = "item-1";
const ID = { native: "character-rowan", web: "character-briar" } as const;
const QUANTITY = 23;
const HP = 236;
const [MOB_HANDLE, LOOT_HANDLE] = [2, 3];
const [THROW, ATTACK, PICKUP] = [1, 2, 3];
const [READY, STUNNED, DROPPED, COLLECTED] = [0, 1, 2, 3];
const LONG_STUN_MS = 30_000;
/** Long enough to branch during it, short enough to wait for. */
const SHORT_STUN_MS = 150;
const TIMER_SLACK_MS = 30;
const WAIT_MS = 2_000;
/** Longer than any spare is kept. */
const LATER_MS = 10 * 60_000;
/** What a handed over session says, in order. It never claims to be connecting. */
const HANDOVER = [Tag.FRESH, Tag.HERO, Tag.LIFE, Tag.INVENTORY, Tag.MOB, Tag.HEALTH, Tag.READY];

/** What one server stored. */
interface Hunt { life: number; stunUntil: number; killer: Player | null; collected: boolean; bolas: Record<Player, number>; log: string[] }
const freshHunt = (): Hunt => ({ life: 90, stunUntil: 0, killer: null, collected: false, bolas: { native: 3, web: 3 }, log: [] });

function proofOf({ stunUntil, killer, collected, bolas, log }: Hunt): Proof {
  const stunned = !killer && stunUntil > Date.now();
  const kills = killer ? 1 : 0;
  const seat = (player: Player) => {
    const motes = killer === player ? QUANTITY : 0;
    return { kills, ground: collected ? 0 : motes, bag: collected ? motes : 0, bolas: bolas[player] };
  };
  return {
    phase: killer ? (collected ? "collected" : "dropped") : stunned ? "stunned" : "ready",
    seats: { native: seat("native"), web: seat("web") },
    kills, owner: killer, receipts: log.length, digest: log.join(),
    stunUntil: stunned ? stunUntil : 0, hp: killer ? 0 : HP,
  };
}

class Room {
  open = true;
  showStun = true;
  /** Seen on the gateway only, so the stored proof still matches. */
  mobHealth = HP;
  readonly hurt: Record<Player, number> = { native: 0, web: 0 };
  /** Commands wait for this. */
  gate: Promise<void> = Promise.resolve();
  readonly links = new Set<(event: object) => void>();
  /** Every connection attempt so far. */
  readonly joins: Player[] = [];
  /** New connections wait for this. */
  door: Promise<void> = Promise.resolve();
  refuses?: Player;
  /** Ends a seat's latest session from the server's side. */
  readonly cut: Partial<Record<Player, () => void>> = {};
  /** Sessions that were closed only after their world was. */
  lateCloses = 0;
  constructor(readonly id: string, readonly hunt: Hunt, private readonly stunMs: number) {}

  /** Always accepts, since what a server refuses is not Duo's concern. */
  serve(player: Player, command: string) {
    const { hunt } = this;
    hunt.log.push(`${player} ${command}`);
    let result: object;
    if (command === "combat.throw_bolas") {
      hunt.bolas[player]--;
      hunt.stunUntil = Date.now() + this.stunMs;
      result = { result_type: "combat.bolas.thrown", mob_id: MOB, immobilize_duration_ms: this.stunMs, resisted: false };
    } else if (command === "inventory.pickup_world_item") {
      hunt.collected = true;
      result = {
        result_type: "inventory.world_item.picked_up", character_id: ID[player], item_id: "rift_mote",
        quantity: QUANTITY, remaining_quantity: 0, world_item_id: LOOT,
      };
    } else {
      hunt.killer = player;
      result = { result_type: "combat.mob.attacked", mob_id: MOB, requested_mob_id: MOB, killed: true };
    }
    for (const tell of this.links) tell({ topic: "t", event: "state_update", payload: {} });
    return { status: "accepted", result };
  }

  /** A session that joined after the kill never sees its event. */
  view(player: Player, late: boolean): Snapshot {
    const { killer, collected, stunUntil, bolas } = this.hunt;
    const position = { lat: 0, lng: 0 };
    return {
      character: { characterId: ID[player], position, health: this.hunt.life - this.hurt[player], maxHealth: 100, level: 20, gold: 7 },
      mob: killer ? null : { mobId: MOB, level: 20, health: this.mobHealth, maxHealth: HP, position, inView: true },
      stun: this.showStun && stunUntil && !killer ? { effectId: "e", sourceId: "bolas", startedAtMs: 0, expiresAtMs: stunUntil } : null,
      kill: killer && !late ? { mobId: MOB, attackerId: ID[killer], eventId: "k" } : null,
      riftMotes: killer && !collected
        ? [{ worldItemId: LOOT, quantity: QUANTITY, position: null, expiresAtMs: null, droppedByCharacterId: ID[killer] }]
        : [],
      inventory: { riftMotes: collected && killer === player ? QUANTITY : 0, bolas: bolas[player], synced: true },
      view: { synced: true, catalogMatched: true },
    } as unknown as Snapshot;
  }
}

/** Each fake seat world carries its room, so one set of parts serves every world. */
type SeatWorld = { room: Room; player: Player };
const PARTS = {
  project({ room, player }: SeatWorld) {
    const late = room.hunt.killer !== null;
    return { receive() {}, snapshot: () => room.view(player, late) };
  },
  async connect({ room, player }: SeatWorld, deliver: (event: object) => void, lose: (error: Error) => void) {
    room.joins.push(player);
    await room.door;
    if (room.refuses === player) throw Error("gateway refused");
    room.links.add(deliver);
    room.cut[player] = () => lose(Error("gateway closed the socket (1006)"));
    return {
      async send(command: string) {
        await room.gate;
        return { ack: room.serve(player, command) };
      },
      close: async () => {
        room.links.delete(deliver);
        if (!room.open) room.lateCloses++;
      },
    };
  },
} as unknown as ConstructorParameters<typeof Duo>[4];

type Client = Views[Player];
const blank = (world: string, serial: number): Client =>
  ({ world, serial, hero: 0, phase: READY, bag: 0, ground: 0, bolas: 0 });

function learn(client: Client, world: string, { tag, value, aux }: Notice) {
  if (tag === Tag.FRESH) Object.assign(client, blank(world, client.serial));
  else if (tag === Tag.HERO) client.hero = value;
  else if (tag === Tag.INVENTORY) client.bolas = value;
  else if (tag === Tag.STUNNED) client.phase = aux > 0 ? STUNNED : READY;
  else if (tag === Tag.PARTNER_WIN) client.phase = value === 2 ? COLLECTED : DROPPED;
  else if (tag === Tag.DROP && value) Object.assign(client, { phase: DROPPED, ground: aux });
  else if (tag === Tag.BAG) Object.assign(client, { phase: COLLECTED, ground: 0, bag: value });
}

/** Two joined clients. It swaps their histories as the preview does. */
class Table {
  readonly rooms: Room[] = [];
  /** Worlds and checkpoints that nobody closed. */
  readonly open = new Set<string>();
  readonly notices: { player: Player; world: string; tag: number; value: number }[] = [];
  /** Facts that reached a client showing another world. */
  readonly strays: Notice[] = [];
  /** Changes the next forks, as a faulty restore would. */
  spoil: (hunt: Hunt) => void = () => {};
  /** Changes a new world before anyone can join it. */
  arrange: (room: Room) => void = () => {};
  /** Runs once a checkpoint's image is taken, before Duo receives it. */
  duringSave: () => void = () => {};
  clients: Views = { native: blank("", 0), web: blank("", 0) };
  private saved = this.clients;
  private held = this.clients;
  private constructor(private readonly stunMs: number) {}
  duo!: Duo;

  static async start(stunMs = LONG_STUN_MS) {
    const table = new Table(stunMs);
    const pool: SharedPool = { open: async () => table.world(freshHunt()), close: async () => {} };
    table.duo = new Duo(pool, await pool.open(), {} as FractaraCatalog, (player, world, notice) => {
      const client = table.clients[player];
      table.notices.push({ player, world, tag: notice.tag, value: notice.value });
      if (notice.tag !== Tag.FRESH && world !== client.world) table.strays.push(notice);
      else learn(client, world, notice);
    }, PARTS);
    await Promise.all(PLAYERS.map((player) => table.duo.join(player, 0)));
    return table;
  }

  private world(hunt: Hunt): SharedWorld {
    const room = new Room(`world-${this.rooms.length}`, hunt, this.stunMs);
    this.rooms.push(room);
    this.arrange(room);
    this.open.add(room.id);
    const seat = (player: Player) => ({
      room, player, token: "", character: { id: ID[player] }, mob: { id: MOB }, close: async () => {},
      lootState: async () => proofOf(hunt).seats[player],
    });
    const proof = async () => {
      if (!room.open) throw Error("The shared world is closed");
      return proofOf(hunt);
    };
    const close = async () => {
      room.open = false;
      this.open.delete(room.id);
    };
    const checkpoint = async () => {
      const [image, id] = [structuredClone(hunt), `checkpoint-of-${room.id}-at-${hunt.log.length}`];
      this.open.add(id);
      this.duringSave();
      const fork = async () => {
        const copy = structuredClone(image);
        this.spoil(copy);
        return this.world(copy);
      };
      return { id, proof: proofOf(image), tables: 1, rows: 1, atMs: 0, fork, close: async () => void this.open.delete(id) };
    };
    return { id: room.id, seats: { native: seat("native"), web: seat("web") }, proof, checkpoint, close } as unknown as SharedWorld;
  }

  act(player: Player, pending: number, target: number) {
    const client = this.clients[player];
    return this.duo.act(player, client.world, pending, target, ++client.serial);
  }

  /** Starts a spare and waits for it. Returns its world. */
  async prime(): Promise<Room> {
    this.duo.prime();
    await until(() => this.duo.standby() === "ready");
    return this.rooms.at(-1)!;
  }

  /** Each named player asks for a fresh hunt in the same turn. */
  reset(...asking: Player[]) {
    const { world } = this.clients[asking[0]];
    return this.duo.reset(world, new Map(asking.map((player) => [player, ++this.clients[player].serial])));
  }

  prepare(action: "checkpoint" | "branch" | "return") { return this.duo.control(action, this.clients); }

  async save() {
    const report = await this.prepare("checkpoint");
    this.saved = structuredClone(this.clients);
    return report;
  }

  async branch() {
    await this.prepare("branch");
    this.held = this.clients;
    const report = await this.duo.control("commit");
    this.clients = structuredClone(this.saved);
    for (const player of PLAYERS) this.clients[player].world = report.branch!.id;
    return report;
  }

  async back() {
    await this.prepare("return");
    const report = await this.duo.control("commit");
    this.clients = this.held;
    return report;
  }

  /** Closes Duo with `live` active. No session may outlive it. */
  async finish(live: Room) {
    const report = await this.duo.control("worlds");
    expect(report.active === "original" ? report.original.id : report.branch?.id).toBe(live.id);
    await this.duo.close();
    expect(this.strays).toEqual([]);
    expect(this.rooms.flatMap(({ links }) => [...links])).toEqual([]);
  }
}
/** Parked facts and closed worlds follow a switch in the background. */
const nextTurn = () => new Promise<void>((done) => setImmediate(done));
async function until(done: () => boolean) {
  const deadline = performance.now() + WAIT_MS;
  while (!done()) {
    if (performance.now() > deadline) throw Error("Timed out waiting");
    await Bun.sleep(1);
  }
}

test("a browser leaving cancels either direction of an uncommitted switch", async () => {
  const table = await Table.start();
  const { duo, rooms } = table;
  await table.save();
  for (const action of ["branch", "return"] as const) {
    await table.prepare(action);
    await duo.leave("web");
    await expect(duo.control("commit")).rejects.toThrow("no prepared");
    expect((await duo.control("worlds")).active).toBe(action === "branch" ? "original" : "branch");
    await duo.join("web", 0);
    if (action === "branch") await table.branch();
    else await table.back();
  }
  await nextTurn();
  expect(rooms.slice(1).filter(({ open }) => open)).toHaveLength(0);
  await table.finish(rooms[0]);
});

test("a new fact after a switch supersedes the same fact received during it", async () => {
  const table = await Table.start();
  await table.save();
  await table.prepare("branch");
  const branch = table.rooms[1];
  const changeHealth = () => {
    branch.hunt.life--;
    for (const send of branch.links) send({ topic: "t", event: "state_update", payload: {} });
  };
  changeHealth();
  await table.duo.control("commit");
  for (const player of PLAYERS) table.clients[player].world = branch.id;
  table.notices.length = 0;
  changeHealth();
  await nextTurn();
  expect(table.notices.filter(n => n.tag === Tag.LIFE).map(n => n.value)).toEqual([branch.hunt.life, branch.hunt.life]);
  await table.finish(branch);
});

test("a checkpoint can be branched again after the original plays on", async () => {
  const table = await Table.start();
  const { duo, rooms, open } = table;
  const [original] = rooms;
  await table.act("native", THROW, MOB_HANDLE);
  const image = proofOf(original.hunt);
  expect(await table.save()).toMatchObject({ active: "original", checkpoint: image, branch: null });

  // The original moves past the checkpoint. A fork must match the checkpoint, not this.
  await table.act("web", ATTACK, MOB_HANDLE);
  const parked = proofOf(original.hunt);
  expect(await table.prepare("branch")).toMatchObject({ branch: image, original: parked, originalUnchanged: true });
  await expect(table.prepare("branch")).rejects.toThrow("already in progress");
  expect(await duo.control("abort")).toMatchObject({ active: "original", branch: null });
  await expect(duo.control("commit")).rejects.toThrow("no prepared");
  await nextTurn();
  expect(open.has(rooms[1].id)).toBe(false);

  expect(await table.branch()).toMatchObject({ active: "branch", branch: image, original: parked, originalUnchanged: true });
  await expect(table.prepare("checkpoint")).rejects.toThrow("Return to the original");
  await table.act("native", ATTACK, MOB_HANDLE);
  await table.act("native", PICKUP, LOOT_HANDLE);
  expect(table.clients).toMatchObject({ native: { phase: COLLECTED, bag: QUANTITY }, web: { phase: COLLECTED, bag: 0 } });
  expect(proofOf(original.hunt)).toEqual(parked);
  expect(await duo.control("worlds")).toMatchObject({ prefixMatched: true, matched: false, originalUnchanged: true });

  await table.prepare("return");
  expect(await duo.control("abort")).toMatchObject({ active: "branch", branch: { owner: "native" }, originalUnchanged: true });
  expect(await table.back()).toMatchObject({ active: "original", original: parked, originalUnchanged: true, branch: null });
  await nextTurn();
  await table.act("web", PICKUP, LOOT_HANDLE);
  expect(table.clients).toMatchObject({ native: { phase: COLLECTED, bag: 0 }, web: { phase: COLLECTED, bag: QUANTITY } });
  expect(open.has(rooms[2].id)).toBe(false);

  expect(await table.branch()).toMatchObject({ branch: image, original: { phase: "collected", owner: "web" } });
  await table.finish(rooms[3]);
});

test("an effect arriving after the first mob row still matches before switching", async () => {
  const table = await Table.start();
  await table.act("native", THROW, MOB_HANDLE);
  await table.save();
  table.arrange = room => {
    room.showStun = false;
    setImmediate(() => {
      room.showStun = true;
      for (const send of room.links) send({ topic: "t", event: "state_update", payload: {} });
    });
  };
  expect((await table.branch()).prefixMatched).toBe(true);
  expect(table.rooms[1].showStun).toBe(true);
  await table.finish(table.rooms[1]);
});

test("matching database records cannot hide a different view on rejoin", async () => {
  const table = await Table.start();
  const original = table.rooms[0];
  table.arrange = room => { room.hunt.life--; };
  await table.save();
  await expect(table.prepare("branch")).rejects.toThrow("gateway views");
  await expect(table.duo.control("commit")).rejects.toThrow("no prepared");
  await table.finish(original);
});

test("a fork that differs from its checkpoint never becomes active", async () => {
  const table = await Table.start();
  const { duo, rooms, open } = table;
  await table.act("native", THROW, MOB_HANDLE);
  await table.save();
  const faults: [string, (hunt: Hunt) => void][] = [
    ["did not restore", (hunt) => void hunt.bolas.web--],
    ["did not restore", (hunt) => void hunt.log.push("unknown receipt")],
    ["did not restore", (hunt) => void hunt.stunUntil++],
    ["different win", (hunt) => void (hunt.killer = "web")],
  ];
  for (const [problem, spoil] of faults) {
    table.spoil = spoil;
    await expect(table.prepare("branch")).rejects.toThrow(problem);
    await expect(duo.control("commit")).rejects.toThrow("no prepared");
  }

  // One that matched when it was prepared is checked again before it is used.
  table.spoil = () => {};
  await table.prepare("branch");
  rooms.at(-1)!.hunt.bolas.native--;
  await expect(duo.control("commit")).rejects.toThrow("did not restore");
  expect(await duo.control("abort")).toMatchObject({ active: "original" });
  await nextTurn();
  expect(rooms.slice(1).filter(({ id }) => open.has(id))).toEqual([]);
  await table.act("web", ATTACK, MOB_HANDLE);
  expect(table.clients.web).toMatchObject({ phase: DROPPED, ground: QUANTITY });
  await table.finish(rooms[0]);
});

test("both views must match an idle server", async () => {
  const table = await Table.start();
  const { duo, clients, rooms: [original] } = table;
  await table.act("native", THROW, MOB_HANDLE);
  const wrong: Partial<Client>[] = [
    { world: "world-x" }, { serial: 9 }, { hero: 9 }, { phase: 9 }, { bag: 9 }, { ground: 9 }, { bolas: 9 },
  ];
  for (const player of PLAYERS) {
    for (const change of wrong) {
      const views = { ...clients, [player]: { ...clients[player], ...change } };
      await expect(duo.control("checkpoint", views)).rejects.toThrow(`The ${player} view`);
    }
  }
  await expect(duo.control("checkpoint")).rejects.toThrow("Missing client views");
  await expect(table.prepare("branch")).rejects.toThrow("Save a checkpoint");
  await expect(table.prepare("return")).rejects.toThrow("already live");

  const gate = Promise.withResolvers<void>();
  original.gate = gate.promise;
  const attack = table.act("web", ATTACK, MOB_HANDLE);
  await expect(table.prepare("checkpoint")).rejects.toThrow("idle, online");
  gate.resolve();
  await attack;
  expect(await table.save()).toMatchObject({ checkpoint: { phase: "dropped", owner: "web" } });
  await table.finish(original);
});

test("a change during a save is named by seat and kind, and the last checkpoint survives", async () => {
  const table = await Table.start();
  const { duo, rooms: [original], open } = table;
  const kept = (await table.save()).checkpoint!;
  // Move on, so a refused image differs from the kept one.
  await table.act("native", THROW, MOB_HANDLE);
  const drifts: [string, () => void][] = [
    ["web health", () => void original.hurt.web++],
    ["native foe, web foe", () => void original.mobHealth--],
    ["native health and foe, web foe", () => { original.hurt.native++; original.mobHealth--; }],
  ];
  for (const [changed, drift] of drifts) {
    table.duringSave = () => {
      drift();
      for (const deliver of original.links) deliver({ topic: "t", event: "state_update", payload: {} });
    };
    const refusal = await table.prepare("checkpoint").then(() => "saved", (error) => error.message);
    // The whole text, so no id or value can slip in.
    expect(refusal).toBe(`The hunt changed while saving (${changed}). Let both players settle, then retry.`);
    expect([...open]).toEqual([original.id, kept.id]);
    expect((await duo.control("worlds")).checkpoint).toEqual(kept);
  }

  // The kept checkpoint still branches, and a settled retry replaces it.
  table.duringSave = () => {};
  expect(await table.branch()).toMatchObject({ branch: proofOf(freshHunt()), prefixMatched: true });
  await table.back();
  const next = (await table.save()).checkpoint!;
  await nextTurn();
  expect(next.id).not.toBe(kept.id);
  expect([...open]).toEqual([original.id, next.id]);
  await table.finish(original);
});

test("a request for the parked world reaches neither world", async () => {
  const table = await Table.start();
  const { duo, rooms } = table;
  await table.save();
  await table.branch();
  const before = structuredClone(table.clients);
  table.notices.length = 0;
  await duo.act("web", rooms[0].id, THROW, MOB_HANDLE, 1);
  await duo.reset(rooms[0].id, new Map([["web", 1]]));
  expect(rooms.map(({ hunt }) => hunt.log)).toEqual([[], []]);
  expect(table.notices).toEqual([]);
  expect(table.clients).toEqual(before);

  // Its serial was not used up either.
  await table.act("web", THROW, MOB_HANDLE);
  expect(rooms.map(({ hunt }) => hunt.log.length)).toEqual([0, 1]);
  await table.finish(rooms[1]);
});

test("a changed original stops the switch and leaves the current world live", async () => {
  const table = await Table.start();
  const { duo, rooms } = table;
  const [original] = rooms;
  await table.save();
  await table.prepare("branch");
  await expect(duo.act("native", original.id, THROW, MOB_HANDLE, 1)).rejects.toThrow("in progress");
  original.hunt.log.push("late receipt");
  await expect(duo.control("commit")).rejects.toThrow("changed before activation");
  await duo.control("abort");

  await table.branch();
  await table.prepare("return");
  original.hunt.log.push("unknown receipt");
  await expect(duo.control("commit")).rejects.toThrow("changed before activation");
  expect(await duo.control("abort")).toMatchObject({ active: "branch", originalUnchanged: false });
  await expect(table.prepare("return")).rejects.toThrow("changed while parked");
  await table.act("web", THROW, MOB_HANDLE);
  expect(table.clients.web).toMatchObject({ world: rooms[2].id, phase: STUNNED, bolas: 2 });
  await table.finish(rooms[2]);
});

test("a reset starts both players over with their serials", async () => {
  const table = await Table.start();
  const { duo, clients, rooms, open } = table;
  await table.act("native", THROW, MOB_HANDLE);
  await table.act("web", ATTACK, MOB_HANDLE);
  await table.save();
  await duo.reset(clients.web.world, new Map([["web", ++clients.web.serial]]));
  await nextTurn();
  expect([...open]).not.toContain(rooms[0].id);
  expect(clients).toEqual({
    native: { ...blank(rooms[1].id, 1), hero: 4, bolas: 3 },
    web: { ...blank(rooms[1].id, 2), hero: 5, bolas: 3 },
  });
  expect((await duo.inspect("native"))!.requests).toEqual([]);
  expect((await duo.inspect("web"))!.requests).toMatchObject([{ serial: 2, command: "reset", status: "accepted" }]);
  await expect(table.prepare("branch")).rejects.toThrow("Save a checkpoint");

  // Both serials count as handled, so the new hunt can be saved at once.
  expect(await table.save()).toMatchObject({ original: { id: rooms[1].id }, checkpoint: { phase: "ready" } });
  await duo.close();
  expect(table.strays).toEqual([]);
});

test("a branch refuses a reset and tells only the player who asked", async () => {
  const table = await Table.start();
  const { duo, rooms } = table;
  await table.save();
  await table.branch();
  table.notices.length = 0;
  const { web } = table.clients;
  await duo.reset(web.world, new Map([["web", ++web.serial]]));
  expect(table.notices).toEqual([{ player: "web", world: rooms[1].id, tag: Tag.REJECT, value: Code.REFUSED }]);
  expect(rooms).toHaveLength(2);
  expect((await duo.inspect("web"))?.requests).toMatchObject([{ command: "reset", status: "rejected", serial: 1 }]);
  await table.back();
  await table.branch();
  await table.act("web", THROW, MOB_HANDLE);
  expect(table.clients).toMatchObject({ native: { phase: STUNNED }, web: { phase: STUNNED } });
  await table.finish(rooms[2]);
});

test("a stun that ends while parked is told once, after the return", async () => {
  const table = await Table.start(SHORT_STUN_MS);
  const { rooms, notices } = table;
  const [original] = rooms;
  await table.act("native", THROW, MOB_HANDLE);
  await table.save();
  await table.branch();
  notices.length = 0;
  await Bun.sleep(original.hunt.stunUntil - Date.now() + TIMER_SLACK_MS);
  const expectEnded = (world: string) => {
    expect(notices).toHaveLength(PLAYERS.length);
    for (const player of PLAYERS) expect(notices).toContainEqual({ player, world, tag: Tag.STUNNED, value: MOB_HANDLE });
  };
  expectEnded(rooms[1].id);

  notices.length = 0;
  await table.back();
  expect(notices).toEqual([]);
  expect(table.clients).toMatchObject({ native: { phase: STUNNED }, web: { phase: STUNNED } });
  await nextTurn();
  expectEnded(original.id);
  expect(table.clients).toMatchObject({ native: { phase: READY }, web: { phase: READY } });

  // The saved stun is over too, so that checkpoint is refused before it is forked.
  await expect(table.prepare("branch")).rejects.toThrow("stun expired");
  expect(rooms).toHaveLength(2);
  await table.finish(original);
});

test("old serials never rewind the next hunt and a staged switch cannot be reset", async () => {
  const table = await Table.start();
  const { duo, rooms, clients } = table;
  const origin = clients.web.world;
  await table.act("web", THROW, MOB_HANDLE);
  await duo.act("web", origin, THROW, MOB_HANDLE, 0);
  await duo.reset(origin, new Map([["native", ++clients.native.serial]]));
  await duo.act("web", clients.web.world, THROW, MOB_HANDLE, clients.web.serial);
  expect(rooms[1].hunt.log).toEqual([]);
  await table.save();
  await table.prepare("branch");
  await expect(duo.reset(clients.web.world, new Map([["web", 2]]))).rejects.toThrow("in progress");
  await duo.control("abort");
  await table.finish(rooms[1]);
});

test("a fact between rejoin and commit waits for the matching world to be active", async () => {
  const table = await Table.start();
  await table.save();
  await table.prepare("branch");
  const alternate = table.rooms[1];
  table.notices.length = 0;
  alternate.hunt.life--;
  for (const deliver of alternate.links) deliver({ topic: "t", event: "state_update", payload: {} });
  expect(table.notices).toHaveLength(0);
  await table.duo.control("commit");
  for (const player of PLAYERS) table.clients[player].world = alternate.id;
  await nextTurn();
  for (const player of PLAYERS) {
    expect(table.notices).toContainEqual({ player, world: alternate.id, tag: Tag.LIFE, value: alternate.hunt.life });
  }
  await table.finish(alternate);
});

test("a prepared reset hands over both joined sessions at once", async () => {
  for (const asking of [["web"], ["native", "web"]] as Player[][]) {
    const table = await Table.start();
    const { duo, rooms, notices, clients, open } = table;
    await table.act("native", THROW, MOB_HANDLE);
    notices.length = 0;
    const next = await table.prime();
    expect(next.joins.toSorted()).toEqual(["native", "web"]);
    // What happens there stays unseen, but the handover knows about it.
    next.hunt.life--;
    for (const deliver of next.links) deliver({ topic: "t", event: "state_update", payload: {} });
    await nextTurn();
    expect(notices).toEqual([]);

    // Nothing may be left to wait for.
    next.door = new Promise(() => {});
    const sessions = [...next.links];
    await table.reset(...asking);
    for (const player of PLAYERS) {
      const told = notices.filter((notice) => notice.player === player);
      expect(told.map(({ tag }) => tag)).toEqual(HANDOVER);
      expect(told.every(({ world }) => world === next.id)).toBe(true);
      expect(told).toContainEqual({ player, world: next.id, tag: Tag.LIFE, value: next.hunt.life });
      const serial = (player === "native" ? 1 : 0) + (asking.includes(player) ? 1 : 0);
      expect(clients[player]).toEqual({ ...blank(next.id, serial), hero: player === "native" ? 4 : 5, bolas: 3 });
      const { requests, connections, online, partner } = (await duo.inspect(player))!;
      expect({ connections, online, partner }).toEqual({ connections: 1, online: true, partner: true });
      expect(requests).toEqual(asking.includes(player)
        ? [{ serial, command: "reset", selectedId: null, sentId: null, serverId: null, status: "accepted" }] : []);
    }
    expect([...next.links]).toEqual(sessions);
    expect([next.joins.length, rooms.length, duo.standby()]).toEqual([2, 2, "idle"]);
    await nextTurn();
    expect([...open]).toEqual([next.id]);

    // An old serial does nothing. The sessions play, save and branch like any other.
    await duo.act("native", next.id, ATTACK, MOB_HANDLE, clients.native.serial);
    expect(next.hunt.log).toEqual([]);
    await table.act("web", THROW, MOB_HANDLE);
    await table.save();
    await table.branch();
    await table.act("native", ATTACK, MOB_HANDLE);
    await table.back();
    await table.finish(next);
  }
});

test("a spare that went bad is closed and the reset opens a world as usual", async () => {
  const faults: [string, (table: Table, spare: Room) => unknown][] = [
    ["one session was lost", (_, spare) => spare.cut.native!()],
    ["a player left", ({ duo }) => duo.leave("web")],
    ["it expired before its timer ran", () => setSystemTime(new Date(Date.now() + LATER_MS))],
  ];
  for (const [fault, spoil] of faults) {
    const table = await Table.start();
    const { duo, rooms, notices, open } = table;
    const spare = await table.prime();
    notices.length = 0;
    try {
      await spoil(table, spare);
      expect([fault, duo.standby()]).toEqual([fault, "idle"]);
      expect(notices.filter(({ world }) => world === spare.id)).toEqual([]);
      await table.reset("native");
    } finally {
      setSystemTime();
    }
    await until(() => open.size === 1);
    expect([fault, ...open]).toEqual([fault, rooms[2].id]);
    expect([spare.links.size, spare.lateCloses]).toEqual([0, 0]);
    const alone = fault === "a player left";
    expect(rooms[2].links.size).toBe(alone ? 1 : 2);
    expect(table.clients.native).toMatchObject({ world: rooms[2].id, hero: alone ? 6 : 4 });
    await table.finish(rooms[2]);
  }
});

test("a spare that cannot join is silent, and a reset waiting for it falls back", async () => {
  const table = await Table.start();
  const { duo, rooms, notices, open } = table;
  table.arrange = (room) => { if (room.id === "world-1") room.refuses = "web"; };
  notices.length = 0;
  duo.prime();
  expect(duo.standby()).toBe("starting");
  await table.reset("web");
  expect(notices.filter(({ world }) => world !== rooms[2].id)).toEqual([]);
  expect(notices.some(({ tag }) => tag === Tag.OFFLINE)).toBe(false);
  await until(() => open.size === 1);
  expect([...open]).toEqual([rooms[2].id]);
  expect([rooms[1].links.size, rooms[1].lateCloses]).toEqual([0, 0]);
  await table.finish(rooms[2]);
});

test("a bad spare is replaced by the next primes, never doubled", async () => {
  const table = await Table.start();
  const { duo, rooms, open } = table;
  const spare = await table.prime();
  duo.prime();
  expect(rooms).toHaveLength(2);
  spare.cut.web!();
  duo.prime();
  await until(() => !open.has(spare.id));
  await nextTurn();
  const next = await table.prime();
  expect(rooms).toHaveLength(3);
  await table.reset("native");
  await table.finish(next);
});

test("a new browser on a seat takes over the session joined for it", async () => {
  const table = await Table.start();
  const { duo, clients } = table;
  await table.act("web", THROW, MOB_HANDLE);
  const spare = await table.prime();
  await duo.leave("web");
  expect(duo.standby()).toBe("idle");
  clients.web.serial = 0;
  await duo.join("web", 0);
  expect(duo.standby()).toBe("ready");
  await table.reset("web");
  expect(clients.web).toMatchObject({ world: spare.id, serial: 1, hero: 5 });
  expect((await duo.inspect("web"))!.requests).toMatchObject([{ serial: 1, command: "reset" }]);
  expect(spare.joins).toHaveLength(2);
  await table.finish(spare);
});

test("a player alone gets a spare world that nobody has joined", async () => {
  const table = await Table.start();
  await table.duo.leave("web");
  const spare = await table.prime();
  expect(spare.joins).toEqual([]);
  await table.reset("native");
  expect(spare.joins).toEqual(["native"]);
  expect(table.clients.native).toMatchObject({ world: spare.id, hero: 6 });
  await table.finish(spare);
});

test("a spare adds one world to a parked original and its branch", async () => {
  const table = await Table.start();
  const { duo, rooms } = table;
  await table.save();
  await table.branch();
  const spare = await table.prime();
  await table.act("web", THROW, MOB_HANDLE);
  duo.prime();
  expect(rooms).toHaveLength(3);
  // A branch refuses the reset and leaves the spare alone.
  await table.reset("web");
  expect(duo.standby()).toBe("ready");
  await table.back();
  await table.reset("web");
  await nextTurn();
  expect(rooms.filter(({ open }) => open)).toEqual([spare]);
  expect(spare.joins).toHaveLength(2);
  await table.finish(spare);
});

test("closing ends a ready spare, one that is joining, and the reset waiting for it", async () => {
  for (const stage of ["ready", "joining", "claimed"]) {
    const table = await Table.start();
    const { duo, rooms, open } = table;
    const door = Promise.withResolvers<void>();
    if (stage !== "ready") table.arrange = (room) => void (room.door = door.promise);
    duo.prime();
    await until(() => (stage === "ready" ? duo.standby() === "ready" : rooms[1]?.joins.length === 2));
    const reset = stage === "claimed" ? table.reset("web").then(() => "reset", (error) => error.message) : "closed";
    table.notices.length = 0;
    const closing = duo.close();
    door.resolve();
    await closing;
    expect(await reset).toContain("closed");
    duo.prime();
    expect(duo.standby()).toBe("idle");
    // The caller owns the pool, and with it the world the players were in.
    expect([...open]).toEqual([rooms[0].id]);
    expect([rooms.length, rooms[1].links.size, rooms[1].lateCloses]).toEqual([2, 0, 0]);
    expect(rooms[0].links.size).toBe(0);
    expect(table.notices).toEqual([]);
  }
});

test("a reset that gets its world after closing gives it back", async () => {
  const table = await Table.start();
  const { duo, rooms, open } = table;
  // Without a spare, the pool has already started this world.
  const reset = table.reset("web").then(() => "reset", (error) => error.message);
  await duo.close();
  expect(await reset).toContain("closed");
  expect([...open]).toEqual([rooms[0].id]);
  expect(rooms.flatMap(({ links }) => [...links])).toEqual([]);
});
