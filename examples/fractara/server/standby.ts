// Opens one spare world ahead of time, so the next reset need not wait for it.
// The spare lives in this process only. It is handed out once or closed.
import type { SharedPool, SharedWorld } from "./shared";
import { finishAll } from "./world";

const LIFETIME_MS = 60_000;

/** What the next open() would find. */
export type StandbyStatus = "idle" | "starting" | "ready";
export interface StandbyPool extends SharedPool {
  /** Starts a spare unless one exists, is being claimed, or is still closing. */
  prime(): void;
  status(): StandbyStatus;
}
interface Spare {
  opening: Promise<SharedWorld>;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  ready: boolean;
  /** An open() is waiting for it. */
  claimed: boolean;
  /** Resolves when the spare is dropped, so a claim can stop waiting. */
  dropped: Promise<void>;
  drop(): void;
}

/**
 * The lifetime runs from prime(), since the world's sessions may be that old.
 * `pool` must own every world it opens. Close this wrapper instead of `pool`,
 * which cannot tell the wrapper that a waiting spare has gone.
 */
export function standby(pool: SharedPool, lifetimeMs = LIFETIME_MS): StandbyPool {
  let spare: Spare | undefined;
  // The last dropped spare until it has closed. A failure stays here, which
  // stops further priming and leaves the error for close() to report.
  let discarding: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  const discard = (opening: Promise<SharedWorld>) => {
    const done = opening.then((world) => world.close(), (error) => {
      // A failed open has undone its own work. An aggregate means it could not.
      if (error instanceof AggregateError) throw error;
    });
    discarding = done;
    done.then(() => (discarding = undefined), () => {});
  };

  const prime = () => {
    if (spare || discarding || closing) return;
    const { promise: dropped, resolve } = Promise.withResolvers<void>();
    const expiresAt = Date.now() + lifetimeMs;
    const opening = pool.open();
    const mine: Spare = {
      opening, dropped, expiresAt, ready: false, claimed: false,
      timer: setTimeout(() => mine.drop(), lifetimeMs),
      drop() {
        if (spare !== mine) return;
        spare = undefined;
        clearTimeout(mine.timer);
        discard(opening);
        resolve();
      },
    };
    spare = mine;
    opening.then(() => (mine.ready = true), mine.drop);
  };

  const open = async () => {
    const mine = spare;
    if (!mine || mine.claimed) return pool.open();
    mine.claimed = true;
    const world = await Promise.race([mine.opening.catch(() => undefined), mine.dropped]);
    // The clock is checked too, because a busy or sleeping host runs timers late.
    if (world && spare === mine && Date.now() < mine.expiresAt) {
      spare = undefined;
      clearTimeout(mine.timer);
      return world;
    }
    mine.drop();
    return pool.open();
  };

  const shutDown = () => {
    // Closing the pool first interrupts a spare that is still starting.
    const closed = pool.close();
    spare?.drop();
    return finishAll([closed, discarding]);
  };

  return {
    prime,
    open,
    status: () => {
      if (!spare || spare.claimed || Date.now() >= spare.expiresAt) return "idle";
      return spare.ready ? "ready" : "starting";
    },
    close: () => (closing ??= shutDown()),
  };
}
