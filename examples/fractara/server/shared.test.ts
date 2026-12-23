// Offline checks of who owns and closes what. Fake hosts stand in for gateways
// and databases, so only a live run proves the copies themselves.
import { describe, expect, mock, test } from "bun:test";
import { settledCopy, shareWorld, type Host, type Image, type Proof } from "./shared";
import { managePool, type Character, type Mob } from "./world";

const place = { lat: 1, lng: 2, zone_id: "sf", cell_id: "1:2" };
const character = (id: string): Character => ({ ...place, id, username: id, level: 20 });
const mob: Mob = {
  id: "mob", lat: 1, lng: 2, species: "phase_skitterer", world_zone_id: "sf", cell_id: "1:2", health: 1, loot_item_id: "rift_mote",
};
const proofOf = (receipts = 0): Proof => ({
  phase: "dropped",
  seats: { native: { kills: 1, ground: 25, bag: 0, bolas: 2 }, web: { kills: 0, ground: 0, bag: 4, bolas: 3 } },
  kills: 1, owner: "native", receipts, digest: `digest-${receipts}`, stunUntil: 0, hp: 0,
});
const wanted = () => {};
const nothing = async () => {};

/** Hosts and images that log their closes. Tests replace single methods. */
function fakes() {
  const log: string[] = [];
  let hosts = 0;
  let images = 0;
  const image = (changes: Partial<Image> = {}): Image => {
    const name = `image ${++images}`;
    return {
      proof: proofOf(), tables: 3, rows: 40, atMs: 1_000,
      start: async () => host(),
      close: async () => void log.push(name),
      ...changes,
    };
  };
  const host = (changes: Partial<Host> = {}): Host => {
    const name = `host ${++hosts}`;
    return {
      url: `http://127.0.0.1:${hosts}`,
      logins: [{ token: "token-a", character: character("a") }, { token: "token-b", character: character("b") }],
      mob,
      loot: async id => {
        const { kills, ground, bag } = proofOf().seats[id === "a" ? "native" : "web"];
        return { kills, ground, bag };
      },
      proof: async () => proofOf(),
      capture: async () => image(),
      close: async () => void log.push(name),
      ...changes,
    };
  };
  return { log, host, image };
}

describe("seats", () => {
  test("share a server but not a login, character or loot", async () => {
    const { host } = fakes();
    const { seats } = shareWorld(host({ proof: async () => { throw Error("polled ledger"); } }), wanted);
    expect(seats.native).toMatchObject({ url: "http://127.0.0.1:1", origin: "http://127.0.0.1:1", token: "token-a" });
    expect(seats.web).toMatchObject({ url: "http://127.0.0.1:1", origin: "http://127.0.0.1:1", token: "token-b" });
    expect([seats.native.character.id, seats.web.character.id]).toEqual(["a", "b"]);
    expect(await seats.native.lootState()).toEqual({ kills: 1, ground: 25, bag: 0 });
    expect(await seats.web.lootState()).toEqual({ kills: 0, ground: 0, bag: 4 });
  });

  test("changing one seat's objects reaches neither the other seat nor the host", () => {
    const source = fakes().host();
    const { seats } = shareWorld(source, wanted);
    seats.native.mob.health = 0;
    seats.native.character.lat = 9;
    expect(seats.web.mob.health).toBe(1);
    expect(source.mob.health).toBe(1);
    expect(source.logins[0].character.lat).toBe(1);
  });

  test("closing both seats leaves the world running", async () => {
    const { log, host } = fakes();
    const world = shareWorld(host(), wanted);
    await Promise.all([world.seats.native.close(), world.seats.web.close()]);
    expect(log).toEqual([]);
    expect((await world.proof()).receipts).toBe(0);
  });
});

