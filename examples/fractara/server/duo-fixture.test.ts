// Offline checks. A small stand-in answers the statements prepareDuo sends. It
// does not parse SQL, so only a live run proves the statements themselves.
import type { SQL } from "bun";
import { expect, test } from "bun:test";
import { prepareDuo } from "./duo-fixture";

const db = "fractara_playtest_0123456789abcdef_browser_proof";
const HOST = "char-00000000-0000-4000-8000-000000000001";
const PEER = "char-00000000-0000-4000-8000-000000000002";
const spot = { zone_id: "sf", lat: 37.7, lng: -122.4, cell_id: "20937:-53718" };
const METERS_EAST = 1 / (111_195 * Math.cos((spot.lat * Math.PI) / 180));
const mobPlace = { lat: spot.lat, lng: spot.lng + 22 * METERS_EAST };

const manifest = () => ({
  database: db,
  character: { id: HOST, username: "Rowan", level: 20, ...spot },
  mob: {
    id: "mob-1", species: "phase_skitterer", world_zone_id: "sf", cell_id: spot.cell_id, health: 1,
    loot_item_id: "rift_mote", ...mobPlace,
  },
  players: [{ id: HOST, username: "Rowan" }, { id: PEER, username: "Briar" }],
});
const seat = (id: string, username: string, place = spot) => ({
  id, username, level: 20, ...place, synthetic: true, ready: true, bolas: 3, motes: 3, boosts: 0,
});
const world = () => ({
  server: { db, address: "127.0.0.1" },
  // Peer first, since the query promises no order.
  seats: [seat(PEER, "Briar", { ...spot, lng: spot.lng - 70 * METERS_EAST, cell_id: "20937:-53719" }), seat(HOST, "Rowan")],
  mobs: [{ ...mobPlace, alive: true, kills: 0, drops: 0 }],
});
type State = ReturnType<typeof world>;

function fakeSql(initial: State, ignored?: string) {
  const fake = { state: initial, writes: [] as string[], effectIds: [] as string[], begun: 0 };
  const sql = {
    async begin(work: (tx: unknown) => Promise<unknown>) {
      fake.begun++;
      const draft = structuredClone(fake.state);
      const find = (id: unknown) => draft.seats.find((row) => row.id === id)!;
      const result = await work(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join("?").trim();
        if (text.startsWith("LOCK")) return [];
        if (text.includes("current_database()")) return [draft.server];
        if (text.includes("FROM characters c")) return structuredClone(draft.seats);
        if (text.includes("FROM overworld_mob_state")) return draft.mobs;
        const verb = text.split(" ")[0];
        fake.writes.push(verb);
        if (verb === ignored) return [];
        if (verb === "UPDATE") {
          const { lat, lng, cell_id } = find(values[1]);
          Object.assign(find(values[0]), { lat, lng, cell_id });
        } else if (verb === "DELETE") {
          find(values[0]).motes = 0;
        } else if (verb === "INSERT") {
          fake.effectIds.push(String(values[0]));
          find(values[1]).boosts++;
        } else {
          throw Error(`Unexpected statement: ${text}`);
        }
        return [];
      });
      // Reached only without an error, like a commit.
      fake.state = draft;
      return result;
    },
  };
  return { fake, sql: sql as unknown as SQL };
}

test("both players end up at the host's place, boosted and without motes", async () => {
  const { fake, sql } = fakeSql(world());
  const { character, mob } = manifest();
  expect(await prepareDuo(sql, JSON.stringify(manifest()), db)).toEqual({
    characters: [character, { ...character, id: PEER, username: "Briar" }],
    mob,
  });
  for (const row of fake.state.seats) expect(row).toMatchObject({ ...spot, level: 20, bolas: 3, motes: 0, boosts: 1 });
  expect(new Set(fake.effectIds).size).toBe(2);
});

