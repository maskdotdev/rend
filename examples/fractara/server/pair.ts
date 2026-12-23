// Two players' sessions with one shared world. Each seat keeps its own gateway,
// facts and history. They share only who is online and how far the win has come,
// and both are read from the facts each seat's own session published.
import { Encounter, Tag, type EncounterCheckpoint, type Inspection, type Notice } from "./encounter";
import type { FractaraCatalog } from "./projection";
import type { Player, SharedWorld } from "./shared";

const PLAYERS = ["native", "web"] as const;
const PARTNER = { native: "web", web: "native" } as const;
/** `DuoView.hero` handles. Native is always Rowan and web is always Briar. */
const HERO = {
  native: { together: 4, waiting: 6 },
  web: { together: 5, waiting: 7 },
} as const;
const Win = { NONE: 0, DROPPED: 1, COLLECTED: 2 } as const;
/** The game's reset request. It needs a fresh world, so the worker replaces the whole pair. */
const RESET = 5;

/** What a branch needs to continue both histories in a fork of the same world. */
export interface PairPrefix {
  seats: Record<Player, EncounterCheckpoint>;
  winner: Player | null;
  collected: boolean;
}

interface Session {
  game: Encounter;
  /** Joined, and not lost since. */
  online: boolean;
  /** Settles once the latest start or action has. Never rejects. */
  work: Promise<unknown>;
}

/** An action can still be connecting, so whatever it opened after the first close is closed too. */
async function end({ game, work }: Session): Promise<void> {
  try {
    await game.close();
  } finally {
    await work;
    await game.close();
  }
}

/**
 * The caller runs everything but `inspect` one at a time, except that both
 * seats may join together. The world belongs to the caller and is never closed.
 */
export class Pair {
  private sessions: Record<Player, Session | null> = { native: null, web: null };
  /** The win outlives the winner's session, so a new client on that seat resumes it. */
  private winner: Player | null = null;
  private collected = false;
  private closed = false;

  constructor(
    readonly world: SharedWorld,
    private readonly catalog: FractaraCatalog,
    private readonly emit: (seat: Player, notice: Notice) => void,
    /** Replaced only by tests. */
    private readonly parts?: ConstructorParameters<typeof Encounter>[3],
  ) {}

  /** As in `Encounter`, a failed join is an OFFLINE notice. The seat stays attached and can reconnect. */
  async join(seat: Player, prefix?: EncounterCheckpoint): Promise<void> {
    if (this.closed) throw new Error("The pair is closed");
    if (this.sessions[seat]) throw new Error(`The ${seat} seat is already attached`);
    const pool = { open: async () => this.world.seats[seat], close: async () => {} };
    const duo = { hero: () => this.hero(seat), partnerWin: () => this.partnerWin(seat) };
    const notify = (notice: Notice) => this.notify(seat, session, notice);
    const game = new Encounter(pool, this.catalog, notify, this.parts, duo);
    const session: Session = { game, online: false, work: Promise.resolve() };
    this.sessions[seat] = session;
    await this.track(session, game.start(prefix));
  }

  /** Throws unless both seats end up online. The caller then closes the pair. */
  async joinBoth(prefixes?: Record<Player, EncounterCheckpoint>): Promise<void> {
    await Promise.all(PLAYERS.map((seat) => this.join(seat, prefixes?.[seat])));
    for (const seat of PLAYERS) await this.requireOnline(seat);
  }

  /** Gives a seat that was joined ahead of time to its player. */
  adopt(seat: Player, prefix: EncounterCheckpoint): void {
    const session = this.sessions[seat];
    if (!session) throw new Error(`The ${seat} seat is not attached`);
    session.game.adopt(prefix);
  }

  isAttached(seat: Player): boolean {
    return this.sessions[seat] !== null;
  }

  isOnline(seat: Player): boolean {
    return this.sessions[seat]?.online ?? false;
  }

  /** Detaches at once, so nothing the old session still says reaches either client. */
  async leave(seat: Player): Promise<void> {
    const session = this.sessions[seat];
    if (!session) return;
    this.sessions[seat] = null;
    this.refresh(PARTNER[seat]);
    await end(session);
  }

  async act(seat: Player, pending: number, target: number, serial: number): Promise<void> {
    if (pending === RESET) throw new Error("A shared reset needs a new pair");
    const session = this.sessions[seat];
    if (!session) throw new Error(`The ${seat} seat is not attached`);
    await this.track(session, session.game.act(pending, target, serial));
  }

