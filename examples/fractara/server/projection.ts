// Pure projection of the Phase Skitterer loot journey: Phoenix frames in,
// normalized state out. No clock, socket or database. Use one per join.

type Fields = Record<string, unknown>;
type Row = readonly unknown[];
type Names = Readonly<Record<string | number, string>>;

type ScopeOrigin = { originLatE7: number; originLngE7: number };

export type Frame = { topic: string; event: string; payload: any };
export type Geo = { lat: number; lng: number };

/**
 * The part of Fractara's generated AOI v3 catalog this journey reads. Names
 * match packages/shared/src/aoi-v3/index.ts, so that module can be passed as is.
 */
export interface FractaraCatalog {
  CATALOG_HASH: string;
  ENTITY_KIND_CODE_TO_NAME: Names;
  ADD_COLUMNS_BY_ENTITY_KIND: Readonly<Record<string, readonly { readonly name: string }[]>>;
  FIELD_MASKS_BY_ENTITY_KIND: Readonly<Record<string, Readonly<Record<string, number>>>>;
  DELTA_COLUMNS_BY_ENTITY_KIND: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  MOB_SPECIES_CODE_TO_NAME: Names;
  COMBAT_STATE_CODE_TO_NAME: Names;
  /** Without it, only a stun spelled `=stun` can be read from a mob's row. */
  EFFECT_KIND_CODE_TO_NAME?: Names;
  REMOVAL_REASON_CODE_TO_NAME: Names;
  dequantizePositionFromOriginCm(cm: { latCm: number; lngCm: number }, origin: ScopeOrigin): Geo;
}

export type Snapshot = ReturnType<Projection["snapshot"]>;

const RIFT_MOTE = "rift_mote";
const BOLAS = "bolas";
const STUN = "stun";
/** How a row's stun is drawn, which is all the row says about its source. 0 is generic. */
const STUN_VISUALS: Names = { 0: "", 1: BOLAS, 2: "rift_snare" };
const TICK_MS = 100;
/** handle, kind code, id, x_cm (east), y_cm (north) precede the kind's columns. */
const FIXED_ADD_COLUMNS = 5;
/** handle and field mask precede the changed values. */
const FIXED_UPDATE_COLUMNS = 2;
const MAX_EARLY_FRAMES = 16;
const SHEET_PARTS = ["health", "progression", "economy"] as const;

const COMMANDS = {
  bolas: { command: "combat.throw_bolas", idField: "mob_id" },
  attack: { command: "combat.attack_mob", idField: "mob_id" },
  pickup: { command: "inventory.pickup_world_item", idField: "world_item_id" },
} as const;

/** The caller wraps this in the client_command envelope with command_id and actor_action_seq. */
export function command(action: keyof typeof COMMANDS, id: string) {
  if (!id) throw new Error(`${action} needs a target id`);
  const { command, idField } = COMMANDS[action];
  return { command, payload: { [idField]: id } };
}

interface Entity {
  handle: number;
  kind: string;
  id: string;
  fields: Fields;
  position: Geo | null;
  tick: number;
  seq: number;
}

interface View {
  epoch: number;
  revision: number;
  tickBaseMs: number | null;
  origin: ScopeOrigin;
  entities: Map<number, Entity>;
}

interface Stun {
  /** Null while only the mob's row has shown this stun. */
  effectId: string | null;
  sourceId: string | null;
  startedAtMs: number | null;
  expiresAtMs: number;
}

/** Ended stuns are kept, so that a late event or row cannot bring one back. */
type StunRecord = Stun & { ended: boolean; inRow: boolean };

/** Held items by instance id. */
type Bag = Map<string, { itemId: string; quantity: number }>;
/** Why the held bag cannot be trusted. */
type InventoryError = "base_revision" | "item_count" | "channel_down";

const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const int = (value: unknown) => (Number.isInteger(value) ? (value as number) : null);
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const rows = (value: unknown): Row[] => list(value).filter(Array.isArray);
const timeMs = (value: unknown) => (typeof value === "string" ? num(Date.parse(value)) : null);

