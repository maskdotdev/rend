// One disposable world played from two seats, its checkpoints and their branches.
// A world owns its checkpoints and a checkpoint owns its branches. This file
// decides who closes what. world.ts supplies the databases and gateways.
import { randomUUID } from "node:crypto";
import { cleanupStack, finishAll, type Character, type LootState, type Mob, type Pool, type World } from "./world";

export type Player = "native" | "web";
export type HuntPhase = "ready" | "stunned" | "dropped" | "collected";
export interface Totals extends LootState { bolas: number }
export interface Proof {
  phase: HuntPhase;
  seats: Record<Player, Totals>;
  kills: number;
  owner: Player | null;
  receipts: number;
  digest: string;
  stunUntil: number;
  hp: number;
}
export interface SharedWorld {
  /** Names this world in reports. Not a secret. */
  id: string;
  seats: Record<Player, World>;
  proof(): Promise<Proof>;
  checkpoint(): Promise<Checkpoint>;
  /** Also closes every checkpoint taken here and all of their branches. */
  close(): Promise<void>;
}
export interface Checkpoint {
  id: string;
  proof: Proof;
  tables: number;
  rows: number;
  atMs: number;
  fork(): Promise<SharedWorld>;
  /** Also closes every branch. */
  close(): Promise<void>;
}
export interface SharedPool {
  open(): Promise<SharedWorld>;
  close(): Promise<void>;
}

type Closable = Pick<Pool, "close">;
/** Throws once the caller no longer wants the result. */
type Alive = () => void;
export interface SeatLogin { token: string; character: Character }
/** One running gateway with its own database. */
export interface Host extends Closable {
  url: string;
  /** The native player, then the web player. */
  logins: [SeatLogin, SeatLogin];
  mob: Mob;
  loot(id: string): Promise<LootState>;
  proof(): Promise<Proof>;
  capture(alive: Alive): Promise<Image>;
}
/** A stored copy of a host that nothing can connect to or change. */
export interface Image extends Closable, Pick<Checkpoint, "proof" | "tables" | "rows" | "atMs"> {
  start(alive: Alive): Promise<Host>;
}

/**
 * Tracks reads and children from the moment they start. Closing refuses new
 * ones, waits for those under way, closes the children, then calls `release`.
 */
function ownership(name: string, parentAlive: Alive, release: () => Promise<void>) {
  const children = new Set<Promise<Closable>>();
  const reads = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const alive = () => {
    parentAlive();
    if (closing) throw Error(`The ${name} is closed`);
  };
  const closeChild = async (child: Promise<Closable>) => {
    // A child that failed to open has already undone its own work.
    const opened = await child.catch(() => undefined);
    await opened?.close();
  };
  const shutDown = () => {
    const cleanup = cleanupStack();
    cleanup.add(release);
    cleanup.add(() => Promise.allSettled(reads));
    cleanup.add(() => finishAll([...children].map(closeChild)));
    return cleanup.run();
  };
  return {
    alive,
    async read<T>(start: () => Promise<T>): Promise<T> {
      alive();
      const reading = start();
      reads.add(reading);
      try {
        return await reading;
      } finally {
        reads.delete(reading);
      }
    },
    /** A closed or failed child is forgotten, so replacing one retains nothing. */
    async open<C extends Closable>(start: () => Promise<C>): Promise<C> {
      alive();
      const child: Promise<C> = start().then(
        (opened) => ({ ...opened, close: () => opened.close().finally(() => children.delete(child)) }),
        (error) => {
          children.delete(child);
          throw error;
        },
      );
      children.add(child);
      return child;
    },
    close: () => (closing ??= shutDown()),
  };
}

export function shareWorld(host: Host, parentAlive: Alive): SharedWorld {
  const owned = ownership("shared world", parentAlive, host.close);
  const proof = () => owned.read(host.proof);
  const seat = ({ token, character }: SeatLogin): World => ({
    url: host.url,
    origin: host.url,
    token,
    character: structuredClone(character),
    mob: structuredClone(host.mob),
    lootState: () => owned.read(() => host.loot(character.id)),
    // A seat can leave while the other keeps playing. Only the world closes.
    async close() {},
  });
  const [native, web] = host.logins;
  return {
    id: randomUUID(),
    seats: { native: seat(native), web: seat(web) },
    proof,
    checkpoint: () => owned.open(async () => shareCheckpoint(await host.capture(owned.alive), owned.alive)),
    close: owned.close,
  };
}

function shareCheckpoint(image: Image, parentAlive: Alive): Checkpoint {
  const owned = ownership("checkpoint", parentAlive, image.close);
  const { proof, tables, rows, atMs } = image;
  return {
    id: randomUUID(),
    proof,
    tables,
    rows,
    atMs,
    fork: () => owned.open(async () => shareWorld(await image.start(owned.alive), owned.alive)),
    close: owned.close,
  };
}

/** Refuses a copy unless its source made no progress while it was taken. */
export async function settledCopy<C extends { proof: Proof }>(
  readSource: () => Promise<Proof>,
  copy: () => Promise<C>,
  sameProgress: (a: Proof, b: Proof) => boolean,
): Promise<C> {
  const before = await readSource();
  const copied = await copy();
  const after = await readSource();
  if (!sameProgress(before, copied.proof) || !sameProgress(copied.proof, after)) {
    throw Error("The shared world changed during the checkpoint. Retry once it has settled");
  }
  return copied;
}
