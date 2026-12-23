// Two adapters share one scripted server and mob. Each has its own bag, view and
// request stream, and a stand-in for the worker tracks presence and wins.
import { expect, test } from "bun:test";
import { Code, Encounter, factsOf, Tag, type DuoView, type EncounterCheckpoint, type Notice } from "./encounter";
import type { FractaraCatalog, Snapshot } from "./projection";

const MOB = "geomob|14ae73ebc55ceca3";
const MOB_HEALTH = 236;
const LEVEL = 20;
const QUANTITY = 23;
const BOLAS = 3;
const GOLD = 7;
const STUN_MS = 30_000;
const [THROW, ATTACK, PICKUP, RECONNECT, RESET] = [1, 2, 3, 4, 5];
const [MOB_HANDLE, LOOT_HANDLE] = [2, 3];
const [NATIVE, WEB] = [0, 1];
/** By seat: the handle with a teammate present, then while waiting for one. */
const PAIRED = [4, 5];
const WAITING = [6, 7];
const [NO_WIN, DROPPED, COLLECTED] = [0, 1, 2] as const;
const OPENING = [Tag.FRESH, Tag.CONNECTING];
const JOINED = [Tag.HERO, Tag.LIFE, Tag.INVENTORY, Tag.MOB, Tag.HEALTH, Tag.READY];

const characterOf = (seat: number) => `character-${seat}`;
const lootOf = (seat: number) => `item-${seat}`;

const freshView = (seat: number) => ({
  character: {
    characterId: characterOf(seat), position: { lat: 0, lng: 0 }, health: 90, maxHealth: 100, combatState: null,
    level: LEVEL, gold: GOLD,
  },
  mob: {
    mobId: MOB, species: "phase_skitterer", level: LEVEL, health: 1, maxHealth: MOB_HEALTH, combatState: null,
    position: { lat: 0, lng: 0.0002 }, inView: true, removalReason: null,
  },
  stun: null, kill: null, riftMotes: [],
  inventory: { riftMotes: 0, bolas: BOLAS, revision: 1, synced: true, error: null },
  view: { synced: true, resyncReason: null, epoch: 1, revision: 1, catalogHash: "c", catalogMatched: true, undecoded: [] },
}) as unknown as Snapshot;

const stun = (view: Snapshot, expiresAtMs: number) =>
  void (view.stun = { effectId: "e", sourceId: "bolas", startedAtMs: 0, expiresAtMs });
const kill = (view: Snapshot, seat: number) => {
  view.stun = null;
  view.kill = { mobId: MOB, attackerId: characterOf(seat), eventId: "k" };
  view.mob!.health = 0;
  // Everyone in range sees the drop, whoever owns it.
  view.riftMotes = [{
    worldItemId: lootOf(seat), quantity: QUANTITY, position: null, expiresAtMs: null, droppedByCharacterId: characterOf(seat),
  }];
};
const respawn = (view: Snapshot) => void (view.mob!.health = MOB_HEALTH);

type Command = (payload: Record<string, string>) => { result: object; happen: () => void };

