// Drives the adapter with a scripted gateway and view. The real server, wire
// frames and database are covered by the integration run.
import { expect, test } from "bun:test";
import { Code, Encounter, factsOf, remainingTicks, sanitize, Seat, Tag, type Notice } from "./encounter";
import type { FractaraCatalog, Snapshot } from "./projection";

const HERO = "character-1";
const MOB = "geomob|14ae73ebc55ceca3";
const LOOT = "item-1";
const TOKEN = "seeded-guest-token-0123456789-abcdefghijk";
const QUANTITY = 23;
const STUN_MS = 30_000;
/** Long enough to act before a stun runs out, short enough to wait for. */
const BRIEF_MS = 150;
const POLL_MS = 5;
const POLLS = 600;
const [THROW, ATTACK, PICKUP, RECONNECT, RESET] = [1, 2, 3, 4, 5];
const JOINED = [Tag.HERO, Tag.LIFE, Tag.INVENTORY, Tag.MOB, Tag.HEALTH, Tag.READY];

type Reply = { status?: string; result?: Record<string, unknown>; error?: { code: string } };

const freshView = () => ({
  character: { characterId: HERO, position: { lat: 0, lng: 0 }, health: 90, maxHealth: 100, combatState: null, level: 20, gold: 7 },
  mob: {
    mobId: MOB, species: "phase_skitterer", level: 20, health: 1, maxHealth: 236, combatState: null,
    position: { lat: 0, lng: 0.0002 }, inView: true, removalReason: null,
  },
  stun: null, kill: null, riftMotes: [],
  inventory: { riftMotes: 0, bolas: 3, revision: 1, synced: true },
  view: { synced: true, resyncReason: null, epoch: 1, revision: 1, catalogHash: "c", catalogMatched: true, undecoded: [] },
}) as unknown as Snapshot;

const stun = (view: Snapshot, expiresAtMs = Date.now() + STUN_MS) =>
  void (view.stun = { effectId: "e", sourceId: "bolas", startedAtMs: 0, expiresAtMs });
const drop = (view: Snapshot) => {
  view.kill = { mobId: MOB, attackerId: HERO, eventId: "k" };
  view.riftMotes = [{ worldItemId: LOOT, quantity: QUANTITY, position: null, expiresAtMs: null, droppedByCharacterId: HERO }];
};
const collect = (view: Snapshot) => {
  view.riftMotes = [];
  view.inventory.riftMotes = QUANTITY;
};

const thrown = { result_type: "combat.bolas.thrown", mob_id: MOB, immobilize_duration_ms: STUN_MS, resisted: false };
const attacked = { result_type: "combat.mob.attacked", mob_id: MOB, requested_mob_id: MOB, killed: true };
const picked = {
  result_type: "inventory.world_item.picked_up", character_id: HERO, item_id: "rift_mote", quantity: QUANTITY,
  remaining_quantity: 0, world_item_id: LOOT,
};

