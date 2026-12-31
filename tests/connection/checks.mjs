// What the connection promises, each promise as a check that takes the module's `open`. hours.mjs runs them with the real one
// and faults.mjs with one that has a fault, which has to be found.
import assert from "node:assert/strict"
import { createClock } from "../../platform/web/clock.mjs"
import { chance, createNet, createPage, createServer, createStore, createTime, EPOCH } from "./world.mjs"

const MINUTE = 60_000, HOUR = 60 * MINUTE

function world(open, seed, { server: settings, ...line } = {}) {
  const random = chance(seed), time = createTime(), server = createServer(time, random, settings)
  const net = more => createNet(time, random, { ...line, ...more })
  const page = (player, more = {}) => createPage({ open, time, random, server, player, net: net(), ...more })
  return { random, time, server, net, page, pass: ms => time.pass(ms) }
}
/** Lets the server say a number to a player every `ms`. */
const counts = ({ time, server }, player, ms = 1000, end = Infinity) => { const again = () => { if (time.now > end) return; server.count(player); time.after(ms, again) }; time.after(ms, again) }
/** Everything was done once, and the page knows it. */
function once(server, page) {
  for (const id of page.asked) assert.equal(server.done.get(id) ?? 0, 1, `${id} was done ${server.done.get(id) ?? 0} times`)
  assert.deepEqual(page.wrong, [])
  assert.deepEqual([...page.answers.keys()].sort(), [...page.asked].sort(), "every request has its answer")
}

// 1

async function twoPages(open) {
  for (const way of [0, 40, 100, 400]) {
    const w = world(open, way, { up: way, down: way }), first = w.page("ann")
    counts(w, "ann")
    await w.pass(5000)
    const second = w.page("ann")
    await w.pass(20 * MINUTE)
    assert.deepEqual([first.sockets, second.sockets, first.told, second.told], [1, 1, ["connecting", "connected", "elsewhere"], ["connecting", "connected"]], `${2 * way} ms`)
    first.hide(); await w.pass(100); first.show() // to look at it is not to ask for it
    await w.pass(MINUTE)
    assert.deepEqual([first.state, second.state, first.sockets], ["elsewhere", "connected", 1])
    first.link.retry()
    await w.pass(10 * MINUTE)
    assert.deepEqual([first.state, second.state, first.sockets, second.sockets], ["connected", "elsewhere", 2, 1])
  }
}

async function tookWhileAsleep(open) {
  const w = world(open, 2), first = w.page("ann")
  await w.pass(3000)
  first.hide(); first.freeze()
  await w.pass(MINUTE)
  const second = w.page("ann")
  await w.pass(3000)
  first.show()
  await w.pass(5 * MINUTE)
  assert.deepEqual([first.state, second.state, first.sockets, second.sockets], ["elsewhere", "connected", 2, 1])
}

async function otherPageIsGone(open) {
  // The player closed the page that took them, so the old one just goes on when they look at it.
  const w = world(open, 3), first = w.page("ann")
  await w.pass(3000)
  first.hide(); first.freeze()
  await w.pass(MINUTE)
  const second = w.page("ann")
  await w.pass(3000)
  second.leave()
  await w.pass(11 * MINUTE)
  first.show()
  await w.pass(3000)
  assert.deepEqual([first.state, first.anew], ["connected", 2])
}

// 2

async function askedWhileItBreaks(open) {
  // The line breaks at every moment of a request: on its way, just done, with the answer on its way.
  for (let after = 0; after < 400; after += 7) for (const silent of [false, true]) {
    const w = world(open, after, { up: 60, down: 60 }), net = w.net(), page = w.page("ann", { net })
    await w.pass(2000)
    page.ask(); page.ask()
    await w.pass(after)
    net.cut(silent)
    page.ask()
    await w.pass(MINUTE)
    once(w.server, page)
  }
}

async function lateFromTheOldLine(open) {
  // The old line was only slow. What it still brings arrives while the page comes back with another one, or after it.
  for (let ms = 7000; ms < 14_000; ms += 90) for (const all of [false, true]) {
    const w = world(open, ms), net = w.net(), page = w.page("ann", { net })
    await w.pass(2000)
    if (all) net.stall(ms); else net.lag(ms)
    for (let i = 0; i < 20; i++) page.ask()
    for (let i = 0; i < 30; i++) { await w.pass(1000); page.ask() }
    await w.pass(MINUTE)
    once(w.server, page)
    assert.deepEqual(w.server.order.get("ann"), page.asked, "in their order")
  }
}

async function reloaded(open) {
  for (let after = 0; after < 400; after += 13) for (const how of ["asks", "is offline"]) {
    const w = world(open, after, { up: 60, down: 60 }), net = w.net(), store = createStore(w.random), first = w.page("ann", { net, store })
    await w.pass(2000)
    if (how === "is offline") { net.reachable = false; net.cut(); await w.pass(500) }
    const id = first.ask()
    await w.pass(after)
    first.leave()
    net.reachable = true
    const second = w.page("ann", { store }), own = second.ask()
    await w.pass(20_000)
    assert.deepEqual([w.server.done.get(id), w.server.done.get(own), store.size], [1, 1, 0], `${how}, loaded again after ${after} ms`)
    const heard = first.answers.has(id) ? [] : [[id, ["did", id]]]
    assert.deepEqual([...second.kept], heard)
  }
}