function setup() {
  const views = [freshView(NATIVE), freshView(WEB)];
  const notices: Notice[][] = [[], []];
  const deliver: ((event: any) => void)[] = [];
  const cut: ((error: Error) => void)[] = [];
  const present = [true, true];
  const wins: (0 | 1 | 2)[] = [NO_WIN, NO_WIN];
  /** Replaces the usual server for one seat's next command. */
  const scripted: (Command | undefined)[] = [];

  const push = (seat: number, change: (view: Snapshot) => void = () => {}) => {
    change(views[seat]);
    deliver[seat]?.({ topic: "t", event: "state_update", payload: {} });
  };
  const pushBoth = (change: (view: Snapshot) => void) => views.forEach((_, seat) => push(seat, change));

  const commands = (seat: number): Record<string, Command> => ({
    "combat.throw_bolas": ({ mob_id }) => ({
      result: { result_type: "combat.bolas.thrown", mob_id, immobilize_duration_ms: STUN_MS, resisted: false },
      happen: () => {
        push(seat, (view) => void (view.inventory.bolas = view.inventory.bolas! - 1));
        const deadline = Date.now() + STUN_MS;
        pushBoth((view) => stun(view, deadline));
      },
    }),
    "combat.attack_mob": ({ mob_id }) => ({
      result: { result_type: "combat.mob.attacked", mob_id, requested_mob_id: mob_id, killed: true },
      happen: () => pushBoth((view) => kill(view, seat)),
    }),
    "inventory.pickup_world_item": ({ world_item_id }) => ({
      result: {
        result_type: "inventory.world_item.picked_up", character_id: characterOf(seat), item_id: "rift_mote",
        quantity: QUANTITY, remaining_quantity: 0, world_item_id,
      },
      happen: () => {
        views[seat].inventory.riftMotes = QUANTITY;
        pushBoth((view) => void (view.riftMotes = []));
      },
    }),
  });

  const encounters = views.map((_, seat) => {
    const pool = {
      open: async () => ({
        token: "seeded-guest-token", character: { id: characterOf(seat) }, mob: { id: MOB },
        lootState: async () => ({ kills: 0, ground: 0, bag: 0 }),
        close: async () => {},
      }),
      close: async () => {},
    };
    const parts = {
      connect: async (_world: unknown, onEvent: (event: any) => void, onLost: (error: Error) => void) => {
        deliver[seat] = onEvent;
        cut[seat] = onLost;
        push(seat);
        return {
          async send(name: string, payload: Record<string, string>) {
            const command = scripted[seat] ?? commands(seat)[name];
            scripted[seat] = undefined;
            const { result, happen } = command(payload);
            setTimeout(happen);
            return { ack: { status: "accepted", result } };
          },
          close: async () => {},
        };
      },
      project: () => ({ receive() {}, snapshot: () => structuredClone(views[seat]) }),
    };
    const duo: DuoView = {
      hero: () => (present[1 - seat] ? PAIRED : WAITING)[seat],
      partnerWin: () => wins[1 - seat],
    };
    return new Encounter(pool as any, {} as FractaraCatalog, (notice) => notices[seat].push(notice), parts as any, duo);
  });

  const take = (seat: number) => notices[seat].splice(0);
  return {
    encounters, views, cut, scripted, push, pushBoth, take, tags: (seat: number) => take(seat).map(({ tag }) => tag),
    /** Starts both seats and forgets what that sent. */
    async join() {
      await Promise.all(encounters.map((encounter) => encounter.start()));
      views.forEach((_, seat) => take(seat));
    },
    win(seat: number, stage: 0 | 1 | 2) {
      wins[seat] = stage;
      encounters[1 - seat].refreshPartner();
    },
    presence(seat: number, online: boolean) {
      present[seat] = online;
      encounters[1 - seat].refreshPartner();
    },
  };
}

const partnerWin = (value: number) => ({ tag: Tag.PARTNER_WIN, value, aux: 0 });
const LOST = { tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 };
const DEAD = { tag: Tag.HEALTH, value: 0, aux: MOB_HEALTH };

test("each player is told their own handle and the same mob", async () => {
  const { encounters, take } = setup();
  await Promise.all(encounters.map((encounter) => encounter.start()));
  for (const seat of [NATIVE, WEB]) {
    const facts = take(seat);
    expect(facts.map(({ tag }) => tag)).toEqual([...OPENING, ...JOINED]);
    expect(facts).toContainEqual({ tag: Tag.HERO, value: PAIRED[seat], aux: LEVEL });
    expect(facts).toContainEqual({ tag: Tag.MOB, value: MOB_HANDLE, aux: LEVEL });
  }
});

test("a teammate's presence changes the hero once, and only while online", async () => {
  const { encounters, cut, presence, join, take, tags } = setup();
  // Nothing has started, so there is no one to tell.
  presence(WEB, false);
  expect(take(NATIVE)).toEqual([]);
  presence(WEB, true);
  await join();

  presence(WEB, false);
  presence(WEB, false);
  expect(take(NATIVE)).toEqual([{ tag: Tag.HERO, value: WAITING[NATIVE], aux: LEVEL }]);
  expect(take(WEB)).toEqual([]);

  cut[NATIVE](new Error("gateway closed the socket (1006)"));
  presence(WEB, true);
  expect(take(NATIVE)).toEqual([LOST]);
  await encounters[NATIVE].act(RECONNECT, 0, 1);
  expect(take(NATIVE)).toContainEqual({ tag: Tag.HERO, value: PAIRED[NATIVE], aux: LEVEL });

  await encounters[NATIVE].close();
  presence(WEB, false);
  expect(tags(NATIVE)).toEqual([]);
});

