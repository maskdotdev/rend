// Offline checks. A small stand-in answers the statements readProof sends. It
// does not parse SQL, so only a live run proves the statements themselves.
import type { SQL } from "bun";
import { expect, test } from "bun:test";
import { readProof, sameProgress } from "./proof";
import type { Proof } from "./shared";
import type { Character, Mob } from "./world";

const NATIVE = "char-native";
const WEB = "char-web";
const STUN_UNTIL = 1_800_000_000_123;
const MOTES = 24;
const place = { lat: 37.7, lng: -122.4, cell_id: "1:1" };
const character = (id: string): Character => ({ id, username: id, level: 20, zone_id: "sf", ...place });
const characters: [Character, Character] = [character(NATIVE), character(WEB)];
const mob: Mob = {
  id: "mob-1", species: "phase_skitterer", world_zone_id: "sf", health: 40, loot_item_id: "rift_mote", ...place,
};

const ready = () => ({
  server: { db: "fractara_playtest_0123456789abcdef_browser_proof", address: "127.0.0.1" },
  open: { retained: 0, kills: 0, rewards: 0, commands: 0, strays: 0 },
  // Web first, since the query promises no order.
  seats: [{ id: WEB, bag: 0, bolas: 3, ground: 0 }, { id: NATIVE, bag: 0, bolas: 3, ground: 0 }],
  // bigint columns arrive as text.
  mobs: [{ health: "40", stun_until: "0", kills: 0, ground: 0 }],
  receipts: [] as { name: string; value: string }[],
});
type State = ReturnType<typeof ready>;
const changed = (state: State, change: (state: State) => unknown) => (change(state), state);

const stunned = () => changed(ready(), (s) => {
  s.seats[1].bolas = 2;
  s.mobs[0].stun_until = String(STUN_UNTIL);
  s.receipts.push({ name: "overworld_command", value: '{"command_id": "throw"}' });
});
const dropped = () => changed(stunned(), (s) => {
  s.seats[1].ground = MOTES;
  s.mobs[0] = { health: "0", stun_until: "0", kills: 1, ground: MOTES };
  s.receipts.push({ name: "kill", value: '{"kill_id": "1"}' }, { name: "reward", value: '{"reward_id": "1"}' });
});
const collected = () => changed(dropped(), (s) => {
  Object.assign(s.seats[1], { ground: 0, bag: MOTES });
  s.mobs[0].ground = 0;
  s.receipts.push({ name: "overworld_command", value: '{"command_id": "pickup"}' });
});

function fakeSql(state: State) {
  const fake = { modes: [] as string[], statements: [] as string[] };
  const answer = async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    fake.statements.push(text);
    if (text.includes("current_database()")) return [state.server];
    if (text.includes("AS strays")) return [state.open];
    if (text.includes("FROM characters c")) return state.seats;
    if (text.includes("FROM overworld_mob_state")) return state.mobs;
    if (text.includes("set_config")) return [];
    if (text.includes("AS receipts")) return state.receipts;
    throw Error(`Unexpected statement: ${text}`);
  };
  const sql = {
    begin(mode: string, work: (tx: unknown) => Promise<unknown>) {
      fake.modes.push(mode);
      return work(answer);
    },
  };
  return { fake, sql: sql as unknown as SQL };
}
const read = (state: State): Promise<Proof> => readProof(fakeSql(state).sql, characters, mob);

test("a fresh world is ready and has no owner", async () => {
  const seat = { kills: 0, ground: 0, bag: 0, bolas: 3 };
  expect(await read(ready())).toEqual({
    phase: "ready", seats: { native: seat, web: seat }, kills: 0, owner: null, receipts: 0,
    digest: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", stunUntil: 0, hp: 40,
  });
});

test("a hunt goes from stunned to dropped to collected, on its own seat", async () => {
  expect(await read(stunned())).toMatchObject({
    phase: "stunned", owner: null, stunUntil: STUN_UNTIL, hp: 40,
    seats: { native: { bolas: 2 }, web: { bolas: 3 } },
  });
  expect(await read(dropped())).toMatchObject({
    phase: "dropped", owner: "native", kills: 1, receipts: 3, hp: 0,
    seats: { native: { kills: 1, ground: MOTES, bag: 0 }, web: { kills: 1, ground: 0, bag: 0 } },
  });
  expect(await read(collected())).toMatchObject({
    phase: "collected", owner: "native",
    seats: { native: { ground: 0, bag: MOTES }, web: { ground: 0, bag: 0, bolas: 3 } },
  });
});

