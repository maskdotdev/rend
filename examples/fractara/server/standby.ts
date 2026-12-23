// Prepares one spare ahead of time, so the next reset need not wait for it.
// The spare lives in this process only. It is handed out once or closed.
const LIFETIME_MS = 60_000;

/** How to make and unmake a spare. */
export interface Source<T> {
  /** A failure must leave nothing behind. An AggregateError means something was. */
  open(): Promise<T>;
  /** Asked again whenever a ready spare is wanted, since it can go bad while waiting. */
  usable(item: T): boolean;
  close(item: T): Promise<void>;
}
/** What the next take() would find. */
export type StandbyStatus = "idle" | "starting" | "ready";
export interface Standby<T> {
  /**
   * Starts a spare unless a good one exists. While the last one is closing,
   * any number of calls start one spare as soon as it has closed.
   */
  prime(): void;
  /** Waits for a spare that is still starting. Without a good one, the caller opens its own. */
  take(): Promise<T | undefined>;
  status(): StandbyStatus;
  /** Interrupts a waiting take(), then waits until the spare is closed. */
  close(): Promise<void>;
}
interface Spare<T> {
  opening: Promise<T>;
  /** Set once it has opened. */
  item?: T;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  /** A take() is waiting for it. */
  claimed: boolean;
  /** Resolves when the spare is dropped, so a claim can stop waiting. */
  dropped: Promise<void>;
  drop(): void;
}

/** The lifetime runs from prime(), since the spare's sessions may be that old. */
export function standby<T extends object>(source: Source<T>, lifetimeMs = LIFETIME_MS): Standby<T> {
  let spare: Spare<T> | undefined;
  // The last dropped spare until it has closed. A failure stays here, which
  // stops further priming and leaves the error for close() to report.
  let discarding: Promise<void> | undefined;
  // prime() was called while discarding. Nothing else asks for a replacement.
  let wanted = false;
  let closing: Promise<void> | undefined;

  const discard = (opening: Promise<T>) => {
    const done = opening.then((item) => source.close(item), (error) => {
      if (error instanceof AggregateError) throw error;
    });
    discarding = done;
    done.then(() => {
      discarding = undefined;
      if (!wanted) return;
      wanted = false;
      prime();
    }, () => {});
  };

  // The clock is checked too, because a busy or sleeping host runs timers late.
  const isGood = ({ item, expiresAt }: Spare<T>) => Date.now() < expiresAt && (!item || source.usable(item));

  const prime = () => {
    if (closing) return;
    if (spare && !isGood(spare)) spare.drop();
    if (spare) return;
    if (discarding) {
      wanted = true;
      return;
    }
    const { promise: dropped, resolve } = Promise.withResolvers<void>();
    const opening = source.open();
    const mine: Spare<T> = {
      opening, dropped, expiresAt: Date.now() + lifetimeMs, claimed: false,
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
    opening.then((item) => (mine.item = item), mine.drop);
  };

  const refuseClosed = () => {
    if (closing) throw Error("The standby is closed");
  };
  const take = async () => {
    refuseClosed();
    const mine = spare;
    if (!mine || mine.claimed) return undefined;
    mine.claimed = true;
    const item = await Promise.race([mine.opening.catch(() => undefined), mine.dropped]);
    refuseClosed();
    if (item && spare === mine && isGood(mine)) {
      spare = undefined;
      clearTimeout(mine.timer);
      return item;
    }
    mine.drop();
    return undefined;
  };

  const shutDown = async () => {
    spare?.drop();
    await discarding;
  };

  return {
    prime,
    take,
    status: () => {
      if (!spare || spare.claimed || !isGood(spare)) return "idle";
      return spare.item ? "ready" : "starting";
    },
    close: () => (closing ??= shutDown()),
  };
}