/** `views` holds what each connection shows. Commands answer from `replies` in order. */
function setup({ views = [freshView()], openFails = false, catalogFails = false } = {}) {
  const notices: Notice[] = [];
  const sent: [string, unknown][] = [];
  const replies: { reply: Reply | Error | Promise<Reply>; then?: (view: Snapshot) => void }[] = [];
  /** Ends the transport of each connection made so far. */
  const cut: ((error: Error) => void)[] = [];
  let connects = 0;
  let opened = 0;
  let closed = 0;
  let view = views[0];
  let deliver: (event: any) => void = () => {};
  const push = (change: (view: Snapshot) => void = () => {}, event = "state_update") => {
    change(view);
    deliver({ topic: "t", event, payload: {} });
  };
  const pool = {
    async open() {
      opened++;
      if (openFails) throw new Error(`Refused postgres://postgres:pw@127.0.0.1:5432/x with ${TOKEN}`);
      return {
        url: "http://127.0.0.1:1", origin: "http://127.0.0.1:1", token: TOKEN,
        character: { id: HERO }, mob: { id: MOB },
        lootState: async () => ({ kills: 0, ground: 0, bag: 0 }),
        close: async () => void closed++,
      };
    },
    close: async () => {},
  };
  const parts = {
    connect: async (_world: unknown, onEvent: typeof deliver, onLost: (error: Error) => void) => {
      view = views[Math.min(connects++, views.length - 1)];
      deliver = onEvent;
      cut.push(onLost);
      push();
      return {
        async send(name: string, payload: unknown) {
          sent.push([name, payload]);
          const { reply, then } = replies.shift()!;
          if (reply instanceof Error) throw reply;
          const answer = await reply;
          if (then) setTimeout(() => push(then));
          return { ack: { status: "accepted", ...answer } };
        },
        close: async () => {},
      };
    },
    project: () => ({
      receive() {
        if (catalogFails) throw new Error("AOI catalog mismatch");
      },
      snapshot: () => structuredClone(view),
    }),
  };
  const encounter = new Encounter(pool as any, {} as FractaraCatalog, (notice) => notices.push(notice), parts as any);
  const take = () => notices.splice(0);
  /** Waits for the next notices, or returns none after a few seconds. */
  const next = async () => {
    for (let poll = 0; poll < POLLS && !notices.length; poll++) await Bun.sleep(POLL_MS);
    return take();
  };
  return {
    encounter, sent, replies, cut, push, take, next, tags: () => take().map(({ tag }) => tag),
    opened: () => opened, closed: () => closed,
  };
}

const STUN_OVER = { tag: Tag.STUNNED, value: 2, aux: 0 };
const LOST = { tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 };

test("start opens a world and sends its facts once", async () => {
  const { encounter, take, push, tags } = setup();
  expect(await encounter.inspect()).toMatchObject({ stored: null, online: false, connections: 0 });
  await encounter.start();
  expect(take()).toEqual([
    { tag: Tag.FRESH, value: 0, aux: 0 },
    { tag: Tag.CONNECTING, value: 0, aux: 0 },
    { tag: Tag.HERO, value: 1, aux: 20 },
    { tag: Tag.LIFE, value: 90, aux: 100 },
    { tag: Tag.INVENTORY, value: 3, aux: 7 },
    { tag: Tag.MOB, value: 2, aux: 20 },
    { tag: Tag.HEALTH, value: 1, aux: 236 },
    { tag: Tag.READY, value: 22, aux: 0 },
  ]);
  push();
  push((view) => void (view.character.position = { lat: 1, lng: 1 }));
  expect(tags()).toEqual([]);
  push((view) => void (view.character.health = 80));
  expect(take()).toEqual([{ tag: Tag.LIFE, value: 80, aux: 100 }]);
});

test("throw, attack and pickup publish only confirmed results", async () => {
  const { encounter, sent, replies, take } = setup();
  await encounter.start();
  take();

  replies.push({ reply: { result: thrown }, then: (view) => (stun(view), void (view.inventory.bolas = 2)) });
  await encounter.act(THROW, 2, 1);
  const [inventory, stunned, ...rest] = take();
  expect(inventory).toEqual({ tag: Tag.INVENTORY, value: 2, aux: 7 });
  expect(stunned).toMatchObject({ tag: Tag.STUNNED, value: 2 });
  expect(stunned.aux).toBeWithin(1_700, 1_801);
  expect(rest).toEqual([]);

  replies.push({ reply: { result: attacked }, then: drop });
  await encounter.act(ATTACK, 2, 2);
  expect(take()).toEqual([
    { tag: Tag.HEALTH, value: 0, aux: 236 },
    { tag: Tag.DROP, value: 3, aux: QUANTITY },
  ]);
  expect((await encounter.inspect()).ids).toEqual({ hero: HERO, mob: MOB, loot: LOOT });

  replies.push({ reply: { result: picked }, then: collect });
  await encounter.act(PICKUP, 3, 3);
  await encounter.act(PICKUP, 3, 3);
  expect(take()).toEqual([{ tag: Tag.BAG, value: QUANTITY, aux: 0 }]);
  expect(sent).toEqual([
    ["combat.throw_bolas", { mob_id: MOB }],
    ["combat.attack_mob", { mob_id: MOB }],
    ["inventory.pickup_world_item", { world_item_id: LOOT }],
  ]);
  const { requests, error } = await encounter.inspect();
  expect(error).toBeNull();
  expect(requests).toEqual([
    { serial: 1, command: "throw", selectedId: MOB, sentId: MOB, serverId: MOB, status: "accepted", stunMs: STUN_MS },
    { serial: 2, command: "attack", selectedId: MOB, sentId: MOB, serverId: MOB, status: "accepted", killed: true, quantity: QUANTITY },
    { serial: 3, command: "pickup", selectedId: LOOT, sentId: LOOT, serverId: LOOT, status: "accepted", quantity: QUANTITY },
  ]);
});

