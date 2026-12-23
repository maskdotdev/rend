// Runs two real encounters against one scripted hunt. The gateway, wire frames
// and database are faked here and covered by the integration run.
import { expect, test } from "bun:test";
import { Code, Tag, type Notice } from "./encounter";
import { Pair, type PairPrefix } from "./pair";
import type { FractaraCatalog, Snapshot } from "./projection";
import type { Player, SharedWorld } from "./shared";

const MOB = "geomob|14ae73ebc55ceca3";
const LOOT = "item-1";
const WORLD = "world-1";
const ID = { native: "character-rowan", web: "character-briar" } as const;
const QUANTITY = 23;
const STUN_MS = 30_000;
const [MOB_HANDLE, LOOT_HANDLE] = [2, 3];
const [THROW, ATTACK, PICKUP, RECONNECT, RESET] = [1, 2, 3, 4, 5];
const [ROWAN, BRIAR, ROWAN_WAITING, BRIAR_WAITING] = [4, 5, 6, 7];
const LEVEL = 20;
const SEATS: Player[] = ["native", "web"];
const other = (seat: Player): Player => (seat === "native" ? "web" : "native");

const hero = (value: number): Notice => ({ tag: Tag.HERO, value, aux: LEVEL });
const partnerWin = (value: number): Notice => ({ tag: Tag.PARTNER_WIN, value, aux: 0 });
const lost: Notice = { tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 };

/** What the server knows. */
interface Hunt { stunUntil: number; killer: Player | null; collected: boolean; bolas: Record<Player, number> }
const freshHunt = (): Hunt => ({ stunUntil: 0, killer: null, collected: false, bolas: { native: 3, web: 3 } });

interface Link {
  seat: Player;
  /** The kill event reaches only the sessions connected at the time. */
  sawKill: boolean;
  open: boolean;
  deliver(event: object): void;
  lose(error: Error): void;
}