async function doubled(open) {
  // The browser copies what a tab keeps when somebody doubles the tab.
  const w = world(open, 7), net = w.net(), store = createStore(w.random), first = w.page("ann", { net, store })
  await w.pass(2000)
  net.reachable = false; net.cut()
  await w.pass(100)
  first.ask(); first.ask()
  const second = w.page("ann", { store: createStore(w.random, store) })
  for (let i = 0; i < 5; i++) second.ask()
  await w.pass(5000)
  net.reachable = true
  first.link.retry()
  await w.pass(MINUTE)
  second.link.retry()
  await w.pass(MINUTE)
  for (const page of [first, second]) once(w.server, page)

  // The copy has an answer that the first page still waits for, and must not tell the server that it is no longer needed.
  for (let after = 100; after < 600; after += 20) {
    const w = world(open, after), net = w.net(), first = w.page("ann", { net })
    await w.pass(2000)
    net.reachable = false; net.cut()
    await w.pass(100)
    for (let i = 0; i < 4; i++) first.ask()
    const other = w.net(), copy = w.page("ann", { net: other, store: createStore(w.random, first.store) })
    w.server.late = 400
    await w.pass(240 + after)
    other.cut()
    await w.pass(20_000)
    net.reachable = true
    first.link.retry()
    await w.pass(MINUTE)
    once(w.server, first)
    assert.equal(copy.kept.size, 4)
  }
}

async function forgetful(open) {
  // A server that lost its answers cannot tell a repeated request from a new one. Nothing may happen twice, and nobody pretends.
  let unsure = 0
  for (let after = 0; after < 300; after += 11) {
    const w = world(open, after, { up: 60, down: 60 }), page = w.page("ann")
    await w.pass(2000)
    page.ask(); page.ask()
    await w.pass(after)
    w.server.stop()
    page.ask() // cannot have been sent, so it is
    await w.pass(1000)
    w.server.start({ forget: true })
    await w.pass(MINUTE)
    unsure += page.unsure.size
    for (const id of page.asked) assert((w.server.done.get(id) ?? 0) <= 1)
    assert.equal(page.answers.size + page.unsure.size, 3)
    for (const id of page.answers.keys()) assert.equal(w.server.done.get(id), 1)
  }
  assert(unsure > 0)
}

// 3

async function silence(open) {
  const w = world(open, 11), net = w.net(), page = w.page("ann", { net })
  counts(w, "ann")
  await w.pass(MINUTE)
  net.cut(true)
  await w.pass(17_000)
  assert.deepEqual([page.state, page.sockets, page.told.slice(-2)], ["connected", 2, ["returning", "connected"]])
  assert.deepEqual(page.wrong, [])
}

async function sleepIsNoSilence(open) {
  for (const stops of [false, true]) {
    const w = world(open, 12), page = w.page("ann", { stops })
    counts(w, "ann")
    await w.pass(MINUTE)
    for (let i = 0; i < 90; i++) {
      page.freeze() // nobody told the page, as under a lid
      await w.pass([3000, 12_000, 25_000][i % 3])
      page.thaw()
      await w.pass(5000 + 47 * i) // at every moment between two pings
    }
    assert.deepEqual([page.sockets, page.told], [1, ["connecting", "connected"]])
  }
}

async function diedInItsSleep(open) {
  let longest = 0
  for (let seed = 0; seed < 30; seed++) {
    const w = world(open, seed), net = w.net(), page = w.page("ann", { net })
    await w.pass(MINUTE)
    page.hide(); page.freeze()
    await w.pass(5000)
    net.cut(true)
    await w.pass(5000)
    page.show()
    const from = w.time.now
    await w.pass(3000) // it does not know yet that nobody is there
    while ((page.sockets < 2 || page.state !== "connected") && w.time.now - from < MINUTE) await w.pass(50)
    longest = Math.max(longest, w.time.now - from)
  }
  assert(longest < 4600, `${longest} ms`) // four seconds of silence, and no wait after them
}

// 4

async function glance(open) {
  for (const frozen of [false, true]) {
    const w = world(open, 21), page = w.page("ann")
    counts(w, "ann")
    await w.pass(3000)
    for (let i = 0; i < 5; i++) {
      page.hide(); if (frozen) page.freeze()
      await w.pass(20_000)
      page.show()
      await w.pass(20_000)
    }
    assert.deepEqual([page.sockets, page.told, page.wrong], [1, ["connecting", "connected"], []], "a glance away costs nothing")
  }
}

async function hourAway(open) {
  for (const frozen of [false, true]) for (let seed = 0; seed < 10; seed++) {
    const w = world(open, seed), page = w.page("ann")
    await w.pass(3000)
    page.hide(); if (frozen) page.freeze()
    await w.pass(40_000)
    assert.equal(w.server.holds("ann"), false, "the server ended the wait")
    await w.pass(HOUR)
    assert.equal(page.sockets, 1, "nobody looks, so nobody asks")
    page.show()
    await w.pass(600) // one way there and back for each of the three steps, and no wait before them
    assert.deepEqual([page.state, page.sockets], ["connected", 2])
  }
}

async function openedBehind(open) {
  const w = world(open, 23), first = w.page("ann")
  await w.pass(3000)
  const second = w.page("ann", { hidden: true })
  await w.pass(10 * MINUTE)
  assert.deepEqual([first.state, second.sockets], ["connected", 0])
  second.show()
  await w.pass(2000)
  assert.deepEqual([first.state, second.state], ["elsewhere", "connected"])
}

// 5

async function herd(open) {
  const w = world(open, 31, { up: 40, down: 40, uneven: 40 }), pages = [], came = []
  for (let i = 0; i < 1000; i++) pages.push(w.page(`p${i}`))
  await w.pass(MINUTE)
  assert(pages.every(page => page.state === "connected"))
  for (const down of [0, 3000]) {
    const start = w.time.now, before = pages.map(page => page.sockets), attempts = []
    w.server.stop()
    if (!down) w.server.start()
    else w.time.after(down, () => w.server.start())
    for (let ms = 0; ms < 40_000; ms += 100) {
      const all = pages.reduce((sum, page) => sum + page.sockets, 0)
      await w.pass(100)
      attempts.push(pages.reduce((sum, page) => sum + page.sockets, 0) - all)
    }
    assert(pages.every(page => page.state === "connected"), "all are back")
    const second = Math.max(...attempts.map((_, i) => attempts.slice(i, i + 10).reduce((a, b) => a + b, 0)))
    came.push(second)
    assert(second < 700, `${second} of 1000 pages came in the same second`)
    assert(pages.every((page, i) => page.sockets - before[i] <= 8), "nobody hammers at the door")
    assert(w.time.now > start)
    await w.pass(MINUTE)
  }
  return `at most ${came.join(" and ")} of 1000 pages in one second`
}

