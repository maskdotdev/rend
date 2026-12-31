// A connection that looks after itself. It notices a line that died without a word, comes back, sends again what must happen
// until the server has answered, and leaves out what is worth nothing late. docs/connection.md has the rules of both sides.
// It runs in a page and in Node and knows nothing of a game.
import { createClock } from "./clock.mjs";

const BUSY = 250, IDLE = 5000; // between two pings, after something was sent and otherwise. The server hangs up after 30 seconds of silence
const PATIENCE = 8000, LONGEST = 30_000; // a line that is silent this long is dead. A new one gets more after each that failed
const SOON = 4000; // the same after a sleep, when it probably is
const SPREAD = 2000, SELDOM = 15_000; // the longest wait before the first attempt to come back, and before a later one
const HELD = 10_000; // a line that worked this long and answered was a good one
const LATE = 1000; // what is `latest` is worth nothing after this
const DAY = 24 * 3_600_000; // a server remembers its answers this long if it does not say otherwise. Nothing older than half of it is sent again
const NAP = 1000, SET = 500; // the page slept if a timer comes this late, or if its two clocks came apart this much
const MOST = 10_000; // of what the server said, waiting for a game that takes nothing
const WENT = Promise.resolve(true), LEFT = Promise.resolve(false);

/** Turns frames into what goes over the line. Pass another function as `speak` for a server that speaks something else.
 *  `tell` gets every frame for the server, and `hear` takes every frame from it. It also takes `["time", server, asked]` from one
 *  that tells its time somewhere else than in a pong, with `asked` from performance.now() if it was an answer. `gone(code, reason)`
 *  is for a server that only says why when it hangs up. */
const json = (send, hear) => ({ tell: frame => send(JSON.stringify(frame)), got: data => hear(JSON.parse(data)) });

/** What the connection needs from the device. A test passes its own. */
const device = {
  now: () => performance.now(),
  wall: () => Date.now(),
  random: () => Math.random(),
  // crypto.randomUUID is missing on a page without https, such as one that a phone opens from the computer beside it.
  name: () => Array.from(crypto.getRandomValues(new Uint32Array(4)), word => word.toString(36)).join(""),
  after(ms, run) { const id = setTimeout(run, ms); return () => clearTimeout(id); },
  socket: url => new WebSocket(String(new URL(url, globalThis.location?.href)).replace(/^http/, "ws")),
  store() { try { return globalThis.sessionStorage; } catch { return undefined; } }, // a page may be forbidden to keep anything
  /** Says when the page goes out of sight or comes back, and when the network does. */
  follow(rest, back) {
    if (!globalThis.document) return;
    const see = () => rest(document.hidden);
    document.addEventListener("visibilitychange", see);
    addEventListener("online", back);
    see();
    return () => { document.removeEventListener("visibilitychange", see); removeEventListener("online", back); };
  },
};

/** What must happen and has no answer yet. With `keep` it outlives a reload of the page, one entry for each. */
function createWaiting(keep, store) {
  const pages = new Map(), key = one => `${keep} ${one.page} ${one.n}`;
  const tried = run => { try { return keep && store ? run() : undefined; } catch { return undefined; } }; // a full or closed store keeps nothing
  function add(one) {
    if (!pages.has(one.page)) pages.set(one.page, new Map());
    pages.get(one.page).set(one.n, one);
  }
  tried(() => {
    const list = [];
    for (let i = 0; i < store.length; i++) {
      const name = store.key(i);
      if (!name.startsWith(keep + " ")) continue;
      const [page, n, more] = name.slice(keep.length + 1).split(" ");
      if (more) continue; // of a longer name
      list.push({ page, n: Number(n), left: true, ...JSON.parse(store.getItem(name)) });
    }
    list.sort((a, b) => a.asked - b.asked || a.n - b.n).forEach(add);
  });
  return {
    add,
    all: () => [...pages.values()].flatMap(own => [...own.values()]),
    save(one) { tried(() => store.setItem(key(one), JSON.stringify({ what: one.what, asked: one.asked, sent: one.sent, memory: one.memory }))); },
    /** Takes it out and returns it, or nothing if it is not here anymore. */
    take(page, n) {
      const own = pages.get(page), one = own?.get(n);
      if (!one) return undefined;
      own.delete(n);
      tried(() => store.removeItem(key(one)));
      return one;
    },
    /** Everything up to here has its answer. Only the page that asked can say so. It may still be open, when somebody doubled it. */
    upto: one => one.left ? 0 : pages.get(one.page).keys().next().value - 1,
  };
}