test("a checkpoint reports its copy, and every world and checkpoint has its own id", async () => {
  const { host } = fakes();
  const world = shareWorld(host(), wanted);
  const { id } = world;
  const checkpoint = await world.checkpoint();
  const branches = await Promise.all([checkpoint.fork(), checkpoint.fork()]);
  expect(checkpoint).toMatchObject({ proof: proofOf(), tables: 3, rows: 40, atMs: 1_000 });
  expect(world.id).toBe(id);
  const ids = [id, checkpoint.id, ...branches.map((branch) => branch.id)];
  expect(new Set(ids).size).toBe(4);
  expect(ids.join()).not.toContain("token");
});

describe("closing", () => {
  test("a world closes its branches, then their checkpoint, then itself, once", async () => {
    const { log, host } = fakes();
    const world = shareWorld(host(), wanted);
    const checkpoint = await world.checkpoint();
    const branch = await checkpoint.fork();
    await Promise.all([world.close(), world.close()]);
    await Promise.all([branch.close(), checkpoint.close()]);
    expect(log).toEqual(["host 2", "image 1", "host 1"]);
  });

  test("a branch or a checkpoint closes without touching the rest", async () => {
    const { log, host } = fakes();
    const world = shareWorld(host(), wanted);
    const checkpoint = await world.checkpoint();
    const [first, second] = [await checkpoint.fork(), await checkpoint.fork()];
    await first.close();
    expect(log).toEqual(["host 2"]);
    await second.proof();
    await checkpoint.close();
    expect(log).toEqual(["host 2", "host 3", "image 1"]);
    await world.proof();
    await expect(checkpoint.fork()).rejects.toThrow("checkpoint is closed");
    await (await world.checkpoint()).fork();
  });

  test("refuses new work at once", async () => {
    const { host } = fakes();
    const capture = mock(host().capture);
    const world = shareWorld(host({ capture }), wanted);
    const checkpoint = await world.checkpoint();
    const closing = world.close();
    await expect(world.proof()).rejects.toThrow("shared world is closed");
    await expect(world.seats.web.lootState()).rejects.toThrow("shared world is closed");
    await expect(world.checkpoint()).rejects.toThrow("shared world is closed");
    await expect(checkpoint.fork()).rejects.toThrow("shared world is closed");
    await closing;
    expect(capture).toHaveBeenCalledTimes(1);
  });

  test("waits for a checkpoint under way and closes it", async () => {
    const { log, host, image } = fakes();
    const ready = Promise.withResolvers<void>();
    const world = shareWorld(host({ capture: async () => (await ready.promise, image()) }), wanted);
    const pending = world.checkpoint();
    const closing = world.close();
    await Bun.sleep(1);
    expect(log).toEqual([]);
    ready.resolve();
    await Promise.all([pending, closing]);
    expect(log).toEqual(["image 1", "host 1"]);
  });

  test("tells a starting branch to give up, then closes the rest", async () => {
    const { log, host, image } = fakes();
    // Polls like startGateway, which would otherwise wait minutes for health.
    const start: Image["start"] = async (alive) => {
      for (;;) {
        alive();
        await Bun.sleep(1);
      }
    };
    const world = shareWorld(host({ capture: async () => image({ start }) }), wanted);
    // Not expect().rejects, which would block here until the fork settles.
    const outcome = (await world.checkpoint()).fork().then(() => "started", String);
    await world.close();
    expect(await outcome).toContain("shared world is closed");
    expect(log).toEqual(["image 1", "host 1"]);
  });

  test("waits for a read before the database goes away", async () => {
    const { log, host } = fakes();
    const ready = Promise.withResolvers<Proof>();
    const world = shareWorld(host({ loot: async () => (await ready.promise).seats.native }), wanted);
    const reading = world.seats.native.lootState();
    const closing = world.close();
    await Bun.sleep(1);
    expect(log).toEqual([]);
    ready.resolve(proofOf());
    expect((await reading).ground).toBe(25);
    await closing;
    expect(log).toEqual(["host 1"]);
  });

  test("reports a stuck branch after closing everything else", async () => {
    const { log, host, image } = fakes();
    const stuck = async () => host({ close: async () => { throw Error("drop failed"); } });
    const world = shareWorld(host({ capture: async () => image({ start: stuck }) }), wanted);
    await (await world.checkpoint()).fork();
    await expect(world.close()).rejects.toThrow("drop failed");
    expect(log).toEqual(["image 1", "host 1"]);
  });

  test("closing the pool closes every generation before the template", async () => {
    const { log, host } = fakes();
    const closes = (name: string) => async () => void log.push(name);
    const template = { freshUntil: Infinity, close: closes("template") };
    const pool = managePool(template, async () => template, async (_, alive) => shareWorld(host(), alive), closes("release"));
    const world = await pool.open();
    const checkpoint = await world.checkpoint();
    await checkpoint.fork();
    const closing = pool.close();
    await expect(checkpoint.fork()).rejects.toThrow("pool is closed");
    await closing;
    expect(log).toEqual(["host 2", "image 1", "host 1", "template", "release"]);
  });
});