test("a stun that the server ends early is cleared", async () => {
  const { encounter, push, take } = setup();
  await encounter.start();
  push((view) => stun(view));
  take();
  push((view) => void (view.stun = null));
  expect(take()).toEqual([STUN_OVER]);
});

test("a stun ends on the clock once, whether or not the server says so", async () => {
  const { encounter, push, take, next } = setup();
  await encounter.start();
  take();
  const expiresAtMs = Date.now() + BRIEF_MS;
  push((view) => stun(view, expiresAtMs));
  const [shown, ...rest] = take();
  expect(shown).toMatchObject({ tag: Tag.STUNNED, value: 2, expiresAtMs });
  expect(shown.aux).toBeWithin(1, remainingTicks(BRIEF_MS, 0) + 1);
  expect(rest).toEqual([]);

  // Strict: the end carries no deadline.
  expect(await next()).toStrictEqual([STUN_OVER]);
  expect(Date.now()).toBeGreaterThanOrEqual(expiresAtMs);
  push();
  push((view) => void (view.stun = null));
  expect(take()).toEqual([]);
  await encounter.close();
});

test("a refreshed stun ends at its new deadline only", async () => {
  const { encounter, push, take, next } = setup();
  await encounter.start();
  const first = Date.now() + BRIEF_MS;
  const second = first + BRIEF_MS;
  push((view) => stun(view, first));
  push((view) => stun(view, second));
  expect(take().slice(-2)).toMatchObject([{ expiresAtMs: first }, { expiresAtMs: second }]);
  expect(await next()).toEqual([STUN_OVER]);
  expect(Date.now()).toBeGreaterThanOrEqual(second);
  await encounter.close();
});

test("nothing announces a stun's end after a loss, kill, early end, reset or close", async () => {
  type World = ReturnType<typeof setup>;
  const endings: [(world: World) => unknown, number[]][] = [
    [({ cut }) => cut[0](new Error("gateway closed the socket (1006)")), [Tag.OFFLINE]],
    [({ push }) => push(drop), [Tag.HEALTH, Tag.DROP]],
    [({ push }) => push((view) => void (view.stun = null)), [Tag.STUNNED]],
    [({ encounter }) => encounter.act(RESET, 0, 1), [Tag.FRESH, Tag.CONNECTING, ...JOINED]],
    [({ encounter }) => encounter.close(), []],
  ];
  await Promise.all(endings.map(async ([end, expected]) => {
    const world = setup({ views: [freshView(), freshView()] });
    await world.encounter.start();
    world.push((view) => stun(view, Date.now() + BRIEF_MS));
    world.take();
    await end(world);
    await Bun.sleep(2 * BRIEF_MS);
    expect(world.tags()).toEqual(expected);
    await world.encounter.close();
  }));
});

test("a stun can run out while an attack is being judged", async () => {
  const { encounter, replies, push, take, next } = setup();
  await encounter.start();
  push((view) => stun(view, Date.now() + BRIEF_MS));
  take();
  const { promise, resolve } = Promise.withResolvers<Reply>();
  replies.push({ reply: promise, then: drop });
  const attack = encounter.act(ATTACK, 2, 1);
  expect(await next()).toEqual([STUN_OVER]);
  resolve({ result: attacked });
  await attack;
  expect(take().map(({ tag }) => tag)).toEqual([Tag.HEALTH, Tag.DROP]);
});