/** Rows carry whole ticks, so one stun's row and event times differ by less than a tick. */
function sameStun(a: Stun, b: Stun): boolean {
  const near = (x: number | null, y: number | null) => x === null || y === null || Math.abs(x - y) < TICK_MS;
  return near(a.startedAtMs, b.startedAtMs) && near(a.expiresAtMs, b.expiresAtMs);
}

/** Queues a frame that beat its snapshot. A delta pushed out shows up later as a revision gap. */
function hold<T>(queue: T[], frame: T): void {
  queue.push(frame);
  if (queue.length > MAX_EARLY_FRAMES) queue.shift();
}

/** Collects one paged frame. A different key abandons the unfinished one. */
class Pages {
  private key = "";
  private parts = new Map<number, Fields>();

  add(key: string, page: unknown, part: Fields): Fields[] | null {
    const [index, count] = Array.isArray(page) ? page : [0, 1];
    if (key !== this.key) this.parts.clear();
    this.key = key;
    this.parts.set(index, part);
    if (this.parts.size < count) return null;
    const complete = [...this.parts].sort(([a], [b]) => a - b).map(([, held]) => held);
    this.parts.clear();
    return complete;
  }
}

export class Projection {
  private runtimeSeen = false;
  private sheet: Record<(typeof SHEET_PARTS)[number], Fields> = { health: {}, progression: {}, economy: {} };
  private position: Geo | null = null;
  private moveSeq = -1;

  private items: Bag | null = null;
  private itemsRevision: number | null = null;
  private refusedRevision = 0;
  private inventoryError: InventoryError | null = null;
  private earlyItems: Fields[] = [];

  private target: Entity | null = null;
  private removalReason: string | null = null;
  private stuns: StunRecord[] = [];
  private readonly stunEntry: RegExp;
  /** The selected mob's `effects` as last read in this view. */
  private effects: unknown;
  /** A kill was reported, but the rows still show that life. */
  private killed = false;
  private kill: { mobId: string; attackerId: string | null; eventId: string } | null = null;
  private combatEvents = new Set<string>();

  private view: View | null = null;
  private resyncReason: string | null = null;
  private replacementPages = new Pages();
  private deltaPages = new Pages();
  private earlyAoi: { type: string; frame: Fields }[] = [];
  private undecoded = new Set<string>();

  constructor(
    private readonly characterId: string,
    private readonly mobId: string,
    private readonly catalog: FractaraCatalog,
  ) {
    const code = Object.entries(catalog.EFFECT_KIND_CODE_TO_NAME ?? {}).find(([, name]) => name === STUN)?.[0];
    // `kind.expires.started.visual` among comma-separated effects. `=name` is a kind the catalog lacks.
    this.stunEntry = new RegExp(`(?:^|,)${code ?? `=${STUN}`}\\.(\\d{1,10})\\.(\\d{1,10})\\.(\\d+)(?:,|$)`);
  }

  /** Throws when the server's catalog is not the supplied one; no view exists after that. */
  receive({ topic, event, payload }: Frame): void {
    if (event === "phx_close" || event === "phx_error") return this.onChannelDown(topic);
    if (!isRecord(payload) || !isRecord(payload.payload)) return;
    if (event === "snapshot") this.apply(payload.snapshot_type, payload.payload);
    if (event === "state_update") this.apply(payload.update_type, payload.payload);
  }