test("one player stuns, the other kills, and only the killer learns about the loot", async () => {
  const { encounters, join, win, take } = setup();
  await join();

  await encounters[NATIVE].act(THROW, MOB_HANDLE, 1);
  const thrower = take(NATIVE);
  expect(thrower.map(({ tag }) => tag)).toEqual([Tag.INVENTORY, Tag.STUNNED]);
  expect(thrower[0].value).toBe(BOLAS - 1);
  // The teammate sees the same stun, and keeps their own Bolas.
  const watcher = take(WEB);
  expect(watcher).toMatchObject([{ tag: Tag.STUNNED, value: MOB_HANDLE, expiresAtMs: thrower[1].expiresAtMs }]);

  await encounters[WEB].act(ATTACK, MOB_HANDLE, 1);
  win(WEB, DROPPED);
  expect(take(WEB)).toEqual([DEAD, { tag: Tag.DROP, value: LOOT_HANDLE, aux: QUANTITY }]);
  expect(take(NATIVE)).toEqual([DEAD, partnerWin(DROPPED)]);
  expect((await encounters[NATIVE].inspect()).ids.loot).toBeNull();

  // The loot handle means nothing to the player who did not earn it.
  await encounters[NATIVE].act(PICKUP, LOOT_HANDLE, 2);
  expect(take(NATIVE)).toEqual([{ tag: Tag.REJECT, value: Code.TARGET, aux: 0 }]);

  await encounters[WEB].act(PICKUP, LOOT_HANDLE, 2);
  win(WEB, COLLECTED);
  win(WEB, COLLECTED);
  expect(take(WEB)).toEqual([{ tag: Tag.BAG, value: QUANTITY, aux: 0 }]);
  expect(take(NATIVE)).toEqual([partnerWin(COLLECTED)]);
});

test("the teammate's facts carry no quantity or id of their loot", () => {
  const view = freshView(NATIVE);
  kill(view, WEB);
  const duo: DuoView = { hero: () => PAIRED[NATIVE], partnerWin: () => DROPPED };
  const facts = factsOf(view, 0, duo);
  expect(facts.slice(-2)).toEqual([{ tag: Tag.DROP, value: 0, aux: 0 }, partnerWin(DROPPED)]);
  expect(facts.flatMap(({ value, aux }) => [value, aux])).not.toContain(QUANTITY);
  expect(JSON.stringify(facts)).not.toContain(lootOf(WEB));
  // A player's own drop or bag outranks anything the teammate did.
  const own = freshView(NATIVE);
  kill(own, NATIVE);
  expect(factsOf(own, 0, duo).at(-1)!.tag).toBe(Tag.DROP);
  own.riftMotes = [];
  own.inventory.riftMotes = QUANTITY;
  expect(factsOf(own, 0, duo).at(-1)!.tag).toBe(Tag.BAG);
});

test("a player who joins after the teammate's win never sees a respawned mob", async () => {
  for (const change of [respawn, (view: Snapshot) => void (view.mob = null)]) {
    const { encounters, views, win, take } = setup();
    kill(views[NATIVE], WEB);
    // A new session has no memory of the kill itself.
    views[NATIVE].kill = null;
    change(views[NATIVE]);
    win(WEB, COLLECTED);
    await encounters[NATIVE].start();
    const facts = take(NATIVE);
    expect(facts.map(({ tag }) => tag)).toEqual([...OPENING, ...JOINED, Tag.PARTNER_WIN]);
    expect(facts).toContainEqual({ tag: Tag.MOB, value: 0, aux: 0 });
    expect(facts.find(({ tag }) => tag === Tag.HEALTH)!.value).toBe(0);
    expect(facts.at(-1)).toEqual(partnerWin(COLLECTED));

    await encounters[NATIVE].act(THROW, MOB_HANDLE, 1);
    expect(take(NATIVE)).toEqual([{ tag: Tag.REJECT, value: Code.TARGET, aux: 0 }]);
    // Each reconnect says it again.
    await encounters[NATIVE].act(RECONNECT, 0, 2);
    expect(take(NATIVE).at(-1)).toEqual(partnerWin(COLLECTED));
  }
});

test("a win reported while the teammate is still joining settles that join", async () => {
  const { encounters, views, win, take } = setup();
  views[NATIVE].mob = null;
  const joining = encounters[NATIVE].start();
  await Bun.sleep(0);
  expect((await encounters[NATIVE].inspect()).connections).toBe(0);
  win(WEB, DROPPED);
  await joining;
  expect(take(NATIVE).at(-1)).toEqual(partnerWin(DROPPED));
});

test("a stun shown only after a reconnect is still published", async () => {
  const { encounters, push, join, take } = setup();
  await join();
  await encounters[WEB].act(RECONNECT, 0, 1);
  expect(take(WEB).map(({ tag }) => tag)).toEqual([Tag.CONNECTING, ...JOINED]);
  const expiresAtMs = Date.now() + STUN_MS;
  push(WEB, (view) => stun(view, expiresAtMs));
  expect(take(WEB)).toMatchObject([{ tag: Tag.STUNNED, value: MOB_HANDLE, expiresAtMs }]);
});

test("a refresh waits for the request being judged", async () => {
  const { encounters, scripted, pushBoth, presence, join, take } = setup();
  await join();
  const deadline = Date.now() + STUN_MS;
  scripted[NATIVE] = ({ mob_id }) => ({
    result: { result_type: "combat.bolas.thrown", mob_id, resisted: false },
    happen: () => {
      presence(WEB, false);
      expect(take(NATIVE)).toEqual([]);
      pushBoth((view) => stun(view, deadline));
    },
  });
  await encounters[NATIVE].act(THROW, MOB_HANDLE, 1);
  expect(take(NATIVE)).toMatchObject([{ tag: Tag.HERO, value: WAITING[NATIVE] }, { tag: Tag.STUNNED, expiresAtMs: deadline }]);
});

