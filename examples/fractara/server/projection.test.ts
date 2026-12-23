import { describe, expect, test } from "bun:test";

import { command, Projection, type FractaraCatalog } from "./projection";

const HERO = "char-1";
const MOB = "mob-skitterer";
const WORLD = "overworld:zone-1";
const EPOCH = 41;
const HASH = "test-catalog";
const TICK_BASE_MS = 1_700_000_000_000;
const STUN_START = "2026-07-29T12:00:00.123456Z";
const STUN_END = "2026-07-29T12:00:05.123456Z";

// Codes, masks and column order here are invented. They exercise
// catalog-driven decoding and say nothing about Fractara's real numbers.
const names = (...list: string[]) => list.map((name) => ({ name }));
const CATALOG: FractaraCatalog = {
  CATALOG_HASH: HASH,
  ENTITY_KIND_CODE_TO_NAME: { 0: "player", 1: "mob", 5: "world_item" },
  ADD_COLUMNS_BY_ENTITY_KIND: {
    player: names("username"),
    mob: names("species", "combat_state", "hp_abs", "max_hp_abs", "level"),
    world_item: names("item_id", "quantity", "expires_at", "dropped_by_character_id"),
  },
  FIELD_MASKS_BY_ENTITY_KIND: { mob: { level: 8, hp_permille: 1, combat_state: 2, special: 4 } },
  DELTA_COLUMNS_BY_ENTITY_KIND: { mob: { special: ["special_a", "special_b"] } },
  MOB_SPECIES_CODE_TO_NAME: { 23: "phase_skitterer" },
  COMBAT_STATE_CODE_TO_NAME: { 1: "roaming", 2: "combat" },
  REMOVAL_REASON_CODE_TO_NAME: { 0: "out_of_view", 1: "death" },
  dequantizePositionFromOriginCm: ({ latCm, lngCm }) => ({ lat: latCm / 1e6, lng: lngCm / 1e6 }),
};

const mobRow = (handle: number, id: string) => [handle, 1, id, 0, 0, 23, 1, 80, 100, 8];
const moteRow = (handle: number, id: string, quantity: number) => [handle, 5, id, 100, 200, "rift_mote", quantity, 50, HERO];
const motes = (instance_id: string, quantity: number) => ({ instance_id, item_id: "rift_mote", quantity });
const bolas = (quantity: number) => ({ instance_id: "i-bolas", item_id: "bolas", quantity });
const sheet = (gold: number, level: number) => ({ economy: { gold }, progression: { level } });
const effect = (over: object = {}) => ({
  effect_id: "effect-1", target_type: "mob", target_id: MOB, effect_type: "stun",
  source_id: "bolas", started_at: STUN_START, expires_at: STUN_END, ...over,
});

class Journey {
  readonly projection = new Projection(HERO, MOB, CATALOG);
  get now() {
    return this.projection.snapshot();
  }
  update(update_type: string, payload: object) {
    this.projection.receive({ topic: WORLD, event: "state_update", payload: { update_type, payload } });
  }
  push(snapshot_type: string, payload: object) {
    this.projection.receive({ topic: WORLD, event: "snapshot", payload: { snapshot_type, payload } });
  }
  runtime() {
    this.push("character.runtime", {
      world: { lat: 1, lng: 2, last_move_seq: 4 }, health: { current: 90, max: 100, combat_state: "idle" }, ...sheet(50, 9),
    });
  }
  replace(a: unknown[][], over: object = {}) {
    this.push("overworld.state.v3", {
      scope_epoch: EPOCH, view_revision: 1, tick_base_ms: TICK_BASE_MS,
      origin: { origin_lat_e7: 0, origin_lng_e7: 0 }, catalog_hash: HASH, p: [0, 1], a, ...over,
    });
  }
  delta(r: number, over: object) {
    this.update("aoi.delta", { e: EPOCH, r, t: 9001, p: [0, 1], a: [], u: [], x: [], ...over });
  }
  hit(event_id: string, new_health: number, killed = false, target_id = MOB) {
    this.update("combat.event", { event_id, target_id, attacker_id: HERO, killed, new_health });
  }
}

test("command uses the game's command types and id fields", () => {
  expect(command("bolas", MOB)).toEqual({ command: "combat.throw_bolas", payload: { mob_id: MOB } });
  expect(command("attack", MOB)).toEqual({ command: "combat.attack_mob", payload: { mob_id: MOB } });
  expect(command("pickup", "wi-1")).toEqual({ command: "inventory.pickup_world_item", payload: { world_item_id: "wi-1" } });
  expect(() => command("pickup", "")).toThrow();
});

