// Reads what the server stored for a two-player hunt. It never writes, and it
// refuses a world that is still settling instead of describing half of it.
import type { SQL } from "bun";
import { createHash } from "node:crypto";
import type { HuntPhase, Player, Proof, Totals } from "./shared";
import type { Character, Mob } from "./world";

const PLAYTEST_DATABASE = /^fractara_playtest_[0-9a-f]{16}_browser_proof$/;
const LOOPBACK = "127.0.0.1";
/** The seats, in the order of `characters`. */
const PLAYERS: readonly Player[] = ["native", "web"];
/** Every query sees the same moment. */
const SNAPSHOT = "ISOLATION LEVEL REPEATABLE READ READ ONLY";

type Seat = { id: string; bag: number; bolas: number; ground: number };
type Receipt = { name: string; value: string };

function demand(condition: unknown, problem: string): asserts condition {
  if (!condition) throw Error(`No trustworthy proof: ${problem}`);
}

const frame = (text: string) => `${Buffer.byteLength(text)}:${text}`;

/** Lengths keep neighbouring values apart. Sorting removes the query's order. */
function digestOf(receipts: Receipt[]): string {
  const framed = receipts.map(({ name, value }) => frame(name) + frame(value)).sort();
  return createHash("sha256").update(framed.join("")).digest("hex");
}

/** Refuses other databases and anything the server has not finished storing. */
async function checkSettled(tx: SQL, mob: Mob) {
  const [server] = await tx`SELECT current_database()::text AS db, host(inet_server_addr()) AS address`;
  demand(PLAYTEST_DATABASE.test(server?.db) && server.address === LOOPBACK, "not a local playtest database");
  const [open] = await tx`SELECT
    (SELECT count(*)::int FROM pending_kill_rewards) AS retained,
    (SELECT count(*)::int FROM combat_kill_events WHERE status <> 'finalized') AS kills,
    (SELECT count(*)::int FROM combat_reward_recipients WHERE status <> 'granted') AS rewards,
    (SELECT count(*)::int FROM character_command_results
      WHERE committed_at IS NULL AND command_type NOT LIKE 'session.%') AS commands,
    (SELECT count(*)::int FROM combat_kill_events WHERE mob_id <> ${mob.id}) AS strays`;
  demand(open.retained === 0 && open.kills === 0, "a kill is not settled");
  demand(open.rewards === 0, "a reward is not granted");
  demand(open.commands === 0, "a command is still in progress");
  demand(open.strays === 0, "another mob was killed");
}

/** Reads every character in the database, so an extra one is noticed. */
async function readSeats(tx: SQL, characters: [Character, Character]): Promise<Seat[]> {
  const rows: Seat[] = await tx`SELECT c.id,
      (SELECT coalesce(sum(quantity), 0)::int FROM character_inventory_items
        WHERE character_id = c.id AND base_item_id = 'rift_mote') AS bag,
      (SELECT coalesce(sum(quantity), 0)::int FROM character_inventory_items
        WHERE character_id = c.id AND base_item_id = 'bolas') AS bolas,
      (SELECT coalesce(sum(quantity), 0)::int FROM world_items
        WHERE dropped_by_character_id = c.id AND base_item_id = 'rift_mote') AS ground
    FROM characters c`;
  const seats = characters.flatMap(({ id }) => rows.find((row) => row.id === id) ?? []);
  demand(rows.length === PLAYERS.length && new Set(seats).size === PLAYERS.length,
    "the database does not hold exactly these two characters");
  return seats;
}

/**
 * Command, kill, reward, drop and pickup receipts. Left out are sessions, expiry
 * sweeps, and the columns that only track retries and delivery.
 */