function setup(hunt = freshHunt()) {
  const notices: Record<Player, Notice[]> = { native: [], web: [] };
  const links: Link[] = [];
  const refused = new Set<Player>();
  /** Each seat's next connection or command waits for its gate, if it has one. */
  const gates: Partial<Record<Player, Promise<void>>> = {};
  let worldsClosed = 0;
  let databaseReads = 0;

  const view = (seat: Player) => {
    const sawKill = links.findLast((link) => link.seat === seat)?.sawKill;
    const characterId = ID[seat];
    const { killer, collected, stunUntil } = hunt;
    return {
      character: { characterId, position: { lat: 0, lng: 0 }, health: 90, maxHealth: 100, level: LEVEL, gold: 7 },
      mob: killer ? null : { mobId: MOB, level: LEVEL, health: 1, maxHealth: 236, position: { lat: 0, lng: 0 }, inView: true },
      stun: stunUntil && !killer ? { effectId: "e", sourceId: "bolas", startedAtMs: 0, expiresAtMs: stunUntil } : null,
      kill: sawKill ? { mobId: MOB, attackerId: ID[killer!], eventId: "k" } : null,
      riftMotes: killer && !collected
        ? [{ worldItemId: LOOT, quantity: QUANTITY, position: null, expiresAtMs: null, droppedByCharacterId: ID[killer] }]
        : [],
      inventory: { riftMotes: collected && killer === seat ? QUANTITY : 0, bolas: hunt.bolas[seat], synced: true },
      view: { synced: true, catalogMatched: true },
    } as unknown as Snapshot;
  };
  const broadcast = () => {
    for (const link of links) if (link.open) link.deliver({ topic: "t", event: "state_update", payload: {} });
  };
  const commit = (change: () => void) => void setTimeout(() => (change(), broadcast()));

  const serve = (seat: Player, command: string) => {
    const refuse = { status: "rejected", error: { code: "combat.target_gone" } };
    if (command === "inventory.pickup_world_item") {
      if (hunt.killer !== seat || hunt.collected) return refuse;
      commit(() => void (hunt.collected = true));
      return { status: "accepted", result: {
        result_type: "inventory.world_item.picked_up", character_id: ID[seat], item_id: "rift_mote",
        quantity: QUANTITY, remaining_quantity: 0, world_item_id: LOOT,
      } };
    }
    if (hunt.killer) return refuse;
    if (command === "combat.throw_bolas") {
      commit(() => {
        hunt.bolas[seat]--;
        hunt.stunUntil = Date.now() + STUN_MS;
      });
      return { status: "accepted", result: {
        result_type: "combat.bolas.thrown", mob_id: MOB, immobilize_duration_ms: STUN_MS, resisted: false,
      } };
    }
    commit(() => {
      hunt.killer = seat;
      for (const link of links) link.sawKill ||= link.open;
    });
    return { status: "accepted", result: {
      result_type: "combat.mob.attacked", mob_id: MOB, requested_mob_id: MOB, killed: true,
    } };
  };

  const seatOf = (world: { character: { id: string } }) => SEATS.find((seat) => ID[seat] === world.character.id)!;
  const parts = {
    async connect(world: any, deliver: Link["deliver"], lose: Link["lose"]) {
      const seat = seatOf(world);
      await gates[seat];
      if (refused.has(seat)) throw new Error("gateway refused");
      const link: Link = { seat, sawKill: false, open: true, deliver, lose };
      links.push(link);
      return {
        async send(command: string) {
          await gates[seat];
          if (!link.open) throw new Error("gateway connection is closed");
          return { ack: serve(seat, command) };
        },
        close: async () => void (link.open = false),
      };
    },
    project: (world: any) => ({
      receive() {},
      snapshot: () => view(seatOf(world)),
    }),
  };
  const seatWorld = (seat: Player) => ({
    url: "", origin: "", token: "", character: { id: ID[seat] }, mob: { id: MOB },
    lootState: async () => (databaseReads++, { kills: 0, ground: 0, bag: 0 }),
    close: async () => {},
  });
  const world = {
    id: WORLD, seats: { native: seatWorld("native"), web: seatWorld("web") }, close: async () => void worldsClosed++,
  } as unknown as SharedWorld;
  const newPair = () =>
    new Pair(world, {} as FractaraCatalog, (seat, notice) => notices[seat].push(notice), parts as any);
  const take = (seat: Player) => notices[seat].splice(0);
  const clear = () => SEATS.forEach(take);
  const linkOf = (seat: Player) => links.findLast((link) => link.seat === seat && link.open);
  return {
    pair: newPair(), newPair, hunt, refused, gates, broadcast, take, clear, linkOf,
    openLinks: () => links.filter(({ open }) => open).length,
    cut: (seat: Player) => {
      const link = linkOf(seat)!;
      link.open = false;
      link.lose(new Error("gateway closed the socket (1006)"));
    },
    worldsClosed: () => worldsClosed, databaseReads: () => databaseReads,
  };
}

async function joined(hunt?: Hunt) {
  const room = setup(hunt);
  await Promise.all(SEATS.map((seat) => room.pair.join(seat)));
  return room;
}
type Room = Awaited<ReturnType<typeof joined>>;

/** `winner` stuns and kills the mob, then may pick up its drop. */
async function win({ pair }: Room, winner: Player, collect = false) {
  await pair.act(winner, THROW, MOB_HANDLE, 1);
  await pair.act(winner, ATTACK, MOB_HANDLE, 2);
  if (collect) await pair.act(winner, PICKUP, LOOT_HANDLE, 3);
}
const tagsOf = (notices: Notice[]) => notices.map(({ tag }) => tag);
const lastOf = (notices: Notice[], wanted: number) => notices.findLast(({ tag }) => tag === wanted);

test("a seat waits for its partner, then both learn they are together", async () => {
  const { pair, take } = setup();
  await pair.join("native");
  const first = take("native");
  expect(tagsOf(first).slice(0, 3)).toEqual([Tag.FRESH, Tag.CONNECTING, Tag.HERO]);
  expect(first[2]).toEqual(hero(ROWAN_WAITING));
  expect(await pair.inspect("native")).toMatchObject({ partner: false, online: true, world: WORLD, ids: { hero: ID.native } });
  expect(await pair.inspect("web")).toBeNull();

  await pair.join("web");
  expect(lastOf(take("web"), Tag.HERO)).toEqual(hero(BRIAR));
  expect(take("native")).toEqual([hero(ROWAN)]);
  expect(await pair.inspect("web")).toMatchObject({ partner: true, connections: 1, world: WORLD, ids: { hero: ID.web } });
  await pair.close();
});