test("journey: bolas, kill, drop, pickup", () => {
  const j = new Journey();
  j.runtime();
  j.push("character.inventory", { revision: 7, items: [bolas(3)] });
  j.replace([mobRow(9, MOB)]);
  expect(j.now.mob).toMatchObject({ mobId: MOB, species: "phase_skitterer", health: 80, inView: true });
  expect(j.now.inventory).toEqual({ riftMotes: 0, bolas: 3, revision: 7, synced: true, error: null });

  j.update("character.inventory.delta", { base_revision: 7, revision: 8, removed_item_ids: [], items: [bolas(2)], item_count: 1 });
  j.update("combat.effect.updated", effect());
  expect(j.now.inventory.bolas).toBe(2);
  expect(j.now.stun).toMatchObject({ sourceId: "bolas", expiresAtMs: Date.parse(STUN_END) });

  j.hit("e-1", 0, true);
  j.update("character.progression.updated", sheet(75, 10));
  j.delta(2, { x: [[9, 1]], a: [moteRow(12, "wi-1", 24)] });
  expect(j.now.kill).toEqual({ mobId: MOB, attackerId: HERO, eventId: "e-1" });
  expect(j.now.mob).toMatchObject({ health: 0, inView: false, removalReason: "death" });
  expect(j.now.stun).toBeNull();
  expect(j.now.character).toMatchObject({ gold: 75, level: 10 });
  expect(j.now.riftMotes).toEqual([
    { worldItemId: "wi-1", quantity: 24, position: { lat: 0.0002, lng: 0.0001 }, expiresAtMs: TICK_BASE_MS + 5000, droppedByCharacterId: HERO },
  ]);

  j.delta(3, { x: [[12, 0]] });
  expect(j.now.inventory.riftMotes).toBe(0); // Only inventory frames credit the bag.
  j.update("character.inventory.updated", { revision: 9, items: [bolas(2), motes("i-1", 24)] });
  expect(j.now.riftMotes).toEqual([]);
  expect(j.now.inventory).toEqual({ riftMotes: 24, bolas: 2, revision: 9, synced: true, error: null });
});

describe("character", () => {
  test("is unknown until reported, then merges partial updates and drops old moves", () => {
    const j = new Journey();
    expect(j.now.character).toMatchObject({ health: null, gold: null, level: null });
    j.runtime();
    j.update("character.combat_state.updated", { health: { current: 60 } });
    j.update("character.position.updated", { world: { lat: 3, lng: 4, last_move_seq: 5 } });
    j.update("character.position.updated", { world: { lat: 9, lng: 9, last_move_seq: 5 } });
    expect(j.now.character).toEqual({
      characterId: HERO, position: { lat: 3, lng: 4 }, health: 60, maxHealth: 100, combatState: "idle", gold: 50, level: 9,
    });
  });

  test("a late runtime snapshot only fills what updates left out", () => {
    const j = new Journey();
    j.update("character.progression.updated", sheet(75, 10));
    j.update("character.position.updated", { world: { lat: 3, lng: 4, last_move_seq: 5 } });
    j.runtime();
    expect(j.now.character).toMatchObject({ position: { lat: 3, lng: 4 }, health: 90, gold: 75, level: 10 });
  });
});

describe("inventory", () => {
  const delta = { base_revision: 8, revision: 9, removed_item_ids: ["i-1"], items: [motes("i-2", 24)], item_count: 1 };

  test("each revision counts once, and a delta may beat its snapshot", () => {
    const j = new Journey();
    j.update("character.inventory.delta", delta);
    expect(j.now.inventory).toMatchObject({ riftMotes: null, bolas: null, synced: false });
    j.push("character.inventory", { revision: 8, items: [motes("i-1", 5)] });
    j.update("character.inventory.delta", delta);
    j.push("character.inventory", { revision: 8, items: [motes("i-1", 5)] });
    expect(j.now.inventory).toEqual({ riftMotes: 24, bolas: 0, revision: 9, synced: true, error: null });
  });

  test.each([
    ["item_count", { item_count: 3 }],
    ["base_revision", { base_revision: 7 }],
  ] as const)("a wrong %s keeps the bag and flags it until a full list catches up", (error, over) => {
    const j = new Journey();
    j.push("character.inventory", { revision: 8, items: [motes("i-1", 5)] });
    j.update("character.inventory.delta", { ...delta, ...over });
    expect(j.now.inventory).toEqual({ riftMotes: 5, bolas: 0, revision: 8, synced: false, error });
    j.push("character.inventory", { revision: 8, items: [motes("i-1", 5)] });
    expect(j.now.inventory.error).toBe(error);
    j.push("character.inventory", { revision: 9, items: [motes("i-2", 24)] });
    expect(j.now.inventory).toEqual({ riftMotes: 24, bolas: 0, revision: 9, synced: true, error: null });
  });
});