test("reconnecting does not revive a stun that ran out", async () => {
  const over = freshView();
  stun(over, Date.now() - 1);
  const { encounter, push, take, tags } = setup({ views: [freshView(), over, over] });
  await encounter.start();
  push((view) => stun(view));
  take();
  await encounter.act(RECONNECT, 0, 1);
  expect(take().at(-1)).toEqual(STUN_OVER);
  await encounter.act(RECONNECT, 0, 2);
  expect(tags()).toEqual([Tag.CONNECTING, ...JOINED]);
});

test("refusals keep the session and never resend", async () => {
  const { encounter, sent, replies, take } = setup();
  await encounter.start();
  take();
  const rejectedWith = (code: number) => expect(take()).toEqual([{ tag: Tag.REJECT, value: code, aux: 0 }]);

  await encounter.act(9, 2, 1);
  rejectedWith(Code.INVALID);
  await encounter.act(THROW, 1, 2);
  rejectedWith(Code.TARGET);
  await encounter.act(PICKUP, 3, 3);
  rejectedWith(Code.TARGET);
  expect(sent).toHaveLength(0);

  replies.push({ reply: { status: "rejected", error: { code: "combat.out_of_range" } } });
  await encounter.act(ATTACK, 2, 4);
  rejectedWith(Code.REFUSED);
  replies.push({ reply: { result: { ...thrown, resisted: true } } });
  await encounter.act(THROW, 2, 5);
  rejectedWith(Code.RESISTED);
  replies.push({ reply: { result: { ...attacked, killed: false } } });
  await encounter.act(ATTACK, 2, 6);
  rejectedWith(Code.SURVIVED);

  expect(sent).toHaveLength(3);
  const { requests, online } = await encounter.inspect();
  expect(online).toBe(true);
  expect(requests.map(({ status }) => status)).toEqual(Array(6).fill("rejected"));
  expect(requests[3].error).toContain("combat.out_of_range");
});

test("a mismatched reply or a lost socket goes offline until a reconnect", async () => {
  const { encounter, sent, replies, take, tags } = setup();
  await encounter.start();
  take();
  replies.push({ reply: { result: { ...attacked, mob_id: "geomob|other" } } });
  await encounter.act(ATTACK, 2, 1);
  expect(take()).toEqual([{ tag: Tag.OFFLINE, value: Code.MISMATCH, aux: 0 }]);
  await encounter.act(ATTACK, 2, 2);
  expect(take()).toEqual([{ tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 }]);
  expect(sent).toHaveLength(1);

  await encounter.act(RECONNECT, 0, 3);
  expect(tags()).toEqual([Tag.CONNECTING, ...JOINED]);
  replies.push({ reply: new Error("gateway closed the socket (1006)") });
  await encounter.act(ATTACK, 2, 4);
  expect(take()).toEqual([{ tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 }]);
  const { requests } = await encounter.inspect();
  expect(requests[0]).toMatchObject({ selectedId: MOB, sentId: MOB, serverId: "geomob|other", status: "failed" });
  expect(requests.map(({ status }) => status)).toEqual(["failed", "failed", "accepted", "failed"]);
});

test("a channel that ends while idle is reported once", async () => {
  const { encounter, push, take } = setup();
  await encounter.start();
  take();
  push(undefined, "phx_error");
  push((view) => void (view.character.health = 1));
  expect(take()).toEqual([{ tag: Tag.OFFLINE, value: Code.CONNECTION, aux: 0 }]);
  expect(await encounter.inspect()).toMatchObject({ online: false, error: "The gateway ended a channel" });
});