async function seldom(open) {
  const w = world(open, 32), net = w.net(), page = w.page("ann", { net })
  await w.pass(MINUTE)
  net.reachable = false
  net.cut()
  await w.pass(10 * MINUTE)
  assert(page.sockets > 40 && page.sockets < 130, `${page.sockets} attempts in ten minutes`)
  net.reachable = true
  page.online()
  await w.pass(500)
  assert.equal(page.state, "connected", "the network is back, so it does not wait")
  await w.pass(MINUTE)
  // A line that held makes the next first attempt a soon one again.
  net.cut()
  await w.pass(3000)
  assert.equal(page.state, "connected")
}

// 6. pages.mjs also opens a page without https in a browser.

async function withoutHttps(open) {
  const { crypto, WebSocket } = globalThis, sent = []
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  set("crypto", { getRandomValues: words => crypto.getRandomValues(words) }) // all that such a page has
  set("WebSocket", class { constructor(url) { this.url = url; queueMicrotask(() => this.onopen()) } send(text) { sent.push([this.url, JSON.parse(text)]) } close() {} })
  try {
    for (let i = 0; i < 2; i++) {
      const link = open({ url: "http://10.0.0.7:8000/play", who: { player: "ann" } })
      await Promise.resolve()
      link.close()
    }
    const [[url, [kind, one]], [, [, two]]] = sent
    assert.deepEqual([url, kind, one.player, one.take], ["ws://10.0.0.7:8000/play", "hello", "ann", true])
    assert(one.page.length > 15 && one.page !== two.page)
  } finally { set("crypto", crypto); set("WebSocket", WebSocket) }
}

// 7

async function clock(open) {
  let most = 0
  for (const stops of [false, true]) for (let seed = 0; seed < 12; seed++) {
    const w = world(open, 71 + seed), net = w.net({ up: 40, down: 40, uneven: 60 }), page = w.page("ann", { net, stops })
    const off = () => Math.abs(page.link.time() - w.server.time())
    const good = async (ms, why) => { for (let i = 0; i < ms; i += 200) { await w.pass(200); most = Math.max(most, off()); assert(off() < 40, `${why}: ${Math.round(off())} ms off`) } }
    await w.pass(1000)
    await good(MINUTE, "a quiet line")
    const again = () => { if (!page.asleep) page.steer(); w.time.after(50, again) }
    again()
    for (let i = 0; i < 6; i++) { net.stall(w.random.between(500, 5000)); await good(8000, "a line that stalls") }
    net.up = 300 // from now on one way takes longer
    await good(20_000, "a line whose delay jumps")
    net.up = 40
    page.hide(); page.freeze()
    await w.pass(20_000)
    page.show()
    await w.pass(1000)
    await good(5000, "after a sleep")
    w.server.stop()
    w.server.start({ shift: w.random.between(-1e7, 1e7) })
    await w.pass(8000)
    assert.equal(page.state, "connected")
    await good(20_000, "a server with another clock")
  }
  // A nap that is shorter than the way there and back. What was known before it still seems to fit, and does not.
  const w = world(open, 70, { up: 450, down: 450 }), page = w.page("ann", { stops: true })
  await w.pass(20_000)
  page.freeze()
  await w.pass(700)
  page.thaw()
  await w.pass(10_000)
  assert(Math.abs(page.link.time() - w.server.time()) < 40, `a short nap: ${Math.round(page.link.time() - w.server.time())} ms off`)
  return `at most ${Math.round(most)} ms off on a line of 80 to 140 ms`
}

// What only the newest of counts

async function steering(open) {
  const w = world(open, 41, { up: 60, down: 60, uneven: 40 }), net = w.net({ up: 60, down: 60, uneven: 40 }), page = w.page("ann", { net })
  const again = () => { page.steer(); w.time.after(16, again) }
  await w.pass(2000)
  again()
  await w.pass(MINUTE)
  const quiet = w.server.ages.length
  assert(quiet > 3500, `${quiet} of 3750 arrived on a good line`)
  for (let i = 0; i < 30; i++) {
    net.stall(w.random.between(300, 7000))
    await w.pass(10_000)
  }
  const oldest = Math.max(...w.server.ages)
  assert(oldest <= 1100, `one was ${Math.round(oldest)} ms old`)
  return `the oldest was ${Math.round(oldest)} ms old`
}

async function narrow(open) {
  // The line takes 40 messages a second and the game steers 60 times. What waits is replaced, so the player still steers.
  const w = world(open, 43), net = w.net({ up: 60, down: 60, each: 25 }), page = w.page("ann", { net })
  const again = () => { page.steer(); w.time.after(16, again) }
  await w.pass(2000)
  again()
  await w.pass(MINUTE)
  const { length } = w.server.ages, oldest = Math.max(...w.server.ages)
  assert(length > 1200 && oldest < 900, `${length} arrived, at most ${Math.round(oldest)} ms old`)
  return `${Math.round(length / 60)} of 60 a second, at most ${Math.round(oldest)} ms old`
}

async function finger(open) {
  // A finger that never rests: 50 requests a second at 200 ms, on a line that breaks now and then.
  const w = world(open, 42, { up: 100, down: 100 }), net = w.net({ up: 100, down: 100 }), page = w.page("ann", { net })
  await w.pass(2000)
  for (let i = 0; i < 1500; i++) { page.ask(); await w.pass(20); if (i % 400 === 399) net.cut(i > 800) }
  await w.pass(MINUTE)
  once(w.server, page)
  assert.deepEqual(w.server.order.get("ann"), page.asked, "in their order")
}