test("the other seat can own the drop", async () => {
  const state = changed(dropped(), (s) => {
    s.seats[1].ground = 0;
    s.seats[0].ground = MOTES;
  });
  expect(await read(state)).toMatchObject({ phase: "dropped", owner: "web", seats: { native: { ground: 0 } } });
});

test("everything is read in one read-only snapshot", async () => {
  const { fake, sql } = fakeSql(collected());
  await readProof(sql, characters, mob);
  expect(fake.modes).toEqual(["ISOLATION LEVEL REPEATABLE READ READ ONLY"]);
  for (const text of fake.statements) expect(text).toStartWith("SELECT");
});

const refusals: [string, (state: State) => unknown, string][] = [
  ["another database", (s) => (s.server.db = "fractara"), "local playtest"],
  ["a remote server", (s) => (s.server.address = "10.0.0.5"), "local playtest"],
  ["a retained kill", (s) => (s.open.retained = 1), "kill is not settled"],
  ["an unfinalized kill", (s) => (s.open.kills = 1), "kill is not settled"],
  ["an ungranted reward", (s) => (s.open.rewards = 1), "reward is not granted"],
  ["an unfinished command", (s) => (s.open.commands = 1), "in progress"],
  ["a kill of another mob", (s) => (s.open.strays = 1), "another mob"],
  ["a third character", (s) => s.seats.push({ id: "char-3", bag: 0, bolas: 0, ground: 0 }), "exactly these two"],
  ["a replaced character", (s) => (s.seats[0].id = "char-3"), "exactly these two"],
  ["a missing mob", (s) => s.mobs.pop(), "mob is missing"],
  ["Motes held by both players", (s) => (s.seats[0].bag = 1), "exactly one owner"],
  ["a kill whose Motes are gone", (s) => Object.assign(s.seats[1], { bag: 0 }), "exactly one owner"],
  ["a drop without a player", (s) => (s.mobs[0].ground = 1), "neither player"],
  ["Motes without a kill", (s) => Object.assign(s.mobs[0], { health: "40", kills: 0 }), "without a kill"],
  ["a death without a kill", (s) => (s.mobs[0].kills = 0), "without a stored kill"],
];
test.each(refusals)("refuses %s", async (_, change, problem) => {
  await expect(read(changed(collected(), change))).rejects.toThrow(problem);
});

test("the same character cannot take both seats", async () => {
  const { sql } = fakeSql(ready());
  await expect(readProof(sql, [characters[0], characters[0]], mob)).rejects.toThrow("exactly these two");
});

test("the digest ignores row order", async () => {
  const reordered = await read(changed(collected(), (s) => s.receipts.reverse()));
  expect(reordered.digest).toBe((await read(collected())).digest);
});

const drifts: [string, (state: State) => unknown][] = [
  ["changed content", (s) => (s.receipts[0].value = '{"command_id": "other"}')],
  ["a missing receipt", (s) => s.receipts.pop()],
  ["an added receipt", (s) => s.receipts.push({ name: "item", value: "{}" })],
  ["a duplicate receipt", (s) => s.receipts.push({ ...s.receipts[0] })],
  ["a receipt of another kind", (s) => (s.receipts[1].name = "item")],
  ["a character moved between name and value", (s) => (s.receipts[1] = { name: 'kill{', value: '"kill_id": "1"}' })],
];
test.each(drifts)("the digest notices %s", async (_, change) => {
  const before = await read(collected());
  const after = await read(changed(collected(), change));
  expect(after.digest).not.toBe(before.digest);
  expect(sameProgress(before, after)).toBe(false);
});

test("time passing is not progress", async () => {
  const before = await read(stunned());
  const after = await read(changed(stunned(), (s) => Object.assign(s.mobs[0], { health: "55", stun_until: "0" })));
  expect(after).toMatchObject({ phase: "ready", hp: 55, stunUntil: 0 });
  expect(sameProgress(before, after)).toBe(true);
});

const progress: [string, (proof: Proof) => unknown][] = [
  ["kills", (p) => p.kills++],
  ["the owner", (p) => (p.owner = "web")],
  ["the receipt count", (p) => p.receipts++],
  ["the digest", (p) => (p.digest = "0".repeat(64))],
  ["native bolas", (p) => p.seats.native.bolas--],
  ["the native bag", (p) => p.seats.native.bag--],
  ["the web bag", (p) => p.seats.web.bag++],
  ["web ground", (p) => p.seats.web.ground++],
  ["a seat's kills", (p) => p.seats.web.kills++],
];
test.each(progress)("a change to %s is progress", async (_, change) => {
  const before = await read(collected());
  const after = structuredClone(before);
  expect(sameProgress(before, after)).toBe(true);
  change(after);
  expect(sameProgress(before, after)).toBe(false);
});