test("a transport lost while idle goes offline once until a reconnect", async () => {
  const { encounter, sent, cut, push, take, tags } = setup();
  await encounter.start();
  take();
  cut[0](new Error(`gateway closed the socket (1000, ${TOKEN})`));
  cut[0](new Error("again"));
  push((view) => void (view.character.health = 80));
  expect(take()).toEqual([LOST]);
  expect(await encounter.inspect()).toMatchObject({ online: false, error: "gateway closed the socket (1000, [redacted])" });
  await encounter.act(ATTACK, 2, 1);
  expect(take()).toEqual([LOST]);
  expect(sent).toHaveLength(0);

  await encounter.act(RECONNECT, 0, 2);
  expect(tags()).toEqual([Tag.CONNECTING, ...JOINED]);
  // The old transport no longer matters.
  cut[0](new Error("late"));
  expect(take()).toEqual([]);
  expect(await encounter.inspect()).toMatchObject({ online: true, error: null });
});

test("a transport lost during a request never leaves the session online", async () => {
  const { encounter, replies, cut, take } = setup();
  await encounter.start();
  take();
  // The refusal arrives first, so both facts are true.
  const refusal = Promise.withResolvers<Reply>();
  replies.push({ reply: refusal.promise });
  const refused = encounter.act(ATTACK, 2, 1);
  refusal.resolve({ status: "rejected", error: { code: "combat.out_of_range" } });
  cut[0](new Error("gateway closed the socket (1006)"));
  expect((await encounter.inspect()).online).toBe(false);
  await refused;
  expect(take()).toEqual([{ tag: Tag.REJECT, value: Code.REFUSED, aux: 0 }, LOST]);

  await encounter.act(RECONNECT, 0, 2);
  take();
  // Accepted, but the connection dies before the stun is shown.
  replies.push({ reply: { result: thrown }, then: () => cut[1](new Error("gateway closed the socket (1006)")) });
  await encounter.act(THROW, 2, 3);
  expect(take()).toEqual([LOST]);
  const { requests, online } = await encounter.inspect();
  expect(online).toBe(false);
  expect(requests.map(({ status }) => status)).toEqual(["rejected", "accepted", "failed"]);
  expect(requests[0].error).toContain("combat.out_of_range");
});

test("loot that leaves the ground is cleared, not collected", async () => {
  const { encounter, sent, push, take } = setup();
  await encounter.start();
  push(drop);
  take();
  // A view waiting for a resync proves nothing about the ground.
  push((view) => {
    view.riftMotes = [];
    view.view.synced = false;
  });
  expect(take()).toEqual([]);
  push((view) => void (view.view.synced = true));
  push();
  expect(take()).toEqual([{ tag: Tag.DROP, value: 0, aux: 0 }]);
  await encounter.act(PICKUP, 3, 1);
  expect(take()).toEqual([{ tag: Tag.REJECT, value: Code.TARGET, aux: 0 }]);
  expect(sent).toHaveLength(0);
});

test("request history keeps the latest records and no unbounded server text", async () => {
  const { encounter, replies, take } = setup();
  await encounter.start();
  const total = 40;
  for (let serial = 1; serial < total; serial++) await encounter.act(9, 0, serial);
  replies.push({ reply: { result: { ...attacked, mob_id: "x".repeat(1_000) } } });
  await encounter.act(ATTACK, 2, total);
  take();
  const { requests } = await encounter.inspect();
  expect(requests.map(({ serial }) => serial)).toEqual(Array.from({ length: 32 }, (_, index) => total - 31 + index));
  expect(requests.at(-1)).toMatchObject({ sentId: MOB, serverId: null, status: "failed" });
  // A forgotten serial still counts as handled.
  await encounter.act(RESET, 0, 1);
  expect(take()).toEqual([]);
});