test("an accepted throw is answered by the teammate's longer stun or their kill", async () => {
  const thrown = (happen: () => void): Command => ({ mob_id }) => ({
    result: { result_type: "combat.bolas.thrown", mob_id, resisted: false }, happen,
  });
  const longer = setup();
  await longer.join();
  longer.pushBoth((view) => stun(view, Date.now() + STUN_MS));
  longer.scripted[NATIVE] = thrown(() => {});
  await longer.encounters[NATIVE].act(THROW, MOB_HANDLE, 1);

  const killed = setup();
  await killed.join();
  killed.scripted[NATIVE] = thrown(() => killed.pushBoth((view) => kill(view, WEB)));
  await killed.encounters[NATIVE].act(THROW, MOB_HANDLE, 1);
  expect(killed.take(NATIVE)).toEqual([DEAD]);

  for (const { encounters } of [longer, killed]) {
    const { online, requests } = await encounters[NATIVE].inspect();
    expect(online).toBe(true);
    expect(requests).toMatchObject([{ command: "throw", status: "accepted" }]);
  }
});

test("a reset clears the teammate's win", async () => {
  const { encounters, views, push, win, join, take, tags } = setup();
  await join();
  push(NATIVE, (view) => kill(view, WEB));
  win(WEB, DROPPED);
  take(NATIVE);
  win(WEB, NO_WIN);
  expect(take(NATIVE)).toEqual([]);
  views[NATIVE] = freshView(NATIVE);
  await encounters[NATIVE].act(RESET, 0, 1);
  expect(tags(NATIVE)).toEqual([...OPENING, ...JOINED]);
  // The same stage in the new hunt is news again.
  push(NATIVE, (view) => kill(view, WEB));
  win(WEB, DROPPED);
  expect(take(NATIVE)).toEqual([DEAD, partnerWin(DROPPED)]);
});

test("a branch continues a checkpoint's history without touching the original", async () => {
  const original = setup();
  await original.join();
  await original.encounters[NATIVE].act(THROW, MOB_HANDLE, 1);
  await original.encounters[NATIVE].act(RECONNECT, 0, 4);
  const saved = original.encounters[NATIVE].checkpoint();
  expect(saved).toMatchObject({ connections: 2, lastSerial: 4, requests: [{ serial: 1 }, { serial: 4 }] });
  const prefix = structuredClone(saved);

  const branch = setup();
  const [seat] = branch.encounters;
  await seat.start(prefix);
  expect(seat.checkpoint()).toEqual(saved);
  branch.take(NATIVE);
  // Serials from the prefix were already handled.
  await seat.act(ATTACK, MOB_HANDLE, 4);
  expect(branch.take(NATIVE)).toEqual([]);
  await seat.act(ATTACK, MOB_HANDLE, 5);
  await seat.act(RECONNECT, 0, 6);
  expect(seat.checkpoint()).toMatchObject({ connections: 3, lastSerial: 6 });
  expect(seat.checkpoint().requests.map(({ serial }) => serial)).toEqual([1, 4, 5, 6]);

  seat.checkpoint().requests[0].status = "failed";
  expect(seat.checkpoint().requests[0].status).toBe("accepted");
  expect(prefix).toEqual(saved);
  expect(original.encounters[NATIVE].checkpoint()).toEqual(saved);
});

test("a checkpoint is refused before joining, during a request, offline and after close", async () => {
  const { encounters: [encounter], cut, join } = setup();
  const refused = () => expect(() => encounter.checkpoint()).toThrow("idle, online");
  refused();
  const joining = join();
  refused();
  await joining;
  encounter.checkpoint();
  const throwing = encounter.act(THROW, MOB_HANDLE, 1);
  refused();
  await throwing;
  expect(encounter.checkpoint().requests).toMatchObject([{ serial: 1, status: "accepted" }]);
  cut[NATIVE](new Error("gateway closed the socket (1006)"));
  refused();
  await encounter.act(RECONNECT, 0, 2);
  encounter.checkpoint();
  await encounter.close();
  refused();
});

test("a branch that cannot join restores nothing", async () => {
  const { encounters: [encounter], cut, push } = setup();
  const prefix: EncounterCheckpoint = { requests: [], connections: 5, lastSerial: 9 };
  push(NATIVE, (view) => void (view.view.synced = false));
  const starting = encounter.start(prefix);
  await Bun.sleep(0);
  cut[NATIVE](new Error("gateway closed the socket (1006)"));
  await starting;
  expect(await encounter.inspect()).toMatchObject({ online: false, connections: 0, requests: [] });
});