// What the server says

async function longOutage(open) {
  // Thousands of requests wait, and each still goes out once and in its order.
  const w = world(open, 50), net = w.net(), page = w.page("ann", { net })
  await w.pass(2000)
  net.reachable = false; net.cut()
  await w.pass(500)
  for (let i = 0; i < 8000; i++) page.ask()
  await w.pass(MINUTE)
  net.reachable = true; page.online()
  const from = performance.now()
  await w.pass(5000)
  const took = performance.now() - from
  once(w.server, page)
  assert.deepEqual(w.server.order.get("ann"), page.asked)
  assert(took < 1500, `it took ${Math.round(took)} ms`)
  return `8000 requests of an outage took ${Math.round(took)} ms`
}

async function quiet(open) {
  // A page with nothing to do hardly wakes its phone, and one that waits for the player does not at all.
  const w = world(open, 56), first = w.page("ann")
  await w.pass(3000)
  first.woken = 0
  await w.pass(10 * MINUTE)
  const idle = first.woken
  assert(idle > 100 && idle <= 125, `${idle} timers in ten minutes`)
  w.page("ann")
  await w.pass(3000)
  first.woken = 0
  await w.pass(HOUR)
  assert.deepEqual([first.state, first.woken], ["elsewhere", 0])
  return `${idle} timers in ten idle minutes`
}

async function takesNothing(open) {
  // A game that takes nothing for long, such as one that waits for a press, does not fill the memory. It gets everything anew.
  let takes = true
  const w = world(open, 57), page = w.page("ann", { ready: () => takes })
  counts(w, "ann", 50)
  await w.pass(MINUTE)
  takes = false
  await w.pass(HOUR)
  takes = true
  page.link.pump()
  await w.pass(5000)
  assert.deepEqual([page.state, page.wrong], ["connected", []])
  assert(w.server.counts.get("ann") - page.said <= 2, "and is up to date")
  assert(page.sockets > 1 && page.sockets < 12, `${page.sockets} connections`)
}

async function goesOn(open) {
  for (const [remember, away, anew] of [[500, 5000, 1], [3, 20_000, 2]]) {
    const w = world(open, 51, { server: { remember } }), net = w.net(), page = w.page("ann", { net })
    counts(w, "ann")
    await w.pass(10_000)
    net.reachable = false; net.cut()
    await w.pass(away)
    net.reachable = true; page.online()
    await w.pass(5500)
    assert.deepEqual([page.anew, page.wrong, page.said], [anew, [], w.server.counts.get("ann")], "the page hears which of the two it is")
  }
}

async function otherSpeech(open) {
  // A server that speaks something else: it has no welcome and no pong with a time, and tells the time only with other things.
  const w = world(open, 55, { up: 60, down: 60, uneven: 40 }), net = w.net({ up: 60, down: 60, uneven: 40 }), page = w.page("ann", { net, speak(send, hear) {
    return { tell: frame => send(JSON.stringify(frame)), got(data) {
      const [kind, first, time] = JSON.parse(data)
      if (kind === "welcome") { hear(["welcome", { ...first, time: undefined }]); hear(["time", first.time]) }
      else if (kind === "pong") { hear(["pong", first]); hear(["time", time]) }
      else hear(JSON.parse(data))
    } }
  } })
  counts(w, "ann")
  await w.pass(2000)
  for (let i = 0; i < 40; i++) {
    page.ask(); page.steer()
    await w.pass(1000)
    if (page.state === "connected" && i % 20 > 5) assert(Math.abs(page.link.time() - w.server.time()) < 40)
    if (i === 20) net.cut()
  }
  await w.pass(5000)
  once(w.server, page)
  assert.equal(page.sockets, 2)
}

async function stepByStep(open) {
  // The greeting takes several steps, and what the server says in between counts like everything after it.
  const w = world(open, 58), net = w.net(), page = w.page("ann", { net, speak(send, hear) {
    let kept
    return { tell: frame => send(JSON.stringify(frame)), got(data) {
      const frame = JSON.parse(data)
      if (frame[0] === "welcome") return kept = frame
      hear(frame)
      if (kept) { hear(["time", kept[1].time]); hear(kept); kept = undefined }
    } }
  } })
  counts(w, "ann")
  for (const [away, anew] of [[0, 1], [3500, 1]]) {
    if (away) { net.cut(); await w.pass(away) }
    await w.pass(10_500)
    assert.deepEqual([page.state, page.anew, page.wrong, page.said], ["connected", anew, [], w.server.counts.get("ann")])
  }
}

async function saysWhyItHangsUp(open) {
  // Nothing on the line says that another page has the player, only the end of the line does.
  let why
  const speak = (send, hear) => ({ tell: frame => send(JSON.stringify(frame)),
    got(data) { const frame = JSON.parse(data); if (frame[0] === "over") why = frame[1]; else hear(frame) },
    gone(code, reason) { if (!why) return; assert.deepEqual([code, reason], [1000, "bye"]); hear(["over", why]); why = undefined } })
  const w = world(open, 59), net = w.net(), first = w.page("ann", { net, speak })
  await w.pass(3000)
  net.cut() // the line breaks, and nobody meant it
  await w.pass(5000)
  assert.deepEqual([first.state, first.sockets], ["connected", 2])
  const second = w.page("ann")
  await w.pass(5 * MINUTE)
  assert.deepEqual([first.state, second.state, first.sockets, second.sockets], ["elsewhere", "connected", 2, 1])
}