test("a partner counts only once it has joined, in either order", async () => {
  for (const slow of SEATS) {
    const { pair, take, gates } = setup();
    const gate = Promise.withResolvers<void>();
    gates[slow] = gate.promise;
    const both = Promise.all(SEATS.map((seat) => pair.join(seat)));
    await Bun.sleep(5);
    const quick = other(slow);
    const [waiting, together] = quick === "native" ? [ROWAN_WAITING, ROWAN] : [BRIAR_WAITING, BRIAR];
    expect(lastOf(take(quick), Tag.HERO)).toEqual(hero(waiting));
    expect((await pair.inspect(quick))!.partner).toBe(false);
    gate.resolve();
    await both;
    expect(take(quick)).toEqual([hero(together)]);
    await pair.close();
  }
});

test("both see a stun, and only the winner sees a reward", async () => {
  for (const winner of SEATS) {
    const room = await joined();
    const { pair, take, clear, databaseReads } = room;
    const loser = other(winner);
    clear();
    await pair.act(winner, THROW, MOB_HANDLE, 1);
    expect(tagsOf(take(winner))).toEqual([Tag.INVENTORY, Tag.STUNNED]);
    expect(take(loser)).toMatchObject([{ tag: Tag.STUNNED, value: MOB_HANDLE, expiresAtMs: room.hunt.stunUntil }]);

    await pair.act(winner, ATTACK, MOB_HANDLE, 2);
    expect(take(winner)).toContainEqual({ tag: Tag.DROP, value: LOOT_HANDLE, aux: QUANTITY });
    await pair.act(winner, PICKUP, LOOT_HANDLE, 3);
    expect(take(winner)).toEqual([{ tag: Tag.BAG, value: QUANTITY, aux: 0 }]);

    const seen = take(loser);
    expect(seen.filter(({ tag }) => tag === Tag.PARTNER_WIN)).toEqual([partnerWin(1), partnerWin(2)]);
    expect(tagsOf(seen)).not.toContain(Tag.DROP);
    expect(tagsOf(seen)).not.toContain(Tag.BAG);
    const text = JSON.stringify(seen);
    for (const secret of [`:${QUANTITY}`, ID[winner], LOOT]) expect(text).not.toContain(secret);
    expect((await pair.inspect(loser))!.ids.loot).toBeNull();

    // The loser has nothing to pick up, and none of this read the database.
    const reads = databaseReads();
    await pair.act(loser, PICKUP, LOOT_HANDLE, 1);
    expect(take(loser)).toEqual([{ tag: Tag.REJECT, value: Code.TARGET, aux: 0 }]);
    expect(databaseReads()).toBe(reads);
    await pair.close();
  }
});

test("racing the winner records a rejected gesture without leaving a session error", async () => {
  const { pair, take } = await joined();
  await pair.act("web", ATTACK, MOB_HANDLE, 1);
  take("native");
  for (const [serial, command] of [ATTACK, THROW].entries()) {
    await pair.act("native", command, MOB_HANDLE, serial + 1);
    expect(take("native")).toEqual([{ tag: Tag.REJECT, value: Code.TARGET, aux: 0 }]);
    const view = (await pair.inspect("native"))!;
    expect(view.online).toBe(true);
    expect(view.error).toBeNull();
    expect(view.requests.at(-1)).toMatchObject({
      status: "rejected", error: "Your teammate already defeated the Skitterer.", sentId: null, serverId: null,
    });
  }
  await pair.close();
});

test("a lost seat is waiting until it reconnects, and the partner plays on", async () => {
  const room = await joined();
  const { pair, take, clear, cut } = room;
  clear();
  cut("web");
  expect(take("web")).toEqual([lost]);
  expect(take("native")).toEqual([hero(ROWAN_WAITING)]);
  await win(room, "native", true);
  expect(take("web")).toEqual([]);
  clear();

  await pair.act("web", RECONNECT, 0, 1);
  const back = take("web");
  expect(back[0].tag).toBe(Tag.CONNECTING);
  expect(back).toContainEqual(hero(BRIAR));
  expect(back.at(-1)).toEqual(partnerWin(2));
  expect(take("native")).toEqual([hero(ROWAN)]);
  await pair.close();
});