test("a second preparation is refused", async () => {
  const { fake, sql } = fakeSql(world());
  await prepareDuo(sql, JSON.stringify(manifest()), db);
  const writes = fake.writes.length;
  await expect(prepareDuo(sql, JSON.stringify(manifest()), db)).rejects.toThrow("already prepared");
  expect(fake.writes).toHaveLength(writes);
});

type Manifest = ReturnType<typeof manifest>;
const wrongManifests: [string, (value: Manifest) => void, string?][] = [
  ["another database", (m) => (m.database = db.replace("0", "f"))],
  ["a solo manifest", (m) => m.players.pop()],
  ["a third player", (m) => m.players.push({ id: PEER.replace(/2$/, "3"), username: "Cedar" })],
  ["the same player twice", (m) => (m.players[1].id = HOST)],
  ["an invented id", (m) => (m.players[1].id = "player-two")],
  ["another name", (m) => (m.players[1].username = "Someone")],
  ["a host that is not the first player", (m) => m.players.reverse()],
  ["a host at another level", (m) => (m.character.level = 1)],
  ["a mob in another zone", (m) => (m.mob.world_zone_id = "la")],
];
test.each(wrongManifests)("refuses %s before touching the database", async (_, change) => {
  const { fake, sql } = fakeSql(world());
  const wrong = manifest();
  change(wrong);
  await expect(prepareDuo(sql, JSON.stringify(wrong), db)).rejects.toThrow("Unexpected");
  expect(fake.begun).toBe(0);
});

test("refuses a database name the seeder would not generate", async () => {
  const { fake, sql } = fakeSql(world());
  const wrong = { ...manifest(), database: "fractara" };
  await expect(prepareDuo(sql, JSON.stringify(wrong), "fractara")).rejects.toThrow("generated playtest database");
  expect(fake.begun).toBe(0);
});

// Seat 0 is the peer and seat 1 the host.
const wrongWorlds: [string, (value: State) => void, string][] = [
  ["another connected database", (w) => (w.server.db = "fractara"), "different database"],
  ["a remote server", (w) => (w.server.address = "10.0.0.5"), "different database"],
  ["an extra character", (w) => w.seats.push(seat("char-3", "Cedar")), "other characters"],
  ["a missing player", (w) => w.seats.shift(), "other characters"],
  ["a real account", (w) => (w.seats[0].synthetic = false), "seeded account"],
  ["a character that has played", (w) => (w.seats[1].ready = false), "already played"],
  ["a low level", (w) => (w.seats[0].level = 1), "not ready"],
  ["missing Bolas", (w) => (w.seats[0].bolas = 2), "Bolas"],
  ["spent motes", (w) => (w.seats[0].motes = 0), "already prepared"],
  ["an existing boost", (w) => (w.seats[1].boosts = 1), "already prepared"],
  ["a moved host", (w) => (w.seats[1].lat += 0.001), "manifest says"],
  ["a peer in another zone", (w) => (w.seats[0].zone_id = "la"), "different zones"],
  ["a missing mob", (w) => w.mobs.pop(), "not fresh"],
  ["a dead mob", (w) => (w.mobs[0].alive = false), "not fresh"],
  ["an earlier kill", (w) => (w.mobs[0].kills = 1), "not fresh"],
  ["motes on the ground", (w) => (w.mobs[0].drops = 1), "not fresh"],
  ["a mob out of range", (w) => (w.mobs[0].lng = spot.lng + 40 * METERS_EAST), "out of combat range"],
];
test.each(wrongWorlds)("refuses %s without writing", async (_, change, problem) => {
  const state = world();
  change(state);
  const { fake, sql } = fakeSql(state);
  await expect(prepareDuo(sql, JSON.stringify(manifest()), db)).rejects.toThrow(problem);
  expect(fake.writes).toEqual([]);
});

test.each(["UPDATE", "DELETE", "INSERT"])("an %s without effect aborts the transaction", async (verb) => {
  const { fake, sql } = fakeSql(world(), verb);
  await expect(prepareDuo(sql, JSON.stringify(manifest()), db)).rejects.toThrow("did not take effect");
  expect(fake.state).toEqual(world());
});