async function saysWhoLooks(open) {
  // The server hears that nobody looks, so it can say less or end the wait itself. Also when the page left during the greeting.
  const w = world(open, 60, { up: 60, down: 60 }), page = w.page("ann")
  await w.pass(3000)
  page.hide()
  await w.pass(5000)
  page.show()
  await w.pass(5000)
  assert.deepEqual(w.server.away, [true, false])
  const other = world(open, 67, { up: 60, down: 60 }), late = other.page("bob")
  await other.pass(300)
  late.hide()
  await other.pass(5000)
  assert.deepEqual([other.server.away, late.told, other.server.last], [[true], ["connecting", "connected"], "away"], "and that was its last word")
  // Whoever is told twice that somebody looks does nothing the second time, also in the middle of a greeting.
  const twice = w.page("cat")
  await w.pass(250)
  twice.link.rest(false)
  await w.pass(3000)
  twice.link.rest(false)
  await w.pass(3000)
  assert.deepEqual([twice.sockets, twice.told, w.server.away.length], [1, ["connecting", "connected"], 2])
}

async function brokenSpeech(open) {
  // The translation fails once on something that the page wants to say. The page comes back, and nothing is lost or done twice.
  for (const word of ["hello", "ping", "ask", "latest", "away"]) {
    let fails = true
    const w = world(open, 63), page = w.page("ann", { speak: (send, hear) => ({ got: data => hear(JSON.parse(data)),
      tell(frame) { if (frame[0] === word && fails) { fails = false; throw Error("no word for it") } send(JSON.stringify(frame)) } }) })
    counts(w, "ann")
    await w.pass(3000)
    page.ask()
    page.steer()
    page.hide(); page.show()
    page.ask()
    await w.pass(20_000)
    once(w.server, page)
    assert.deepEqual([fails, page.state, page.sockets, page.went + page.leftOut], [false, "connected", 2, 1], word)
  }
}

async function brokenWhileItFlushes(open) {
  // What waited goes out with the next steering, and just then the translation fails.
  let fails = false
  const w = world(open, 68, { up: 60, down: 60 }), net = w.net(), page = w.page("ann", { net, speak: (send, hear) => ({ got: data => hear(JSON.parse(data)),
    tell(frame) { if (fails && frame[0] === "latest") { fails = false; throw Error("no word for it") } send(JSON.stringify(frame)) } }) })
  await w.pass(3000)
  net.stall(3000)
  page.steer()
  await w.pass(600)
  const waits = page.steer(3)
  page.online()
  fails = true
  assert.deepEqual([await page.steer(5), await waits], [false, false])
  await w.pass(15_000)
  assert.equal(page.state, "connected")
}

async function saidTooEarly(open) {
  // More than anybody needs comes before the greeting is over. The page begins anew instead of keeping all of it.
  let first = true
  const w = world(open, 64), page = w.page("ann", { speak: (send, hear) => ({ tell: frame => send(JSON.stringify(frame)),
    got(data) { if (first) { first = false; for (let i = 0; i < 200_000; i++) hear(["say", ["count", i]]) } hear(JSON.parse(data)) } }) })
  counts(w, "ann")
  await w.pass(20_500)
  assert.deepEqual([page.state, page.sockets, page.anew, page.wrong, page.said], ["connected", 2, 1, [], w.server.counts.get("ann")])
}

async function onlyTells(open) {
  // This server tells its time with everything it says and answers no question about it. The clock is behind by one way at most,
  // also before any answer has shown how long the way is.
  let early
  const w = world(open, 65, { up: 40, down: 40 }), page = w.page("ann", { speak: (send, hear) => ({ tell: frame => send(JSON.stringify(frame)),
    got(data) {
      const [kind, first, ...rest] = JSON.parse(data)
      hear(["time", w.server.time() - 40])
      early ??= page.link.time() - w.server.time()
      hear([kind, kind === "welcome" ? { ...first, time: undefined } : first, ...kind === "pong" ? [] : rest])
    } }) })
  counts(w, "ann", 16)
  await w.pass(1000)
  assert(Math.abs(early) <= 45, `${early} ms off before the first answer`)
  for (let i = 0; i < 90; i++) { await w.pass(1000); const off = page.link.time() - w.server.time(); assert(Math.abs(off) <= 45, `${off} ms off`) }
  // However often it tells, that costs little. The device's clock runs a little fast here, so each time says less than the last.
  let at = 0
  const clock = createClock(() => at), from = performance.now()
  for (let i = 0; i < 20_000; i++) { at += 3; clock.note(EPOCH + at * 0.9999) }
  assert(performance.now() - from < 200, `twenty thousand took ${Math.round(performance.now() - from)} ms`)
}

async function againFromInside(open) {
  // The player wants to go on in the same moment in which the page hears that another one has them.
  const w = world(open, 66), first = w.page("ann")
  await w.pass(3000)
  first.hears = state => { if (state === "returning" && first.told.at(-2) === "connected") first.link.retry() }
  const { sockets } = first
  w.server.stop(); w.server.start()
  await w.pass(10_000)
  assert.deepEqual([first.state, first.sockets], ["connected", sockets + 1])
}

async function remembersLess(open) {
  // This server forgets its answers after two hours, so what is older than one is not sent again.
  const w = world(open, 61, { up: 60, down: 60 }), net = w.net(), page = w.page("ann", { net, speak: (send, hear) => ({ tell: frame => send(JSON.stringify(frame)),
    got(data) { const [kind, given, ...rest] = JSON.parse(data); hear(kind === "welcome" ? [kind, { ...given, keeps: 2 * HOUR }] : [kind, given, ...rest]) } }) })
  for (const [away, unsure] of [[50 * MINUTE, 0], [70 * MINUTE, 1]]) {
    net.reachable = true; page.online()
    await w.pass(3000)
    page.ask()
    await w.pass(80) // it arrives, and its answer does not
    net.reachable = false; net.cut(true)
    await w.pass(away)
    net.reachable = true; page.online()
    await w.pass(3000)
    assert.deepEqual([page.unsure.size, page.answers.size + page.unsure.size], [unsure, page.asked.length], `${away / MINUTE} minutes away`)
  }
  for (const id of page.asked) assert.equal(w.server.done.get(id), 1)
}