test("a failed join leaves the seat able to reconnect", async () => {
  const { pair, take, refused } = setup();
  refused.add("web");
  await Promise.all(SEATS.map((seat) => pair.join(seat)));
  expect(take("web").at(-1)).toEqual(lost);
  expect(lastOf(take("native"), Tag.HERO)).toEqual(hero(ROWAN_WAITING));
  refused.clear();
  await pair.act("web", RECONNECT, 0, 1);
  expect(take("native")).toEqual([hero(ROWAN)]);
  await pair.close();
});

test("a new client on either seat resumes the win", async () => {
  for (const collect of [false, true]) {
    for (const leaver of SEATS) {
      const room = await joined();
      const { pair, take, clear, openLinks } = room;
      await win(room, "native", collect);
      clear();
      await pair.leave(leaver);
      const stayer = other(leaver);
      expect(take(leaver)).toEqual([]);
      expect(take(stayer)).toEqual([hero(stayer === "native" ? ROWAN_WAITING : BRIAR_WAITING)]);
      expect(await pair.inspect(leaver)).toBeNull();
      expect(openLinks()).toBe(1);

      await pair.join(leaver);
      const reward = collect ? { tag: Tag.BAG, value: QUANTITY, aux: 0 } : { tag: Tag.DROP, value: LOOT_HANDLE, aux: QUANTITY };
      const back = take(leaver);
      expect(back[0].tag).toBe(Tag.FRESH);
      expect(back.at(-1)).toEqual(leaver === "native" ? reward : partnerWin(collect ? 2 : 1));
      expect(take(stayer)).toEqual([hero(stayer === "native" ? ROWAN : BRIAR)]);
      expect((await pair.inspect(leaver))!.requests).toEqual([]);
      await pair.close();
    }
  }
});

test("a loser can rejoin while the winner is away", async () => {
  const room = await joined();
  const { pair, take, clear } = room;
  await win(room, "web");
  await pair.leave("web");
  await pair.leave("native");
  clear();
  await pair.join("native");
  const back = take("native");
  expect(back).toContainEqual(hero(ROWAN_WAITING));
  expect(back.at(-1)).toEqual(partnerWin(1));
  await pair.close();
});

test("a checkpoint is detached and needs both seats online and idle", async () => {
  const room = await joined();
  const { pair, gates, cut } = room;
  await win(room, "web");
  const saved = pair.checkpoint();
  expect(saved).toMatchObject({ winner: "web", collected: false, seats: { native: { lastSerial: 0 }, web: { lastSerial: 2 } } });
  saved.seats.web.requests.length = 0;
  expect(pair.checkpoint().seats.web.requests).toHaveLength(2);

  const gate = Promise.withResolvers<void>();
  gates.web = gate.promise;
  const pickup = pair.act("web", PICKUP, LOOT_HANDLE, 3);
  expect(() => pair.checkpoint()).toThrow("idle, online");
  gate.resolve();
  await pickup;
  expect(pair.checkpoint().collected).toBe(true);

  cut("native");
  expect(() => pair.checkpoint()).toThrow("idle, online");
  await pair.leave("native");
  expect(() => pair.checkpoint()).toThrow("both seats");
  await pair.close();
});

test("a restored pair continues both histories and the win, and leaves the original alone", async () => {
  for (const collect of [false, true]) {
    const original = await joined();
    await original.pair.act("native", THROW, MOB_HANDLE, 1);
    await original.pair.act("native", RECONNECT, 0, 2);
    await original.pair.act("web", ATTACK, MOB_HANDLE, 7);
    if (collect) await original.pair.act("web", PICKUP, LOOT_HANDLE, 8);
    const saved = original.pair.checkpoint();

    const branch = setup(structuredClone(original.hunt));
    await branch.pair.restore(saved);
    expect(branch.pair.checkpoint()).toEqual(saved);
    expect(lastOf(branch.take("native"), Tag.PARTNER_WIN)).toEqual(partnerWin(collect ? 2 : 1));
    expect((await branch.pair.inspect("native"))!.connections).toBe(2);

    // An old serial is ignored and a new one is not.
    await branch.pair.act("web", PICKUP, LOOT_HANDLE, 7);
    expect(branch.pair.checkpoint()).toEqual(saved);
    if (!collect) {
      await branch.pair.act("web", PICKUP, LOOT_HANDLE, 8);
      expect(branch.pair.checkpoint().collected).toBe(true);
    }
    expect(original.pair.checkpoint()).toEqual(saved);
    await Promise.all([original.pair.close(), branch.pair.close()]);
  }
});