  snapshot() {
    const { view, target, sheet, catalog } = this;
    return {
      character: {
        characterId: this.characterId,
        position: this.position && { ...this.position },
        health: num(sheet.health.current),
        maxHealth: num(sheet.health.max),
        combatState: text(sheet.health.combat_state),
        gold: num(sheet.economy.gold),
        level: num(sheet.progression.level),
      },
      /** Last authoritative row for the selected mob; `inView` says if it still stands. */
      mob: target && {
        mobId: target.id,
        species: this.name("species", catalog.MOB_SPECIES_CODE_TO_NAME, target.fields.species),
        level: num(target.fields.level),
        health: num(target.fields.hp_abs),
        maxHealth: num(target.fields.max_hp_abs),
        combatState: this.name("combat_state", catalog.COMBAT_STATE_CODE_TO_NAME, target.fields.combat_state),
        position: target.position && { ...target.position },
        inView: this.inView(target),
        removalReason: this.removalReason,
      },
      /** Not expired here: compare `expiresAtMs` with a server-aligned clock. */
      stun: this.currentStun(),
      kill: this.kill && { ...this.kill },
      riftMotes: [...(view?.entities.values() ?? [])]
        .filter(({ kind, fields }) => kind === "world_item" && fields.item_id === RIFT_MOTE)
        .map(({ id, fields, position }) => ({
          worldItemId: id,
          quantity: num(fields.quantity),
          position: position && { ...position },
          expiresAtMs: this.tickTime(fields.expires_at),
          droppedByCharacterId: text(fields.dropped_by_character_id),
        })),
      inventory: {
        riftMotes: this.held(RIFT_MOTE),
        bolas: this.held(BOLAS),
        revision: this.itemsRevision,
        synced: this.items !== null && this.inventoryError === null,
        error: this.inventoryError,
      },
      view: {
        synced: view !== null && this.resyncReason === null,
        resyncReason: this.resyncReason,
        epoch: view?.epoch ?? null,
        revision: view?.revision ?? null,
        catalogHash: view && catalog.CATALOG_HASH,
        /** True for every view: a mismatched catalog never produces one. */
        catalogMatched: view !== null,
        /** Wire facts the catalog does not name, e.g. "species:99". */
        undecoded: [...this.undecoded].sort(),
      },
    };
  }

  private onChannelDown(topic: string): void {
    if (topic.startsWith("character:")) this.inventoryError = "channel_down";
    if (topic.startsWith("overworld:")) this.dropView();
  }

  private apply(type: unknown, body: Fields): void {
    switch (type) {
      case "character.runtime":
        return this.onRuntime(body);
      case "character.position.updated":
        return this.moveTo(body.world, false);
      case "character.combat_state.updated":
      case "character.progression.updated":
        return this.mergeSheet(body, false);
      case "character.inventory":
      case "character.inventory.updated":
        return this.replaceItems(body);
      case "character.inventory.delta":
        return this.onInventoryDelta(body);
      case "combat.event":
        return this.onCombatEvent(body);
      case "combat.effect.updated":
      case "combat.effect.removed":
        return this.onEffect(body, type === "combat.effect.removed");
      case "overworld.state.v3":
        return this.onReplacement(body);
      case "aoi.delta":
      case "aoi.motion":
        return this.onAoi(type, body);
      case "aoi.resync_required":
        if (this.view) this.resyncReason = text(body.reason) ?? "server";
    }
  }

  // Character: named JSON fields.

  /**
   * This snapshot has no revision. An update that beat the first one wins over
   * it: whatever changed after that update sends its own.
   */
  private onRuntime(body: Fields): void {
    const beneath = !this.runtimeSeen;
    this.runtimeSeen = true;
    this.mergeSheet(body, beneath);
    this.moveTo(body.world, beneath);
  }

  /** Updates are partial: omitted fields are unchanged. */
  private mergeSheet(body: Fields, beneath: boolean): void {
    for (const part of SHEET_PARTS) {
      const incoming = body[part];
      if (!isRecord(incoming)) continue;
      const held = this.sheet[part];
      this.sheet[part] = beneath ? { ...incoming, ...held } : { ...held, ...incoming };
    }
  }

  private moveTo(world: unknown, beneath: boolean): void {
    if (!isRecord(world)) return;
    const lat = num(world.lat);
    const lng = num(world.lng);
    const seq = int(world.last_move_seq);
    if (lat === null || lng === null || seq === null || seq <= this.moveSeq) return;
    this.moveSeq = seq;
    if (!beneath || this.position === null) this.position = { lat, lng };
  }

  // Inventory: only these frames credit the bag, each revision once.

  private replaceItems(body: Fields): void {
    const revision = int(body.revision) ?? 0;
    if (!Array.isArray(body.items) || revision < (this.itemsRevision ?? 0)) return;
    this.items = new Map();
    this.mergeItems(this.items, body.items);
    this.itemsRevision = revision;
    if (revision >= this.refusedRevision) this.inventoryError = null;
    for (const early of this.earlyItems.splice(0)) this.onInventoryDelta(early);
  }