async function soonAgain(open) {
  // A game that cannot wait says so.
  let longest = 0
  for (let seed = 0; seed < 40; seed++) {
    const w = world(open, seed, { up: 20, down: 20 }), net = w.net(), page = w.page("ann", { net, spread: 200 })
    await w.pass(15_000)
    net.cut()
    const from = w.time.now
    await w.pass(20)
    while (page.state !== "connected" && w.time.now - from < MINUTE) await w.pass(5)
    longest = Math.max(longest, w.time.now - from)
  }
  assert(longest < 350, `${longest} ms`) // three ways there and back, and the wait
  // Without any wait it does not hammer at a door that stays closed.
  const w = world(open, 1), net = w.net(), page = w.page("ann", { net, spread: 0 })
  await w.pass(15_000)
  net.reachable = false; net.cut()
  await w.pass(20_000)
  assert(page.sockets < 16, `${page.sockets} attempts in 20 seconds`)
  return `at most ${longest} ms on a line of 40 ms`
}

async function leftOut(open) {
  // Whoever steers hears whether it went out, and what waits goes out in the order in which it was said last.
  const w = world(open, 62, { up: 60, down: 60 }), net = w.net(), page = w.page("ann", { net })
  assert.equal(await page.steer(), false, "nobody is there yet")
  await w.pass(3000)
  assert.equal(await page.steer(), true)
  await w.pass(1000)
  const before = w.server.ages.length
  net.stall(900)
  page.steer()
  await w.pass(600) // a ping is overdue
  const went = [page.steer(3), page.steer(4), page.steer(3)], order = []
  went.forEach((one, i) => one.then(yes => order.push([i, yes])))
  await w.pass(600)
  assert.deepEqual(order, [[0, false], [1, true], [2, true]])
  assert.equal(w.server.ages.length - before, 3)
  // One that waited for a second is left out, whether its line comes back or dies, and wakes nobody in between.
  for (const act of [() => net.stall(5000), () => net.cut(true)]) {
    act()
    page.steer()
    await w.pass(600)
    let went
    page.steer().then(yes => { went = yes })
    page.woken = 0
    await w.pass(900)
    assert.deepEqual([went, page.woken], [undefined, 0], "it still waits")
    await w.pass(200)
    assert.equal(went, false)
    assert(page.woken <= 2, `${page.woken} timers`) // the first may ring a little early
    await w.pass(12_000)
    assert.equal(page.state, "connected")
  }
  // The network is back before the answer is. What waited goes out before what comes now.
  net.stall(3000)
  page.steer()
  await w.pass(600)
  const sent = w.server.words.length, all = [page.steer(3), page.steer(4)]
  page.online()
  all.push(page.steer(5))
  await w.pass(5000)
  assert.deepEqual([await Promise.all(all), w.server.words.slice(sent)], [[true, true, true], [2, 3, 4, 5]])
  // The earliest of two is said again. The timer moves with it.
  net.stall(5000)
  page.steer()
  await w.pass(600)
  page.steer(3)
  await w.pass(500)
  page.steer(4); page.steer(3)
  page.woken = 0
  await w.pass(900)
  assert.equal(page.woken, 0)
  await w.pass(9000)
  // A page that nobody sees anymore says nothing more, and leaves nobody waiting for it either.
  net.stall(1500)
  page.steer()
  await w.pass(600)
  let hidden
  page.steer().then(yes => { hidden = yes })
  page.hide()
  await w.pass(4000)
  assert.deepEqual([hidden, w.server.last, await page.steer()], [false, "away", false])
  page.show()
  await w.pass(3000)
  // And whoever closes the connection leaves nobody waiting.
  net.stall(5000)
  page.steer()
  await w.pass(600)
  let closed
  page.steer().then(yes => { closed = yes })
  page.link.close()
  await new Promise(setImmediate)
  assert.equal(closed, false)
}

async function patient(open) {
  // An answer that takes its time is no dead line, and neither is a server that is slow with everything.
  const w = world(open, 52), page = w.page("ann")
  await w.pass(2000)
  w.server.late = 15_000
  for (let i = 0; i < 20; i++) { page.ask(); await w.pass(1000) }
  await w.pass(20_000)
  w.server.late = 0
  w.server.slow = 1500
  for (let i = 0; i < 10; i++) { page.ask(); await w.pass(5000) }
  await w.pass(20_000)
  once(w.server, page)
  assert.equal(page.sockets, 1)
}

/** A server of nothing but the frames in docs/connection.md, without a game or the example's rules. It says something every
 *  50 ms and remembers what it answered. `pong(k, line, ms)` says after how many ms it answers a ping, or nothing for never. */
function chatty(open, { pong, answers = () => true, says = () => true, spread }) {
  const time = createTime(), random = chance(81), it = { time, lines: [], told: [], done: [], asked: [] }, known = new Map()
  let rest
  it.link = open({ who: {}, spread, onState: state => it.told.push([Math.round(time.now), state]), url() {
    const mine = { from: time.now, asks: [], shut: false }, socket = { close() { mine.shut = true } }, number = it.lines.push(mine) - 1
    const say = (frame, ms = 20) => time.after(ms, () => { if (!mine.shut) socket.onmessage({ data: JSON.stringify(frame) }) })
    it.hear = frame => say(frame)
    socket.send = text => time.after(20, () => {
      const [kind, first, n, , what] = JSON.parse(text)
      if (mine.shut) return
      if (kind === "hello") {
        say(["welcome", { session: `s${number}`, memory: "m", time: EPOCH + time.now }])
        const news = () => { if (mine.shut) return; if (says()) say(["say", 1]); time.after(50, news) }
        news()
      } else if (kind === "ping") {
        const ms = pong(first, number, time.now - mine.from)
        if (ms !== undefined) say(["pong", first, EPOCH + time.now], ms)
      } else if (kind === "ask") {
        mine.asks.push(n)
        if (!known.has(n)) { known.set(n, ["did", what]); it.done.push(what) }
        if (answers(number)) say(["answer", first, n, known.get(n)])
      }
    })
    time.after(40, () => { if (!mine.shut) socket.onopen() })
    return socket
  } }, { now: () => time.now, wall: () => EPOCH + time.now, random: random.next, name: () => "p", after: time.after, follow(see) { rest = see; see(false) } })
  it.see = seen => rest(!seen)
  it.ask = what => it.link.ask(what).then(answer => it.asked.push([what, answer]))
  return it
}