async function readReceipts(tx: SQL): Promise<Receipt[]> {
  // to_jsonb prints times and bytes using these settings.
  await tx`SELECT set_config('TimeZone', 'UTC', true), set_config('bytea_output', 'hex', true)`;
  return tx`SELECT name, (body - '{updated_at,delivered_at,attempts,last_error}'::text[])::text AS value FROM (
      SELECT 'overworld_command' AS name, to_jsonb(r) AS body FROM overworld_command_results r
        WHERE command_type NOT LIKE 'session.%'
      UNION ALL SELECT 'character_command', to_jsonb(r) FROM character_command_results r
        WHERE command_type NOT LIKE 'session.%'
      UNION ALL SELECT 'kill', to_jsonb(r) FROM combat_kill_events r
      UNION ALL SELECT 'reward', to_jsonb(r) FROM combat_reward_events r
      UNION ALL SELECT 'recipient', to_jsonb(r) FROM combat_reward_recipients r
      UNION ALL SELECT 'item', to_jsonb(r) FROM world_item_events r
        WHERE source_type IS DISTINCT FROM 'world_item.despawn'
    ) AS receipts`;
}

/** Only one seat may hold Motes, on the ground or in its bag, and only after a kill. */
function judge(seats: Seat[], kills: number, hp: number, stunUntil: number): { phase: HuntPhase; owner: Player | null } {
  const holders = PLAYERS.filter((_, i) => seats[i].ground + seats[i].bag > 0);
  if (kills === 0) {
    demand(hp > 0, "the mob died without a stored kill");
    demand(holders.length === 0, "there are Motes without a kill");
    return { phase: stunUntil > 0 ? "stunned" : "ready", owner: null };
  }
  demand(holders.length === 1, "the Motes do not have exactly one owner");
  const dropped = seats.some((seat) => seat.ground > 0);
  return { phase: dropped ? "dropped" : "collected", owner: holders[0] };
}

/**
 * Reads one snapshot of a prepared two-player world. `characters` holds the
 * native seat, then the web seat. `sql` must connect as the database owner.
 */
export async function readProof(sql: SQL, characters: [Character, Character], mob: Mob): Promise<Proof> {
  return sql.begin(SNAPSHOT, async (tx) => {
    await checkSettled(tx, mob);
    const seats = await readSeats(tx, characters);
    // Bun returns bigint columns as text, so these are converted.
    const [state] = await tx`SELECT health,
        (SELECT coalesce(floor(extract(epoch FROM max(expires_at)) * 1000), 0)::bigint FROM combat_public_effects
          WHERE scope_type = 'overworld' AND scope_id = m.zone_id AND target_type = 'mob' AND target_id = m.mob_id
            AND effect_type = 'stun' AND status = 'active' AND expires_at > now()) AS stun_until,
        (SELECT count(*)::int FROM combat_kill_events) AS kills,
        (SELECT coalesce(sum(quantity), 0)::int FROM world_items WHERE base_item_id = 'rift_mote') AS ground
      FROM overworld_mob_state m WHERE mob_id = ${mob.id} AND zone_id = ${mob.world_zone_id}`;
    demand(state, "the mob is missing");
    const { kills } = state;
    const hp = Number(state.health);
    const stunUntil = Number(state.stun_until);
    demand(Number.isSafeInteger(hp) && Number.isSafeInteger(stunUntil), "the mob state is not a whole number");
    demand(state.ground === seats[0].ground + seats[1].ground, "a drop belongs to neither player");

    const { phase, owner } = judge(seats, kills, hp, stunUntil);
    const totals = ({ bag, bolas, ground }: Seat): Totals => ({ kills, ground, bag, bolas });
    const receipts = await readReceipts(tx);
    return {
      phase,
      seats: { native: totals(seats[0]), web: totals(seats[1]) },
      kills,
      owner,
      receipts: receipts.length,
      digest: digestOf(receipts),
      stunUntil,
      hp,
    };
  });
}

/**
 * True when the players' stored results match. Health, the stun timer and the
 * phase are not compared, since they change while nobody acts.
 */
export function sameProgress(a: Proof, b: Proof): boolean {
  return a.kills === b.kills && a.owner === b.owner && a.receipts === b.receipts && a.digest === b.digest &&
    PLAYERS.every((player) => {
      const [x, y] = [a.seats[player], b.seats[player]];
      return x.kills === y.kills && x.ground === y.ground && x.bag === y.bag && x.bolas === y.bolas;
    });
}