  private onInventoryDelta(body: Fields): void {
    if (!this.items) return hold(this.earlyItems, body);
    const revision = int(body.revision);
    if (revision === null || revision <= (this.itemsRevision ?? 0)) return;
    if (body.base_revision !== this.itemsRevision) return this.refuseDelta(revision, "base_revision");
    const items = new Map(this.items);
    for (const id of list(body.removed_item_ids)) items.delete(String(id));
    this.mergeItems(items, list(body.items));
    if (items.size !== body.item_count) return this.refuseDelta(revision, "item_count");
    this.items = items;
    this.itemsRevision = revision;
  }

  /** Keeps the last good bag, flagged until a full list reaches the refused revision. */
  private refuseDelta(revision: number, error: InventoryError): void {
    this.refusedRevision = Math.max(this.refusedRevision, revision);
    this.inventoryError ??= error;
  }

  private mergeItems(into: Bag, items: unknown[]): void {
    for (const item of items.filter(isRecord)) {
      const instanceId = text(item.instance_id);
      const itemId = text(item.item_id);
      const quantity = int(item.quantity);
      if (instanceId && itemId && quantity !== null) into.set(instanceId, { itemId, quantity });
    }
  }

  private held(itemId: string): number | null {
    if (!this.items) return null;
    let total = 0;
    for (const item of this.items.values()) if (item.itemId === itemId) total += item.quantity;
    return total;
  }

  // Combat: events about the selected mob only.

  private onCombatEvent(body: Fields): void {
    const eventId = text(body.event_id);
    if (body.target_id !== this.mobId || !eventId || this.combatEvents.has(eventId)) return;
    this.combatEvents.add(eventId);
    if (this.target && num(body.new_health) !== null) this.target.fields.hp_abs = body.new_health;
    if (body.killed !== true) return;
    this.kill ??= { mobId: this.mobId, attackerId: text(body.attacker_id), eventId };
    this.endStuns();
    this.killed = !this.view || (this.inView(this.target) && !this.rowIsDead());
  }

  private endStuns(): void {
    for (const stun of this.stuns) stun.ended = true;
  }

  private onEffect(body: Fields, removed: boolean): void {
    if (body.target_type !== "mob" || body.target_id !== this.mobId || body.effect_type !== STUN) return;
    const effectId = String(body.effect_id);
    const known = this.stuns.findLast((stun) => stun.effectId === effectId);
    if (removed && known) known.ended = true;
    const sourceId = text(body.source_id);
    const startedAtMs = timeMs(body.started_at);
    const expiresAtMs = timeMs(body.expires_at);
    if (expiresAtMs === null) return;
    // A replay must not revive an ended stun or rewind a refreshed one.
    const age = (startedAtMs ?? 0) - (known?.startedAtMs ?? 0);
    if (known && (age < 0 || (known.ended && age === 0))) return;
    const next = { effectId, sourceId, startedAtMs, expiresAtMs, ended: removed || this.killed, inRow: false };
    // The row may have shown this stun first, without its id.
    const held = this.stuns.find((stun) => (stun === known || stun.effectId === null) && sameStun(stun, next));
    if (known && known !== held) known.ended = true;
    if (!held) return void this.stuns.push(next);
    const { ended, inRow } = held;
    Object.assign(held, next, { sourceId: sourceId ?? held.sourceId, ended: ended || next.ended, inRow });
  }

  /**
   * Runs after each applied view or delta, and parses only when the selected
   * mob's effects changed. A row shows the stun that expires last, so it ends
   * any later one it used to show. One it never showed may be newer than the row.
   */
  private readRowStun(view: View): void {
    const { target } = this;
    if (!target || !this.inView(target)) return void (this.killed = false);
    if (this.rowIsDead()) {
      this.killed = false;
      return this.endStuns();
    }
    const { effects } = target.fields;
    if (effects === this.effects || typeof effects !== "string" || view.tickBaseMs === null) return;
    this.effects = effects;
    const next = this.decodeStun(effects);
    for (const stun of this.stuns) {
      if (stun.inRow && (!next || stun.expiresAtMs >= next.expiresAtMs + TICK_MS)) stun.ended = true;
    }
    if (!next) return;
    const held = this.stuns.filter((stun) => sameStun(stun, next));
    for (const stun of held) stun.inRow = true;
    if (held.length === 0) this.stuns.push({ ...next, ended: this.killed, inRow: true });
  }