async function talksButNeverAnswers(open) {
  // It answers one ping and then none, and goes on talking. That is as dead for the player as silence, and takes a little longer.
  const took = []
  for (const talks of [true, false]) {
    let stopped = false
    const it = chatty(open, { pong: (k, line) => line || k === 1 ? 20 : undefined, answers: line => line > 0, says: () => talks || !stopped })
    await it.time.pass(3000)
    stopped = true
    for (const what of ["a", "b", "c"]) it.ask(what)
    await it.time.pass(2 * MINUTE)
    assert.deepEqual([it.lines.length, it.told.map(([, state]) => state)], [2, ["connected", "returning", "connected"]], "it comes back once and stays")
    const ms = it.told[1][0] - 3000
    assert(talks ? ms > 25_000 && ms < 36_000 : ms < 14_000, `it took ${ms} ms`)
    took.push(ms)
    assert.deepEqual([it.done, it.asked, it.lines[1].asks], [["a", "b", "c"], ["a", "b", "c"].map(what => [what, ["did", what]]), [1, 2, 3]], "each once, in its order")
    assert.equal(await it.link.ask([2], true), true, "and steering goes out again")
    it.link.close()
  }
  return `${took[0]} ms with news every 50 ms, ${took[1]} ms in silence`
}

async function wrongPong(open) {
  // An answer to another ping is only news, so it neither saves the line nor hides that the right one is missing.
  let last
  const it = chatty(open, { pong: (k, line) => { last = k; return line || k === 1 ? 20 : undefined } }), { link } = it
  await it.time.pass(3000)
  const other = () => { if (it.lines.length > 1) return; it.hear(["pong", last - 1, EPOCH]); it.hear(["pong", last + 1, EPOCH]); it.time.after(500, other) }
  other()
  await it.time.pass(MINUTE)
  assert.deepEqual([it.lines.length, link.state], [2, "connected"])
  assert(Math.abs(link.time() - EPOCH - it.time.now) < 40, "and it does not set the clock")
}

async function latePong(open) {
  // News comes first and the pong stands behind it for 25 seconds, again and again. This line is slow and not dead.
  const it = chatty(open, { pong: () => 25_000 })
  for (let i = 0; i < 20; i++) { it.ask(i); await it.time.pass(30_000) }
  assert.deepEqual([it.lines.length, it.link.state, it.asked.length, it.done.length], [1, "connected", 20, 20])
}

async function longGreeting(open) {
  // So much comes behind the welcome that the first pong takes 50 seconds. Each attempt gets more time, until one gets through.
  const it = chatty(open, { pong: (k, line, ms) => Math.max(20, 50_000 - ms) })
  it.ask("a")
  await it.time.pass(20 * MINUTE)
  assert.deepEqual([it.lines.length, it.link.state, it.done], [3, "connected", ["a"]])
}

async function neverAnswers(open) {
  // A server that has no pong at all, and talks. The page comes back more and more seldom, and nothing happens twice.
  const it = chatty(open, { pong: () => undefined, spread: 0 })
  it.ask("a")
  await it.time.pass(HOUR)
  assert(it.lines.length > 20 && it.lines.length < 40, `${it.lines.length} connections in an hour`)
  assert.deepEqual([it.done, it.asked.length], [["a"], 1])
  return `${it.lines.length} connections in an hour`
}

async function resumes(open) {
  // The page goes out of sight while a ping is open, and its pong never comes. The time away does not count, also
  // when the server needs a while for the next one.
  let ms = 20
  const it = chatty(open, { pong: () => ms })
  await it.time.pass(3000)
  ms = undefined
  await it.time.pass(6000)
  it.see(false)
  await it.time.pass(5 * MINUTE)
  ms = 6000
  it.see(true)
  await it.time.pass(5 * MINUTE)
  assert.deepEqual([it.lines.length, it.told.length], [1, 1])
}

async function refused(open) {
  const w = world(open, 53), page = w.page(undefined)
  await w.pass(HOUR)
  assert.deepEqual([page.told, page.sockets], [["connecting", "refused"], 1])
}

async function player(open) {
  // The player's own press does not wait for an attempt that hangs.
  const w = world(open, 54), net = w.net(), page = w.page("ann", { net })
  await w.pass(2000)
  net.hangs = true
  net.cut()
  await w.pass(5000)
  net.hangs = false
  page.link.retry()
  await w.pass(600)
  assert.equal(page.state, "connected")
  const { sockets } = page
  await w.pass(5 * MINUTE)
  assert.equal(page.sockets, sockets, "and the one before it is over")
}

/** Several players with one or two pages for an hour, in which everything goes wrong that can. At the end all is well for two
 *  minutes, and then nothing may be missing. */