test("restore refuses a failed join, another win and a used pair", async () => {
  const original = await joined();
  const fresh = original.pair.checkpoint();
  await win(original, "web");
  const won = original.pair.checkpoint();

  await expect(setup(structuredClone(original.hunt)).pair.restore({ ...fresh, collected: true })).rejects.toThrow("owner");
  const offline = setup(structuredClone(original.hunt));
  offline.refused.add("native");
  await expect(offline.pair.restore(won)).rejects.toThrow("The native seat could not rejoin: gateway refused");
  expect(offline.openLinks()).toBe(0);
  await expect(offline.pair.join("web")).rejects.toThrow("closed");

  const wrong: PairPrefix[] = [fresh, { ...won, winner: "native" }];
  for (const prefix of wrong) {
    const branch = setup(structuredClone(original.hunt));
    await expect(branch.pair.restore(prefix)).rejects.toThrow("different win");
    expect(branch.openLinks()).toBe(0);
  }
  await expect(original.pair.restore(won)).rejects.toThrow("Only a new pair");
  expect(original.openLinks()).toBe(2);
  await original.pair.close();
});

test("close ends both sessions in silence and never the world", async () => {
  const room = await joined();
  const { pair, take, clear, linkOf, broadcast, openLinks, worldsClosed } = room;
  await pair.act("native", THROW, MOB_HANDLE, 1);
  clear();
  const links = SEATS.map((seat) => linkOf(seat)!);
  await pair.close();
  await pair.close();
  room.hunt.killer = "web";
  for (const link of links) {
    link.deliver({ topic: "t", event: "state_update", payload: {} });
    link.lose(new Error("late"));
  }
  broadcast();
  expect(SEATS.flatMap(take)).toEqual([]);
  expect([openLinks(), worldsClosed()]).toEqual([0, 0]);
  expect(await pair.inspect("native")).toBeNull();
  await expect(pair.act("native", ATTACK, MOB_HANDLE, 2)).rejects.toThrow("not attached");
  await expect(pair.join("native")).rejects.toThrow("closed");
});

test("leaving or closing during a join or an attack leaks no connection or notice", async () => {
  for (const end of [(pair: Pair) => pair.leave("web"), (pair: Pair) => pair.close()]) {
    for (const stage of ["opening", "connecting", "attacking"]) {
      const joining = stage !== "attacking";
      const { pair, take, clear, gates, openLinks } = setup();
      await pair.join("native");
      if (!joining) await pair.join("web");
      const gate = Promise.withResolvers<void>();
      gates.web = gate.promise;
      const work = joining ? pair.join("web") : pair.act("web", ATTACK, MOB_HANDLE, 1);
      // By then the request has reached its gateway. An opening join has no world yet.
      if (stage !== "opening") await Bun.sleep(1);
      clear();
      const ended = end(pair);
      gate.resolve();
      await Promise.all([work, ended]);
      expect(take("web")).toEqual([]);
      expect(openLinks()).toBe((await pair.inspect("native")) ? 1 : 0);
      await pair.close();
    }
  }
});

test("a late notice from a replaced client reaches nobody", async () => {
  const { pair, take, clear, linkOf } = await joined();
  const old = linkOf("web")!;
  await pair.leave("web");
  await pair.join("web");
  clear();
  old.deliver({ topic: "t", event: "phx_error", payload: {} });
  old.lose(new Error("late"));
  expect(SEATS.flatMap(take)).toEqual([]);
  expect((await pair.inspect("native"))!.partner).toBe(true);
  await pair.close();
});

test("a second client, a reset and an empty seat are refused", async () => {
  const { pair, take, clear, openLinks } = setup();
  await pair.join("native");
  clear();
  await expect(pair.join("native")).rejects.toThrow("already attached");
  await expect(pair.act("native", RESET, 0, 1)).rejects.toThrow("new pair");
  await expect(pair.act("web", THROW, MOB_HANDLE, 1)).rejects.toThrow("not attached");
  await pair.leave("web");
  expect(take("native")).toEqual([]);
  expect(openLinks()).toBe(1);
  await pair.close();
});