/** Opens the connection. `url` leads to the server, or makes its socket. `who` goes to the server with every greeting, and a
 *  function is asked each time. `onState` hears of each change, `onAnew` that everything comes again, `onSaid` what the server
 *  says and `onLeft` what became of a request of the page before a reload. While `ready` says no, what the server says waits.
 *  `spread` is the longest wait before the first attempt to come back. */
export function open({ url, who, keep, spread = SPREAD, speak = json, onState, onAnew, onSaid, onLeft, ready = () => true }, use = device) {
  const { now, wall } = use, page = use.name(), clock = createClock(now), newest = new Map(), inbox = [];
  const waiting = createWaiting(keep, use.store?.());
  let state = "connecting", line, last = 0, pings = 0, tries = 0;
  let take = true; // the player asked for this page
  let session, heard = 0, memory, old; // what the server says is one long row, the name of what it remembers and when that is too old
  let away, over = false, apart = wall() - now(), woke = -Infinity;
  let due, stop, cancel; // when it looks after itself next, what stops that, and what stops the next attempt

  function change(next, detail) {
    if (next === state) return;
    state = next;
    onState?.(next, detail);
  }

  // Lines

  // Behind a welcome may come a lot at once. A slow line would never get through if each attempt ended as soon as the last.
  const patience = () => line?.sure ? PATIENCE : Math.min(LONGEST, PATIENCE * 2 ** Math.max(0, tries - 1));

  /** Until when a ping needs its pong, whatever else comes. Without one nobody knows whether the server still hears this page. */
  const owed = ({ sure, ping }) => ping.at + LONGEST * (sure ? 1 : 2 ** Math.min(2, Math.max(0, tries - 1)));

  async function connect() {
    cancel?.();
    const before = line, mine = line = { pinged: -Infinity, early: [] };
    mine.limit = now() + patience();
    watch();
    before?.socket?.close();
    try {
      const greeting = typeof who === "function" ? await who() : who;
      if (line !== mine) return;
      const socket = mine.socket = typeof url === "function" ? url() : use.socket(url);
      const speech = speak(data => socket.send(data), frame => hear(mine, frame));
      mine.tell = frame => attempt(() => speech.tell(frame));
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (line !== mine) return;
        mine.greeted = now();
        mine.tell(["hello", { ...greeting, page, take, session, heard }]);
      };
      socket.onmessage = ({ data }) => { if (line === mine) attempt(() => speech.got(data)); };
      socket.onclose = ({ code, reason }) => {
        if (line === mine) attempt(() => speech.gone?.(code, reason));
        lose(mine);
      };
      socket.onerror = () => lose(mine);
    } catch (error) {
      console.error(error);
      lose(mine);
    }
  }

  function drop() {
    const mine = line;
    line = undefined;
    watch();
    mine?.socket?.close();
    leave();
  }

  /** Nothing that waits to be the newest goes out anymore. */
  function leave() {
    for (const { done } of newest.values()) done(false);
    newest.clear();
  }

  function lose(mine, end, why) {
    if (line !== mine) return;
    drop();
    over = !!end;
    change(end ?? (state === "connecting" ? state : "returning"), why);
    if (over || away || line) return;
    // Pages that lost their line together do not come back together. One that somebody just looked at again is alone.
    const wait = now() - woke < SOON + NAP ? 0 : use.random() * Math.min(SELDOM, (tries ? Math.max(spread, BUSY) : spread) * 2 ** tries);
    woke = -Infinity;
    tries++;
    cancel = use.after(wait, connect);
  }

  /** What no longer fits together comes afresh with another line. */
  function attempt(run) {
    try { run(); }
    catch (error) {
      console.error(error);
      session = undefined;
      inbox.length = 0; // an answer in it comes again, because its request still waits
      if (line) lose(line);
    }
  }

  // Frames

  /** Says whether it went out. The translation may have failed on it, and then the line is gone. */
  function tell(frame) {
    const mine = line;
    mine.tell(frame);
    if (line !== mine) return false;
    if (!mine.busy) {
      mine.busy = true;
      watch();
    }
    return true;
  }

  function ping() {
    const at = now();
    line.ping ??= { k: ++pings, at };
    line.pinged = at;
    line.busy = false;
    line.limit = Math.min(line.limit, at + patience());
    line.tell(["ping", line.ping.k, heard]);
    watch();
  }

  function send(one) {
    one.sent ??= wall();
    one.memory = memory;
    waiting.save(one);
    tell(["ask", one.page, one.n, waiting.upto(one), one.what]);
  }

  function settle(page, n, answer) {
    const one = waiting.take(page, n);
    if (one?.left) onLeft?.(one.what, answer);
    else one?.done(answer);
  }

  function welcome(mine, given) {
    const at = now();
    clock.note(given.time, mine.greeted);
    if (!given.session || given.session !== session) {
      session = given.session;
      heard = 0;
      inbox.push(["anew"]);
    }
    // A greeting of several steps may bring news before it is over.
    for (const frame of mine.early.splice(0)) {
      heard++;
      inbox.push(frame);
    }
    memory = given.memory;
    old = (given.keeps ?? DAY) / 2;
    take = false;
    mine.since = at;
    mine.limit = Infinity;
    for (const one of waiting.all()) {
      // It may have been done, and this server could not tell. Nobody knows, and the game has to look.
      if (one.sent && (!memory || one.memory !== memory || wall() - one.sent > old)) inbox.push(["answer", one.page, one.n]);
      else send(one);
      if (line !== mine) return;
    }
    if (away) mine.tell(["away", true]);
    else ping();
    if (line === mine) change("connected");
  }

  function hear(mine, frame) {
    if (line !== mine) return;
    const at = now(), [kind, first, second] = frame;
    if (kind === "time") clock.note(first, second);
    if (kind === "over") return lose(mine, first === "elsewhere" ? first : "refused", first);
    if (mine.since === undefined) {
      if (kind === "welcome") welcome(mine, first);
      else if (kind === "say") put(mine.early, frame);
      return pump();
    }
    mine.limit = mine.ping ? Math.min(at + patience(), owed(mine)) : Infinity;
    if (mine.sure && at - mine.since > HELD) tries = 0;
    if (kind === "pong") {
      if (first !== mine.ping?.k) return;
      clock.note(second, mine.ping.at);
      mine.ping = undefined;
      mine.limit = Infinity;
      mine.sure = true;
      release();
      watch();
    } else if (kind === "say" || kind === "answer") {
      if (kind === "say") heard++;
      put(inbox, frame);
      pump();
    }
  }

  function put(list, frame) {
    if (list.push(frame) > MOST) throw Error("The game takes too little of what the server says. It gets everything anew.");
  }

  function pump() {
    while (inbox.length && ready()) {
      const [kind, first, n, answer] = inbox.shift();
      if (kind === "say") onSaid?.(first);
      else if (kind === "answer") settle(first, n, answer);
      else onAnew?.();
    }
  }

  // What only the newest of counts. A ping passes everything that was sent before it, so while one is overdue, the line is full.

  const full = () => line.ping && now() - line.ping.at > 1.5 * clock.trip + 150;

  function release() {
    for (const [word, { what, at, since, done }] of newest) {
      const late = now() - since >= LATE;
      if (!late && full()) return;
      newest.delete(word);
      done(!late && tell(["latest", at, what]));
    }
  }

  /** Whatever waits from now on is the newest of its word, and goes out behind the others. */
  function replace(word) {
    newest.get(word)?.done(false);
    newest.delete(word);
  }

  // Sleep and sight

  /** The page slept, or somebody looks at it again. Whoever is still there answers soon. */
  function wake() {
    const at = now(), off = wall() - at;
    if (Math.abs(off - apart) > SET) clock.forget();
    apart = off;
    woke = at;
    if (line?.since === undefined) return;
    line.ping = undefined;
    line.limit = at + SOON;
    ping();
  }

  const next = () => line.pinged + (line.busy && !line.ping ? BUSY : IDLE);

  /** Sleeps until there is something to do, so that an idle page hardly wakes a phone. */
  function watch() {
    stop?.();
    stop = undefined;
    if (away || !line) return;
    const at = now();
    due = Math.max(at, Math.min(line.limit, line.since === undefined ? Infinity : next(), newest.size ? newest.values().next().value.since + LATE : Infinity));
    stop = use.after(Math.ceil(due - at), look); // a timer that rings early would only be wound again
  }

  function look() {
    const at = now();
    if (at - due > NAP || Math.abs(wall() - at - apart) > SET) wake();
    if (!line) return;
    if (at >= line.limit) return lose(line);
    if (line.since !== undefined) {
      if (at >= next()) ping();
      release();
    }
    watch();
  }

  function rest(value) {
    if (over === "closed" || value === away) return;
    away = value;
    if (away) leave();
    if (line?.since !== undefined) line.tell(["away", away]);
    watch();
    if (away) cancel?.();
    else back();
  }

  function back() {
    if (away || over) return;
    wake();
    if (line?.since !== undefined) return;
    tries = 0;
    connect();
  }

  const unfollow = use.follow?.(rest, back);
  if (!line && !away) rest(false);

  return {
    get state() { return state; },
    /** Resolves with the server's answer, or with undefined if nobody knows whether it happened. One that is `latest` has no
     *  answer and is left out when the line is gone. While the line is full, the newest that begins with the same word waits. It
     *  resolves with whether it went out. */
    ask(what, latest = false) {
      if (latest && (away || line?.since === undefined)) return LEFT;
      if (ArrayBuffer.isView(what)) what = [...what];
      if (!latest) return new Promise(done => {
        const one = { page, n: ++last, what, asked: wall(), done };
        waiting.add(one);
        if (line?.since !== undefined) send(one);
        else waiting.save(one);
      });
      const at = Math.round(clock.time()), first = newest.keys().next().value === what[0];
      replace(what[0]);
      if (!full()) {
        release();
        if (line?.since === undefined) return LEFT;
        if (!newest.size) return tell(["latest", at, what]) ? WENT : LEFT;
      }
      return new Promise(done => {
        newest.set(what[0], { what, at, since: now(), done });
        if (first || newest.size === 1) watch();
      });
    },
    /** The player wants to play on this page, now. */
    retry() {
      if (state === "connected" || over === "closed") return;
      over = false;
      take = true;
      tries = 0;
      if (state !== "connecting") change("returning");
      if (!away) connect();
    },
    /** The server's time in milliseconds, or undefined before it has answered. */
    time: () => clock.time(),
    /** How many milliseconds are left until a moment of the server. */
    until: moment => Math.max(0, moment - clock.time()),
    /** Hands over what waited for `ready`. */
    pump: () => attempt(pump),
    /** Tells the connection that nobody looks, where there is no page to see it. */
    rest,
    close() {
      over = "closed";
      drop();
      cancel?.();
      unfollow?.();
    },
  };
}

/** Gives the adapter of a page `open`. While the game's own queue is half full, what the server says waits outside. */
export const withConnection = adapter => link => {
  const lines = new Set(), { room } = link, all = room();
  let tick;
  link.onTick(() => {
    for (const line of lines) line.pump();
    tick?.();
  });
  adapter({ ...link,
    onTick(handler) {
      if (tick || typeof handler !== "function") throw Error("Pass one function to onTick.");
      tick = handler;
    },
    open(options) {
      const line = open({ ready: () => 2 * room() >= all, ...options }), { close } = line;
      lines.add(line);
      line.close = () => { lines.delete(line); close(); };
      return line;
    } });
};