test("reconnect restores each stage from the new session alone", async () => {
  const stunnedView = freshView();
  stun(stunnedView);
  const dropView = freshView();
  dropView.mob = null;
  drop(dropView);
  dropView.kill = null;
  const bagView = freshView();
  bagView.mob = null;
  collect(bagView);
  const { encounter, take, tags, closed } = setup({ views: [freshView(), stunnedView, freshView(), dropView, bagView] });
  await encounter.start();
  take();

  await encounter.act(RECONNECT, 0, 1);
  expect(tags()).toEqual([Tag.CONNECTING, ...JOINED, Tag.STUNNED]);
  await encounter.act(RECONNECT, 0, 2);
  expect(take().at(-1)).toEqual({ tag: Tag.STUNNED, value: 2, aux: 0 });
  await encounter.act(RECONNECT, 0, 3);
  expect(take().slice(-5)).toEqual([
    { tag: Tag.INVENTORY, value: 3, aux: 7 },
    { tag: Tag.MOB, value: 0, aux: 0 },
    { tag: Tag.HEALTH, value: 0, aux: 0 },
    { tag: Tag.READY, value: 0, aux: 0 },
    { tag: Tag.DROP, value: 3, aux: QUANTITY },
  ]);
  await encounter.act(RECONNECT, 0, 4);
  expect(take().at(-1)).toEqual({ tag: Tag.BAG, value: QUANTITY, aux: 0 });
  expect(closed()).toBe(0);
  expect(await encounter.inspect()).toMatchObject({ connections: 5, stored: { bag: 0, ground: 0, kills: 0 } });
});

test("reset replaces the world and keeps serials rising", async () => {
  const { encounter, tags, closed } = setup();
  await encounter.start();
  tags();
  await encounter.act(RESET, 0, 5);
  expect(tags()).toEqual([Tag.FRESH, Tag.CONNECTING, ...JOINED]);
  await encounter.act(RECONNECT, 0, 4);
  expect(tags()).toEqual([]);
  expect(closed()).toBe(1);
  await encounter.close();
  await encounter.act(RESET, 0, 6);
  expect(tags()).toEqual([]);
  expect(closed()).toBe(2);
});

test("a world that cannot open reports a code and a safe message", async () => {
  const { encounter, take } = setup({ openFails: true });
  await encounter.start();
  expect(take().at(-1)).toEqual({ tag: Tag.OFFLINE, value: Code.WORLD, aux: 0 });
  await encounter.act(RECONNECT, 0, 1);
  expect(take().map(({ tag }) => tag)).toEqual([Tag.FRESH, Tag.CONNECTING, Tag.OFFLINE]);
  const { error, stored } = await encounter.inspect();
  expect(error).toBe("Refused [address] with [redacted]");
  expect(stored).toBeNull();
});

/** A started seat whose pool is ready only once `ready` is called. */
function waitingSeat(options = {}) {
  const world = setup(options);
  const pool = Promise.withResolvers<void>();
  const stopping = new AbortController();
  const seat = new Seat(() => pool.promise.then(() => world.encounter), stopping.signal);
  return { ...world, seat, started: seat.start(), ready: pool.resolve, fail: pool.reject, stop: () => stopping.abort() };
}

test("a reset that comes before the pool opens the only world", async () => {
  const { seat, ready, tags, opened, closed } = waitingSeat();
  const reset = seat.act(RESET, 0, 7);
  expect(await seat.inspect()).toBeNull();
  ready();
  await reset;
  expect(tags()).toEqual([Tag.FRESH, Tag.CONNECTING, ...JOINED]);
  expect([opened(), closed()]).toEqual([1, 0]);
  const { requests, connections } = (await seat.inspect())!;
  expect(requests).toMatchObject([{ serial: 7, command: "reset", status: "accepted" }]);
  expect(connections).toBe(1);

  await seat.act(RESET, 0, 8);
  expect(tags()).toEqual([Tag.FRESH, Tag.CONNECTING, ...JOINED]);
  expect([opened(), closed()]).toEqual([2, 1]);
});

test("a reset that cannot open the first world is recorded as failed", async () => {
  const { seat, ready, tags, opened } = waitingSeat({ openFails: true });
  const reset = seat.act(RESET, 0, 7);
  ready();
  await reset;
  expect(tags()).toEqual([Tag.FRESH, Tag.CONNECTING, Tag.OFFLINE]);
  expect(opened()).toBe(1);
  const { requests } = (await seat.inspect())!;
  expect(requests).toMatchObject([{ serial: 7, status: "failed", error: "Refused [address] with [redacted]" }]);
});