export async function hour(open, seed, length = HOUR) {
  const w = world(open, seed, { server: { remember: seed % 3 ? 500 : 4 } }), { random, time, server } = w
  const { between, odds, pick } = random, end = length, tabs = [], nets = [], line = more => { const net = w.net(more); nets.push(net); return net }
  const busy = () => time.now < end
  /** Does something again and again, on average every `ms`. */
  const often = (ms, act) => { const again = () => { if (!busy()) return; act(); time.after(between(0, 2 * ms), again) }; time.after(between(0, 2 * ms), again) }

  function tab(player, net, store) {
    const page = w.page(player, { net, store, spread: pick([undefined, 200]) })
    tabs.push(page)
    return page
  }
  const live = () => tabs.filter(page => !page.dead)
  for (let i = 0; i < 3; i++) {
    const name = `p${i}`, net = line({ up: between(1, 200), down: between(1, 200), uneven: between(0, 300) })
    tab(name, net)
    if (odds(0.5)) tab(name, odds(0.5) ? net : line({ up: between(1, 200), down: between(1, 200) }))
    counts(w, name, between(500, 4000), end)
    // The line
    often(2 * MINUTE, () => net.cut())
    often(3 * MINUTE, () => net.cut(true))
    often(MINUTE, () => net.stall(between(100, 15_000)))
    often(5 * MINUTE, () => { net.up = between(1, 400); net.down = between(1, 400) })
    often(6 * MINUTE, () => { net[pick(["reachable", "hangs"])] = false; net.hangs = odds(0.5); net.reachable = false; net.cut(net.hangs)
      time.after(between(1000, MINUTE), () => { net.reachable = true; net.hangs = false; if (odds(0.5)) for (const page of live()) if (page.player === name) page.online() }) })
  }
  // The server
  let calm = 0
  often(8 * MINUTE, () => { server.stop(odds(0.3)); time.after(between(0, 30_000), () => server.start({ shift: odds(0.3) ? between(-1e6, 1e6) : undefined })) })
  often(4 * MINUTE, () => { server[odds(0.5) ? "slow" : "late"] = between(0, 3000); time.after(between(0, MINUTE), () => { server.slow = server.late = 0; calm = time.now }) })
  // The players
  const awake = act => { const page = pick(live()); if (page && !page.asleep && !page.hidden) act(page) }
  often(4000, () => awake(page => page.ask()))
  often(3 * MINUTE, () => awake(page => { for (let i = 0; i < 40; i++) time.after(20 * i, () => { if (!page.dead && !page.asleep) page.ask() }) }))
  often(20_000, () => awake(page => { for (let i = 0; i < 100; i++) time.after(33 * i, () => { if (!page.dead && !page.asleep) page.steer() }) }))
  often(30_000, () => awake(page => { if (page.state !== "connected") page.link.retry() }))
  often(MINUTE, () => awake(page => {
    const nobody = odds(0.7), sleeps = odds(0.6)
    if (nobody) page.hide()
    if (sleeps) page.freeze()
    time.after(odds(0.7) ? between(500, 40_000) : between(500, 10 * MINUTE), () => { if (page.dead) return; if (nobody) page.show(); else page.thaw() })
  }))
  often(5 * MINUTE, () => awake(page => {
    page.leave()
    tab(page.player, line({ up: between(1, 200), down: between(1, 200) }), page.store)
  }))
  often(15 * MINUTE, () => awake(page => { if (live().length < 9) tab(page.player, line(), createStore(random, page.store)) }))
  // The clock, whenever the page had time to find out. A new line after many that failed gets 30 seconds. A server that takes a second to answer also hides its time for one.
  let off = 0, looks = 0
  often(3000, () => { for (const page of live()) if (!page.asleep && !page.hidden && page.state === "connected" && time.now - Math.max(page.woke, page.since, server.since) > 35_000 && !server.slow && time.now - calm > MINUTE) {
    looks++
    off = Math.max(off, Math.abs(page.link.time() - server.time()))
  } })

  await w.pass(end)
  await w.pass(MINUTE) // for what has already begun, such as an attempt that hangs
  server.slow = server.late = 0
  for (const net of nets) Object.assign(net, { reachable: true, hangs: false })
  if (!server.up) server.start()
  await w.pass(MINUTE)
  // Each page gets its turn, since a player has only one.
  for (const page of live()) {
    if (page.hidden || page.asleep) page.show()
    await w.pass(20_000)
    page.link.retry()
    await w.pass(40_000)
    assert.equal(page.state, "connected", `seed ${seed}: a page did not come back`)
    assert.equal(page.said, server.counts.get(page.player), `seed ${seed}: a page is behind`)
  }
  let asked = 0
  for (const page of tabs) {
    assert.deepEqual(page.wrong, [], `seed ${seed}`)
    assert.equal(page.unsure.size, 0, `seed ${seed}: this server remembers, so nothing is unsure`)
    for (const id of page.asked) {
      asked++
      assert.equal(server.done.get(id) ?? 0, 1, `seed ${seed}: ${id} was done ${server.done.get(id) ?? 0} times`)
      if (!page.dead) assert(page.answers.has(id), `seed ${seed}: ${id} has no answer`)
    }
    // Those of one page happen in the order of asking.
    const own = new Set(page.asked)
    assert.deepEqual(server.order.get(page.player)?.filter(id => own.has(id)) ?? [], page.asked, `seed ${seed}: in their order`)
  }
  const sockets = tabs.reduce((sum, page) => sum + page.sockets, 0)
  // A page tells how old it is by the clock it believes in.
  assert(server.wrong <= 1001, `seed ${seed}: steering was ${Math.round(server.wrong)} ms old`)
  assert(looks > 100 && off < 300, `seed ${seed}: a clock was ${Math.round(off)} ms off`)
  return { asked, steered: server.ages.length, late: Math.max(0, server.wrong), off, looks, sockets, tabs: tabs.length, events: time.events, broke: server.boots }
}

export const checks = { twoPages, tookWhileAsleep, otherPageIsGone, askedWhileItBreaks, lateFromTheOldLine, reloaded, doubled, forgetful, silence, sleepIsNoSilence, diedInItsSleep,
  glance, hourAway, openedBehind, herd, seldom, withoutHttps, clock, steering, narrow, finger, longOutage, quiet, takesNothing, goesOn, otherSpeech, stepByStep, saysWhyItHangsUp, saysWhoLooks, brokenSpeech, brokenWhileItFlushes, saidTooEarly, onlyTells, againFromInside, remembersLess, soonAgain, leftOut, patient, talksButNeverAnswers, wrongPong, latePong, longGreeting, neverAnswers, resumes, refused, player }