  private decodeStun(effects: string): Stun | null {
    const [, expires, started, visual] = this.stunEntry.exec(effects) ?? [];
    const expiresAtMs = this.tickTime(Number(expires));
    if (expiresAtMs === null) return null;
    const sourceId = text(this.name("stun_visual", STUN_VISUALS, Number(visual)));
    return { effectId: null, sourceId, startedAtMs: this.tickTime(Number(started)), expiresAtMs };
  }

  private currentStun(): Stun | null {
    const active = this.stuns.filter(({ ended }) => !ended);
    const latest = active.sort((a, b) => b.expiresAtMs - a.expiresAtMs)[0];
    if (!latest) return null;
    const { ended, inRow, ...stun } = latest;
    return stun;
  }

  // AOI v3: positional rows scoped to an epoch and a view revision.

  private inView(entity: Entity | null): boolean {
    return entity !== null && this.view?.entities.get(entity.handle) === entity;
  }

  private rowIsDead(): boolean {
    return this.catalog.COMBAT_STATE_CODE_TO_NAME[int(this.target?.fields.combat_state) ?? -1] === "dead";
  }

  private dropView(): void {
    this.view = null;
    this.resyncReason = null;
  }

  private onReplacement(body: Fields): void {
    if (!body.catalog_hash || body.catalog_hash !== this.catalog.CATALOG_HASH) {
      this.dropView();
      throw new Error(`AOI catalog mismatch: server ${body.catalog_hash}, supplied ${this.catalog.CATALOG_HASH}`);
    }
    const epoch = int(body.scope_epoch);
    const revision = int(body.view_revision);
    const origin = isRecord(body.origin) ? body.origin : {};
    const originLatE7 = int(origin.origin_lat_e7);
    const originLngE7 = int(origin.origin_lng_e7);
    if (epoch === null || revision === null || originLatE7 === null || originLngE7 === null) return;
    if (this.view?.epoch === epoch) {
      const held = this.view.revision;
      if (this.resyncReason === null ? revision <= held : revision < held) return;
    }
    const pages = this.replacementPages.add(`${epoch}:${revision}`, body.p, body);
    if (!pages) return;
    this.undecoded.clear();
    this.resyncReason = null;
    const tickBaseMs = num(body.tick_base_ms);
    const view: View = { epoch, revision, tickBaseMs, origin: { originLatE7, originLngE7 }, entities: new Map() };
    this.view = view;
    for (const page of pages) for (const row of rows(page.a)) this.addRow(view, row, -1);
    this.effects = undefined; // Its ticks count from the new view's base.
    this.readRowStun(view);
    for (const { type, frame } of this.earlyAoi.splice(0)) this.onAoi(type, frame);
  }

  private onAoi(type: string, frame: Fields): void {
    const { view } = this;
    const epoch = int(frame.e);
    const tick = int(frame.t) ?? -1;
    if (epoch === null || (view && epoch < view.epoch)) return;
    if (!view || epoch > view.epoch) return hold(this.earlyAoi, { type, frame });
    if (type === "aoi.motion") return rows(frame.m).forEach((row) => this.moveRow(view, row, tick));
    const revision = int(frame.r);
    if (revision === null || revision <= view.revision) return;
    if (revision > view.revision + 1) this.resyncReason ??= "revision_gap";
    // The coming replacement may be older than this delta.
    if (this.resyncReason !== null) return hold(this.earlyAoi, { type, frame });
    const pages = this.deltaPages.add(`${epoch}:${revision}`, frame.p, frame);
    if (!pages) return;
    for (const page of pages) for (const row of rows(page.a)) this.addRow(view, row, tick);
    for (const page of pages) for (const row of rows(page.u)) this.updateRow(view, row);
    for (const page of pages) for (const row of rows(page.x)) this.removeRow(view, row);
    this.readRowStun(view);
    view.revision = revision;
  }