describe("combat", () => {
  test("binds stun and kill to the selected mob; leaving view is not a kill", () => {
    const j = new Journey();
    j.replace([mobRow(9, MOB)]);
    j.update("combat.effect.updated", effect({ target_id: "mob-other" }));
    j.update("combat.effect.updated", effect({ effect_type: "contagion" }));
    j.hit("e-1", 0, true, "mob-other");
    j.delta(2, { x: [[9, 0]] });
    expect(j.now).toMatchObject({ stun: null, kill: null, mob: { health: 80, inView: false, removalReason: "out_of_view" } });
  });

  test("a replayed hit or ended stun does not come back", () => {
    const j = new Journey();
    j.replace([mobRow(9, MOB)]);
    j.hit("e-1", 50);
    j.hit("e-2", 20);
    j.hit("e-1", 50);
    expect(j.now.mob?.health).toBe(20);
    j.update("combat.effect.updated", effect());
    j.update("combat.effect.removed", effect());
    j.update("combat.effect.updated", effect());
    expect(j.now.stun).toBeNull();
    j.update("combat.effect.updated", effect({ started_at: STUN_END, expires_at: "2026-07-29T12:00:10Z" }));
    expect(j.now.stun?.expiresAtMs).toBe(Date.parse("2026-07-29T12:00:10Z"));
  });
});

describe("AOI v3", () => {
  test("a different or missing catalog hash throws and leaves no view", () => {
    for (const catalog_hash of ["older", undefined]) {
      const j = new Journey();
      j.replace([mobRow(9, MOB)]);
      expect(() => j.replace([moteRow(12, "wi-1", 24)], { view_revision: 2, catalog_hash })).toThrow("catalog mismatch");
      expect(j.now.view).toMatchObject({ synced: false, catalogMatched: false, catalogHash: null });
      expect(j.now.riftMotes).toEqual([]);
    }
  });

  test("waits for every page and applies a delta once", () => {
    const j = new Journey();
    j.replace([mobRow(9, MOB)], { p: [0, 2] });
    expect(j.now.view.synced).toBe(false);
    j.replace([moteRow(8, "wi-a", 1)], { p: [1, 2] });
    j.delta(2, { p: [1, 2], a: [moteRow(7, "wi-b", 2)] });
    expect(j.now.view.revision).toBe(1);
    j.delta(2, { p: [0, 2] });
    j.delta(2, { x: [[9, 1]] }); // Already held.
    expect(j.now.riftMotes.map(({ worldItemId }) => worldItemId)).toEqual(["wi-a", "wi-b"]);
    expect(j.now).toMatchObject({ mob: { inView: true }, view: { synced: true, revision: 2 } });
  });

  test("a revision gap freezes membership until a replacement, then catches up", () => {
    const j = new Journey();
    j.replace([mobRow(9, MOB)]);
    j.delta(3, { x: [[9, 1]] });
    expect(j.now).toMatchObject({ mob: { inView: true }, view: { synced: false, resyncReason: "revision_gap", revision: 1 } });
    j.replace([mobRow(9, MOB)], { view_revision: 2 });
    expect(j.now).toMatchObject({ mob: { inView: false }, view: { synced: true, revision: 3 } });
  });

  test("motion moves by tick then sequence, and early frames wait for their epoch", () => {
    const j = new Journey();
    const move = (t: number, seq: number, x: number, e = EPOCH) => j.update("aoi.motion", { e, t, m: [[9, seq, x, 0, x, 0, 18, 1]] });
    move(5, 1, 1_000_000);
    expect(j.now.mob).toBeNull();
    j.replace([mobRow(9, MOB)]);
    expect(j.now.mob?.position?.lng).toBe(1);
    move(6, 2, 2_000_000);
    move(6, 2, 9_000_000);
    move(5, 9, 9_000_000);
    move(9, 9, 9_000_000, EPOCH - 1);
    expect(j.now.mob?.position?.lng).toBe(2);
  });

  test("partial rows follow the catalog's masks and groups; an unknown bit skips the row", () => {
    const j = new Journey();
    j.replace([mobRow(9, MOB)]);
    j.delta(2, { u: [[9, 13, 560, "a", "b", 11]] });
    expect(j.now.mob).toMatchObject({ health: 56, level: 11, combatState: "roaming" });
    j.delta(3, { u: [[9, 18, 2, "unknown"]] });
    expect(j.now.mob?.combatState).toBe("roaming");
    expect(j.now.view.undecoded).toEqual(["update:mob:18"]);
  });
});

test("a closed channel stops vouching for its state", () => {
  const j = new Journey();
  j.push("character.inventory", { revision: 1, items: [] });
  j.replace([mobRow(9, MOB)]);
  j.projection.receive({ topic: WORLD, event: "phx_close", payload: {} });
  j.projection.receive({ topic: `character:${HERO}`, event: "phx_error", payload: {} });
  expect(j.now).toMatchObject({ view: { synced: false }, mob: { inView: false }, inventory: { synced: false, error: "channel_down" } });
});