test("other early actions, a second reset and a later reset still replace a world", async () => {
  const cases: [number[], string[]][] = [
    [[RECONNECT, RESET], ["accepted", "accepted"]],
    [[THROW, RESET], ["rejected", "accepted"]],
    [[RESET, RESET], ["accepted", "accepted"]],
  ];
  for (const [actions, statuses] of cases) {
    const { seat, ready, opened, closed } = waitingSeat();
    const done = actions.map((pending, index) => seat.act(pending, 0, index + 1));
    ready();
    await Promise.all(done);
    expect([opened(), closed()]).toEqual([2, 1]);
    expect((await seat.inspect())!.requests.map(({ status }) => status)).toEqual(statuses);
  }

  // The first world is still opening when this reset arrives.
  const { seat, ready, tags, opened, closed } = waitingSeat();
  ready();
  while (!opened()) await Promise.resolve();
  await seat.act(RESET, 0, 1);
  expect([opened(), closed()]).toEqual([2, 1]);
  const world = [Tag.FRESH, Tag.CONNECTING, ...JOINED];
  expect(tags()).toEqual([...world, ...world]);
});

test("a seat closed or stopped before the pool is ready opens nothing", async () => {
  type Waiting = ReturnType<typeof waitingSeat>;
  const endings: ((waiting: Waiting) => unknown)[] = [({ seat }) => seat.close(), ({ stop }) => stop()];
  for (const end of endings) {
    const waiting = waitingSeat();
    const { seat, started, ready, tags, opened } = waiting;
    const reset = seat.act(RESET, 0, 1);
    const ended = end(waiting);
    ready();
    await Promise.all([started, reset, ended]);
    expect(tags()).toEqual([]);
    expect(opened()).toBe(0);
  }
});

test("a pool that fails is reported by the start, and the seat still closes", async () => {
  const { seat, started, fail, tags, opened } = waitingSeat();
  fail(new Error("no pool"));
  await expect(started).rejects.toThrow("no pool");
  await seat.act(RESET, 0, 1);
  await seat.close();
  expect(tags()).toEqual([]);
  expect(opened()).toBe(0);
});

test("a catalog for another build is refused without waiting", async () => {
  const { encounter, take } = setup({ catalogFails: true });
  await encounter.start();
  expect(take().at(-1)).toEqual({ tag: Tag.OFFLINE, value: Code.MISMATCH, aux: 0 });
});

test("facts ignore a respawned mob, someone else's drop and an unsynced bag", () => {
  const view = freshView();
  view.riftMotes = [{ worldItemId: "x", quantity: 5, position: null, expiresAtMs: null, droppedByCharacterId: "other" }];
  expect(factsOf(view).map(({ tag }) => tag)).toEqual([...JOINED, Tag.STUNNED, Tag.DROP]);
  expect(factsOf(view).at(-1)).toEqual({ tag: Tag.DROP, value: 0, aux: 0 });
  collect(view);
  view.mob!.health = 236;
  expect(factsOf(view)).toContainEqual({ tag: Tag.HEALTH, value: 0, aux: 236 });
  expect(factsOf(view).at(-1)).toEqual({ tag: Tag.BAG, value: QUANTITY, aux: 0 });
  view.inventory.synced = false;
  expect(factsOf(view).map(({ tag }) => tag)).toEqual(JOINED.filter((tag) => tag !== Tag.INVENTORY));
});

test("helpers", () => {
  expect(remainingTicks(1_000, 0)).toBe(60);
  expect(remainingTicks(1_001, 1_000)).toBe(1);
  expect(remainingTicks(0, 1_000)).toBe(0);
  expect(sanitize(new Error("a\n  b ws://127.0.0.1:9/x 127.0.0.1:80 short-token"), "short-token")).toBe("a b [address] [address] [redacted]");
  expect(sanitize("x ".repeat(500)).length).toBe(240);
});