  private addRow(view: View, row: Row, tick: number): void {
    const handle = int(row[0]);
    const kind = this.name("kind", this.catalog.ENTITY_KIND_CODE_TO_NAME, row[1]);
    const id = text(row[2]);
    if (handle === null || kind === null || id === null) return;
    const fields: Fields = {};
    this.catalog.ADD_COLUMNS_BY_ENTITY_KIND[kind]?.forEach(({ name }, index) => {
      fields[name] = row[FIXED_ADD_COLUMNS + index];
    });
    const entity: Entity = { handle, kind, id, fields, position: this.place(view, row[3], row[4]), tick, seq: -1 };
    view.entities.set(handle, entity);
    if (kind === "mob" && id === this.mobId) {
      this.target = entity;
      this.removalReason = null;
    }
    this.followSelf(entity);
  }

  private updateRow(view: View, row: Row): void {
    const entity = view.entities.get(int(row[0]) ?? -1);
    const mask = int(row[1]);
    if (!entity || mask === null) return;
    const { kind, fields } = entity;
    const masks = this.catalog.FIELD_MASKS_BY_ENTITY_KIND[kind] ?? {};
    // Values follow ascending bits, so an unknown bit could shift any of them.
    if (Object.values(masks).reduce((bits, bit) => bits & ~bit, mask) !== 0) {
      this.undecoded.add(`update:${kind}:${mask}`);
      return;
    }
    let next = FIXED_UPDATE_COLUMNS;
    for (const [field, bit] of Object.entries(masks).sort(([, a], [, b]) => a - b)) {
      if ((mask & bit) === 0) continue;
      const names = this.catalog.DELTA_COLUMNS_BY_ENTITY_KIND[kind]?.[field] ?? [field];
      for (const name of names) fields[name] = row[next++];
    }
    const permille = num(fields.hp_permille);
    const max = num(fields.max_hp_abs);
    if ((mask & (masks.hp_permille ?? 0)) !== 0 && permille !== null && max !== null) {
      fields.hp_abs = Math.round((permille / 1000) * max);
    }
  }

  private removeRow(view: View, row: Row): void {
    const entity = view.entities.get(int(row[0]) ?? -1);
    if (!entity) return;
    view.entities.delete(entity.handle);
    if (entity.kind !== "mob" || entity.id !== this.mobId) return;
    const reason = this.name("reason", this.catalog.REMOVAL_REASON_CODE_TO_NAME, row[1]);
    // The mob can respawn under the same id, even within this delta.
    this.killed = false;
    if (reason === "death") this.endStuns();
    if (entity === this.target) this.removalReason = reason;
  }

  private moveRow(view: View, row: Row, tick: number): void {
    const entity = view.entities.get(int(row[0]) ?? -1);
    const seq = int(row[1]);
    const position = this.place(view, row[2], row[3]);
    if (!entity || seq === null || !position) return;
    if (tick < entity.tick || (tick === entity.tick && seq <= entity.seq)) return;
    Object.assign(entity, { position, tick, seq });
    this.followSelf(entity);
  }

  private followSelf({ kind, id, position }: Entity): void {
    if (kind === "player" && id === this.characterId && position) this.position = position;
  }

  private place(view: View, xCm: unknown, yCm: unknown): Geo | null {
    const lngCm = int(xCm);
    const latCm = int(yCm);
    if (lngCm === null || latCm === null) return null;
    return this.catalog.dequantizePositionFromOriginCm({ latCm, lngCm }, view.origin);
  }

  private name(column: string, names: Names, value: unknown): string | null {
    const code = int(value);
    if (code === null) return null;
    if (names[code] === undefined) this.undecoded.add(`${column}:${code}`);
    return names[code] ?? null;
  }

  private tickTime(value: unknown): number | null {
    const ticks = int(value);
    const base = this.view?.tickBaseMs ?? null;
    return ticks === null || ticks <= 0 || base === null ? null : base + ticks * TICK_MS;
  }
}