  /** A refused reset still consumes the player's serial. */
  async refuseReset(seat: Player, serial: number, reason: string): Promise<void> {
    const session = this.sessions[seat];
    if (session) await this.track(session, session.game.act(RESET, 0, serial, reason));
  }

  /** Null while nobody is attached to the seat. */
  async inspect(seat: Player): Promise<(Inspection & { partner: boolean; world: string }) | null> {
    const session = this.sessions[seat];
    if (!session) return null;
    const inspection = await session.game.inspect();
    return { ...inspection, partner: this.isOnline(PARTNER[seat]), world: this.world.id };
  }

  /** A detached copy. Throws unless both seats are online with nothing in progress. */
  checkpoint(): PairPrefix {
    const { native, web } = this.sessions;
    if (!native || !web) throw new Error("A shared checkpoint needs both seats attached");
    const seats = { native: native.game.checkpoint(), web: web.game.checkpoint() };
    return { seats, winner: this.winner, collected: this.collected };
  }

  observations() {
    const { native, web } = this.sessions;
    if (!native || !web) throw Error("Both players must be connected.");
    return { native: native.game.observation(), web: web.game.observation() };
  }

  /**
   * Joins both seats to a fork and continues their histories. Closes the pair and
   * throws if either cannot join, or if a seat shows a win the prefix does not have.
   */
  async restore(prefix: PairPrefix, stunUntil = 0): Promise<void> {
    const { sessions } = this;
    if (this.closed || sessions.native || sessions.web || this.winner) throw new Error("Only a new pair can be restored");
    const { seats, winner, collected } = structuredClone(prefix);
    if (collected && !winner) throw Error("A collected drop needs an owner.");
    // Set first, because a seat whose partner won may find no mob to wait for.
    this.winner = winner;
    this.collected = collected;
    try {
      await this.joinBoth(seats);
      if (this.winner !== winner || this.collected !== collected) throw new Error("The fork shows a different win");
      if (stunUntil > Date.now()) await Promise.all(PLAYERS.map(seat => sessions[seat]!.game.waitForStun()));
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const sessions = Object.values(this.sessions);
    // Detached together, so neither client hears the other one leave.
    this.sessions = { native: null, web: null };
    const endings = await Promise.allSettled(sessions.map((session) => session && end(session)));
    for (const ending of endings) if (ending.status === "rejected") throw ending.reason;
  }

  private track(session: Session, work: Promise<void>): Promise<void> {
    session.work = work.catch(() => {});
    return work;
  }

  private notify(seat: Player, session: Session, notice: Notice): void {
    // An old session can still finish something after its seat was left or taken again.
    if (this.sessions[seat] !== session) return;
    const shared = this.learn(seat, session, notice);
    this.emit(seat, notice);
    if (shared) this.refresh(PARTNER[seat]);
  }

  /** Returns whether the notice can change what the partner sees. */
  private learn(seat: Player, session: Session, { tag, value }: Notice): boolean {
    switch (tag) {
      // Sent only by a join that succeeded.
      case Tag.READY:
        session.online = true;
        return true;
      case Tag.CONNECTING:
      case Tag.OFFLINE:
        session.online = false;
        return true;
      // A seat is only ever shown its own reward. An expired drop, sent as zero, still was a win.
      case Tag.DROP:
      case Tag.BAG:
        if (value === 0) return false;
        this.winner = seat;
        this.collected ||= tag === Tag.BAG;
        return true;
      default:
        return false;
    }
  }

  private refresh(seat: Player): void {
    this.sessions[seat]?.game.refreshPartner();
  }

  private hero(seat: Player): number {
    return this.isOnline(PARTNER[seat]) ? HERO[seat].together : HERO[seat].waiting;
  }

  private partnerWin(seat: Player): 0 | 1 | 2 {
    if (this.winner !== PARTNER[seat]) return Win.NONE;
    return this.collected ? Win.COLLECTED : Win.DROPPED;
  }

  private async requireOnline(seat: Player): Promise<void> {
    if (this.isOnline(seat)) return;
    const inspection = await this.sessions[seat]?.game.inspect();
    throw new Error(`The ${seat} seat could not rejoin: ${inspection?.error ?? "it left"}`);
  }
}