test("a failed checkpoint or fork can be tried again and closes cleanly", async () => {
  const { log, host, image } = fakes();
  const start = mock(async () => host()).mockRejectedValueOnce(Error("no gateway"));
  const capture = mock(async () => image({ start })).mockRejectedValueOnce(Error("not settled"));
  const world = shareWorld(host({ capture }), wanted);
  await expect(world.checkpoint()).rejects.toThrow("not settled");
  const checkpoint = await world.checkpoint();
  await expect(checkpoint.fork()).rejects.toThrow("no gateway");
  await checkpoint.fork();
  await world.close();
  expect(log).toEqual(["host 2", "image 1", "host 1"]);
});

test("replaced checkpoints and branches can be collected while the world stays open", async () => {
  const count = 50;
  const refs: WeakRef<object>[] = [];
  const track = <T extends object>(value: T) => (refs.push(new WeakRef(value)), value);
  const { host } = fakes();
  const start = async () => track({ ...host(), close: nothing });
  const capture = async () => track({ proof: proofOf(), tables: 0, rows: 0, atMs: 0, start, close: nothing });
  const world = shareWorld(host({ capture }), wanted);
  for (let i = 0; i < count; i++) {
    const checkpoint = await world.checkpoint();
    await (await checkpoint.fork()).close();
    await checkpoint.close();
  }
  // Weak references hold until the current job ends.
  await Bun.sleep(1);
  Bun.gc(true);
  // The collector scans the stack conservatively, so a few may survive.
  expect(refs).toHaveLength(2 * count);
  expect(refs.filter((ref) => ref.deref()).length).toBeLessThan(count / 2);
  await world.close();
});

describe("settledCopy", () => {
  const same = (a: Proof, b: Proof) => a.digest === b.digest;
  /** Reads the source before and after a copy that stored `copied` receipts. */
  const attempt = (before: number, copied: number, after: number) => {
    const reads = [before, after];
    return settledCopy(async () => proofOf(reads.shift()), async () => ({ proof: proofOf(copied), rows: 40 }), same);
  };

  test("returns a copy that matches its source on both sides", async () => {
    expect(await attempt(1, 1, 1)).toEqual({ proof: proofOf(1), rows: 40 });
  });

  test.each([["before", 0, 1, 1], ["after", 1, 1, 2]])("refuses progress just %s the copy", async (_, before, copied, after) => {
    await expect(attempt(before, copied, after)).rejects.toThrow("changed during the checkpoint");
  });

  test("never copies a source that cannot be proven", async () => {
    const copy = mock(async () => ({ proof: proofOf() }));
    const unsettled = async () => { throw Error("mid-attack"); };
    await expect(settledCopy(unsettled, copy, same)).rejects.toThrow("mid-attack");
    expect(copy).not.toHaveBeenCalled();
  });
});
