// A small world in which time is a number: devices, lines and a server that break in every way the connection has to bear. The
// page's own module and the example server's own rules run in it. Only sockets, clocks and timers are made here.
import { createRules } from "../../examples/server/rules.mjs"

export const EPOCH = 1_800_000_000_000

/** mulberry32: the same numbers for the same seed. */
export function chance(seed) {
  const next = () => {
    seed = seed + 0x6d2b79f5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
  return { next, between: (a, b) => a + (b - a) * next(), odds: share => next() < share, pick: list => list[Math.floor(next() * list.length)] }
}

/** A clock that only moves from one thing that happens to the next. Things at the same moment happen in their order. */
export function createTime() {
  const heap = []
  let at = 0, count = 0
  const before = (a, b) => a.at < b.at || a.at === b.at && a.order < b.order
  function put(one) {
    let i = heap.push(one) - 1
    for (let up; i && before(one, heap[up = i - 1 >> 1]); i = up) { heap[i] = heap[up]; heap[up] = one }
  }
  function take() {
    const first = heap[0], one = heap.pop()
    if (!heap.length) return first
    let i = 0
    for (;;) {
      let next = 2 * i + 1
      if (next + 1 < heap.length && before(heap[next + 1], heap[next])) next++
      if (next >= heap.length || before(one, heap[next])) break
      heap[i] = heap[next]
      i = next
    }
    heap[i] = one
    return first
  }
  return {
    get now() { return at },
    get events() { return count },
    after(ms, run) { const one = { at: at + Math.max(0, ms), order: count++, run }; put(one); return () => { one.run = undefined } },
    /** Lets this much time pass. What waits for a promise goes on in between. */
    async pass(ms) {
      const until = at + ms
      while (heap.length && heap[0].at <= until) {
        const { at: when, run } = take()
        if (!run) continue
        at = when
        run()
        await undefined
      }
      at = until
    },
  }
}

/** The network of one device. `up` and `down` are how long one way takes, and `each` how long the line needs for one message. */
export function createNet(time, random, { up = 40, down = 40, uneven = 0, each = 0 } = {}) {
  const net = { up, down, uneven, each, reachable: true, hangs: false, held: 0, sockets: new Set(),
    /** Nothing passes for this long. Then all of it comes at once, as on a real line. */
    stall(ms) { net.held = Math.max(net.held, time.now + ms) },
    /** The same for the lines that are open now. A new one is fine. */
    lag(ms) { for (const socket of net.sockets) socket.held = time.now + ms },
    /** Every line breaks. Both ends hear of it, or with `silent` neither does. */
    cut(silent) { for (const socket of [...net.sockets]) socket.cut(silent) } }

  /** Joins a page's new socket and the server. `run` runs something in the page and `open` gives the server its end. */
  net.socket = (run, open) => {
    const socket = { held: 0, onopen() {}, onmessage() {}, onclose() {}, onerror() {} }
    let there, dead = false, shut = false // whether the server has it, whether the line is gone, and whether the page closed its end
    const under = [[], []] // what is on its way
    const arrive = side => {
      const queue = under[side]
      if (dead) return
      const held = Math.max(net.held, socket.held)
      if (held > time.now) return time.after(held - time.now, () => arrive(side))
      queue.shift().act()
      if (queue.length) time.after(queue[0].due - time.now, () => arrive(side))
    }
    /** Something goes over the line, `side` 0 to the server and 1 to the page, always behind what went before. */
    const pass = (side, act) => {
      const queue = under[side], due = Math.max((queue.at(-1)?.due ?? 0) + net.each, time.now + (side ? net.down : net.up) + net.uneven * random.next() / 2)
      if (queue.push({ due, act }) === 1) time.after(due - time.now, () => arrive(side))
    }
    const heard = (name, event) => run(() => { if (shut) return; shut = name === "onclose"; socket[name](event) })
    const over = () => { net.sockets.delete(socket) }
    const lost = () => { there?.lost(); there = undefined }

    socket.cut = silent => {
      if (silent) { dead = true; over(); return }
      pass(0, () => { lost(); over() })
      pass(1, () => { heard("onclose", {}) })
    }
    socket.send = text => pass(0, () => there?.hear(text))
    socket.close = () => { if (!shut) { shut = true; pass(0, () => { lost(); over() }) } }
    net.sockets.add(socket)
    // Two ways there and back until it is open. A server that is not there says so, or nobody says anything.
    pass(0, () => pass(1, () => pass(0, () => {
      if (net.hangs) return
      there = net.reachable && !shut ? open({
        send: text => pass(1, () => heard("onmessage", { data: text })),
        close() { pass(1, () => { heard("onclose", { code: 1000, reason: "bye" }); over() }); time.after(1000, lost) }, // it still reads for a moment
        waiting: () => 0,
      }) : undefined
      if (there) pass(1, () => heard("onopen", {}))
      else pass(1, () => { heard("onclose", {}); over() })
    })))
    return socket
  }
  return net
}

/** A server with one game: it does what it is asked, counts how often, and says a number to every player each second. */
export function createServer(time, random, { remember } = {}) {
  const it = { shift: 0, slow: 0, late: 0, up: true, boots: 0, lines: 0, greetings: 0,
    done: new Map(), order: new Map(), ages: [], words: [], wrong: 0, left: 0, // what outlives a restart: how often each thing was done, and in which order
    memory: undefined, counts: new Map(), away: [], last: undefined, // whether a page said that it is out of sight, and what any page said last
    time: () => EPOCH + time.now + it.shift }
  let alive // of this start of the server, so that nothing of the one before goes on
  const cuts = new Set()

  const game = {
    who: ({ player }) => player,
    all: player => ["all", it.counts.get(player) ?? 0],
    ask(player, [, id]) {
      it.done.set(id, (it.done.get(id) ?? 0) + 1)
      const list = it.order.get(player) ?? []
      it.order.set(player, list)
      list.push(id)
      return ["did", id]
    },
    latest(player, [, wrong, asked]) { it.ages.push(time.now - asked); it.wrong = Math.max(it.wrong, time.now - asked - Math.abs(wrong)) },
    left() { it.left++ },
  }
  /** Starts it. What it did is always kept, and with `forget` not what it answered. */
  it.start = ({ forget = false, shift } = {}) => {
    if (shift !== undefined) it.shift = shift
    if (forget || !it.memory) it.memory = { name: `m${++it.boots}`, pages: {} }
    const mine = alive = { rules: createRules({ game, memory: it.memory, remember, time: it.time }) }
    const sweep = () => { if (alive !== mine) return; mine.rules.sweep(); time.after(5000, sweep) }
    sweep()
    it.up = true
    it.since = time.now
  }
  it.stop = (silent = false) => { it.up = false; alive = undefined; for (const cut of [...cuts]) cut(silent); cuts.clear() }
  it.count = player => {
    it.counts.set(player, (it.counts.get(player) ?? 0) + 1)
    alive?.rules.say(player, ["count", it.counts.get(player)])
  }
  it.holds = player => alive?.rules.waiting(player) !== undefined
  /** The server's end of a new line, or nothing when it is down. `cut` breaks the line when the server stops. */
  it.open = (line, cut) => {
    if (!alive) return undefined
    it.lines++
    const mine = alive
    let ready = 0
    const { hear, lost } = mine.rules.open({ ...line, send(text) {
      if (it.late && text.startsWith('["answer"')) return time.after(it.late * random.next(), () => { if (alive === mine) line.send(text) })
      line.send(text)
    } })
    cuts.add(cut)
    return {
      hear(text) {
        if (alive !== mine) return
        if (text.startsWith('["hello"')) it.greetings++
        it.last = JSON.parse(text)[0]
        if (it.last === "away") it.away.push(JSON.parse(text)[1])
        if (it.last === "latest") it.words.push(JSON.parse(text)[2][0]) // also those that are too late for the game
        if (!it.slow && ready <= time.now) return hear(text)
        ready = Math.max(ready, time.now + it.slow * random.next()) // busy, and one thing after another
        time.after(ready - time.now, () => { if (alive === mine) hear(text) })
      },
      lost() { cuts.delete(cut); if (alive === mine) lost() },
    }
  }
  it.start()
  return it
}

/** What a tab keeps when it is loaded again. A doubled tab gets a copy. All of a device have the same time of day. */
export function createStore(random, from) {
  return Object.assign(new Map(from), { wrong: from?.wrong ?? random.between(-1e8, 1e8) })
}

/** One browser tab. It can go out of sight, sleep, be loaded again and be doubled. */
export function createPage({ open, time, random, net, server, player, store = createStore(random), keep = "game", hidden = false, stops = random.odds(0.5), speak, ready, spread }) {
  const { between } = random, born = between(0, 1e6), drift = 1 + random.between(-5e-5, 5e-5)
  const page = { player, store, told: ["connecting"], said: undefined, wrong: [], anew: 0, answers: new Map(), unsure: new Set(), kept: new Map(), sockets: 0, woken: 0, asked: [], went: 0, leftOut: 0,
    dead: false, hidden, asleep: false, woke: time.now, since: undefined, get state() { return link.state } }
  let slept = 0, from = 0, waiting = [], see, back, late // `late` is what came over the line and is not there yet after a sleep
  const run = act => { if (page.dead) return; if (page.asleep) waiting.push(act); else act() }
  const hear = act => { if (page.dead) return; if (late) late.push(act); else act() }

  const link = page.link = open({
    who: { player }, keep, speak, ready, spread,
    url: () => {
      page.sockets++
      let socket
      return socket = net.socket(hear, line => server.open(line, silent => socket.cut(silent)))
    },
    onState(state) { page.told.push(state); page.since = time.now; page.hears?.(state); },
    onAnew() { page.anew++; page.said = undefined },
    onSaid([kind, count]) {
      if (kind === "all" ? page.said !== undefined : count !== page.said + 1) page.wrong.push([page.said, kind, count])
      page.said = count
    },
    onLeft([, id], answer) { page.kept.set(id, answer) },
  }, {
    now: () => (time.now - slept + born) * drift,
    wall: () => EPOCH + time.now + store.wrong,
    random: random.next,
    name: () => Math.floor(random.next() * 1e15).toString(36),
    after(ms, act) {
      let on = true
      const stop = time.after(ms, () => run(() => { if (!on) return; page.woken++; act() }))
      return () => { on = false; stop() }
    },
    store: () => ({ get length() { return store.size }, key: i => [...store.keys()][i], getItem: name => store.get(name),
      setItem: (name, text) => { store.set(name, text) }, removeItem: name => { store.delete(name) } }),
    follow(rest, online) { see = rest; back = online; rest(hidden); return () => {} },
  })

  let named = 0
  const own = Math.floor(random.next() * 1e9)
  return Object.assign(page, {
    /** The player wants something that has to happen. Returns its name. */
    ask() {
      const id = `${player}-${own}-${++named}`
      page.asked.push(id)
      link.ask([1, id]).then(answer => {
        if (page.answers.has(id) || page.unsure.has(id)) page.wrong.push(["twice", id])
        if (answer === undefined) page.unsure.add(id)
        else { page.answers.set(id, answer[1]); if (answer[1] !== id) page.wrong.push(["other", id, answer]) }
      })
      return id
    },
    /** What counts only now, with how wrong the page's clock is at the moment. */
    steer(word = 2) { return link.ask([word, page.link.time() - server.time() || 0, time.now], true).then(went => { page[went ? "went" : "leftOut"]++; return went }) },
    hide() { page.hidden = true; run(() => see(true)) },
    /** The device wakes and the page is seen. Either may come first. */
    show() { page.hidden = false; page.woke = time.now; if (page.asleep && random.odds(0.5)) page.thaw(() => see(false)); else { page.thaw(); see(false) } },
    online: () => run(() => back()),
    /** Nothing of the page runs, as in a pocket or under a closed lid. On some devices even its clock stands still. */
    freeze() { if (!page.asleep) { page.asleep = true; late ??= []; from = time.now } },
    thaw(first = () => {}) {
      if (!page.asleep) return
      page.asleep = false
      if (stops) slept += time.now - from
      page.woke = time.now
      const due = waiting
      waiting = []
      first()
      for (const act of due) run(act)
      // A device's network wakes a little later than its timers.
      time.after(between(0, 300), () => { if (page.asleep || !late) return; const heard = late; late = undefined; for (const act of heard) hear(act) })
    },
    /** The tab is closed. Its line ends, and nobody hears from it again. */
    leave() { page.dead = true; link.close() },
  })
}
