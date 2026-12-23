// Switches two clients between worlds, and breaks each step of the way.
// The targets are real. The hosts, the histories, the queue and the server are fakes.
import assert from "node:assert/strict"
import test from "node:test"
import { branches } from "../examples/fractara/branches.mjs"
import { IDLE } from "../tools/preview/actions.mjs"
import { History } from "../tools/preview/history.mjs"
import { Target } from "../tools/preview/targets.mjs"

const REVISION = "0123456789abcdef", REBUILT = "fedcba9876543210"
const TICK = 1, BAG = 2, GROUND = 3, HELD = 4, POINTER = 5, PENDING = 8, SUSPENDED = 10, STATUS = 11,
  BOLAS = 19, SERIAL = 21, RECEIPT = 22, HERO = 23, PHASE = 28 // words of the checkpoint
const FACT = 8, BAG_FACT = 10, STAGE_FACT = 14
const NAMES = ["native", "web"]
const PRIVATE = "char-secret"

/** Every build draws the same state differently, so a frame shown in the wrong one cannot match. */
const hashOf = (state, revision = REVISION) =>
  state.reduce((hash, word) => Math.imul(hash ^ word, 16777619) >>> 0, parseInt(revision.slice(0, 8), 16))

class Trail {
  constructor(steps = []) { this.steps = steps }
  accept(frame, call) { this.steps.push([frame.hash, call?.op ?? null]) }
  copy() { return new Trail(this.steps.slice()) }
}

/** Follows the rules of the native and web hosts for the messages used here. */
class Host {
  held = false
  revision = REVISION
  paused = true
  log = []
  fail = {} // by message type, a function that may throw or change the reply

  constructor(name, hero) {
    this.state = Array(32).fill(0)
    Object.assign(this.state, { 0: 3, [TICK]: 100, [STATUS]: 1, [BOLAS]: 3, [HERO]: hero })
    this.target = new Target(name, message => queueMicrotask(() => this.answer(message)), () => {})
  }

  frame(id) {
    const { state, revision, paused } = this
    return { type: "frame", id, revision, paused, state: state.slice(), hash: hashOf(state, revision), draws: 9,
      activated: 0, command: state[PENDING] }
  }

  answer(message) {
    this.log.push(message.type === "hold" ? `hold ${message.held}` : message.type)
    let reply
    try {
      this[message.type](message)
      reply = this.frame(message.id)
      reply = this.fail[message.type]?.(reply, message) ?? reply
    } catch (error) {
      reply = { type: "rejected", id: message.id, error: error.message }
    }
    this.target.receive(reply)
  }

  hold({ held }) { this.held = held }

  /** Like the real hosts, a load keeps the state and the hold. */
  load({ revision }) {
    this.refuse?.(revision, this.state)
    this.log[this.log.length - 1] = revision === REVISION ? "load original" : "load edited"
    this.revision = revision
  }

  restore({ state, revision, paused }) {
    if (!this.held) throw Error("needs a hold")
    if (revision !== this.revision) throw Error("another revision")
    if (state[HELD] || state[POINTER] || state[SUSPENDED] || state[PENDING]) throw Error("unsafe checkpoint")
    this.state = state.slice()
    this.paused = paused
  }

  call({ op, x, y }) {
    if (op !== FACT) return
    const receipt = Math.floor(x / 256), tag = x % 256
    if (receipt <= this.state[RECEIPT]) return
    this.state[RECEIPT] = receipt
    this.state[PENDING] = 0
    if (tag === BAG_FACT) this.state[BAG] = y
    if (tag === STAGE_FACT) this.state[PHASE] = y
  }
}

/** Stages a switch, and changes the active world only on a commit. */
class Server {
  log = []
  views = null
  before = {} // by action, runs before the action. It may throw.
  after = {} // by action, may change the reply
  branches = 0
  images = 0

  constructor() {
    this.worlds = { active: "original", original: this.proof("world-a"), branch: null, checkpoint: null }
    this.staged = null
  }

  proof(id) {
    const totals = { bag: 0, ground: 0, kills: 0, bolas: 3, characterId: PRIVATE }
    return { id, phase: "ready", kills: 0, owner: null, receipts: 0, digest: "d0", stunUntil: 0, hp: 40,
      token: PRIVATE, seats: { native: { ...totals }, web: { ...totals } } }
  }

  request = async (action, views) => {
    this.log.push(action)
    if (views) this.views = views
    await this.before[action]?.()
    const reply = structuredClone(this[action]())
    return this.after[action]?.(reply) ?? reply
  }

  read() { return this.worlds }

  checkpoint() {
    this.worlds.checkpoint = { ...structuredClone(this.worlds.original), id: `image-${++this.images}` }
    return this.worlds
  }

  branch() {
    const branch = { ...structuredClone(this.worlds.checkpoint), id: `branch-${++this.branches}` }
    this.staged = { ...this.worlds, active: "branch", branch }
    return { ...this.staged, matched: true, prefixMatched: true, originalUnchanged: true }
  }

  return() {
    this.staged = { ...this.worlds, active: "original" }
    return { ...this.staged, originalUnchanged: true }
  }

  commit() {
    if (!this.staged) throw Error("nothing is staged")
    this.worlds = this.staged
    this.staged = null
    return this.worlds
  }

  abort() {
    this.staged = null
    return this.worlds
  }
}

function setup() {
  const server = new Server()
  const hosts = { native: new Host("native", 4), web: new Host("web", 5) }
  const seats = new Map()
  let serial = Promise.resolve()
  const enqueue = work => {
    const result = serial.then(work)
    serial = result.catch(() => {})
    return result
  }

  const byName = {}
  for (const name of NAMES) {
    const { target } = hosts[name]
    const seat = { client: target, serial: 0, receipt: 0, pickup: null, error: null, history: new Trail(),
      world: "world-a", lane: 0, restoring: false, stalled: false }
    target.onFrame = (frame, call) => {
      if (!seat.restoring) seat.history.accept(frame, call ?? IDLE)
    }
    seats.set(target.key, seat)
    byName[name] = seat
  }

  /** What the preview does with a notice from the gateway. */
  function fact(name, tag, value) {
    const seat = byName[name], { lane } = seat
    const call = { ...IDLE, op: FACT, x: ++seat.receipt * 256 + tag, y: value }
    if (tag === BAG_FACT) seat.pickup = call
    enqueue(async () => {
      if (seat.client.closed || seat.stalled || seat.lane !== lane) return
      await seat.client.request("call", call)
    })
  }

  // `worlds` is the fake's data, so reading it has another name.
  const request = (action, ...rest) => server.request(action === "worlds" ? "read" : action, ...rest)
  const load = (client, build) => client.request("load", build)
  const { world, neededBuilds } = branches({ seats, request, load })
  const self = {
    neededBuilds,
    server, hosts, seats, byName, fact, enqueue,
    idle: () => enqueue(() => {}),
    run: (op, revision = REVISION) => enqueue(() => world(op, { revision })),
    /** An ordinary hot reload of both clients. */
    rebuild: revision => enqueue(() => Promise.all(NAMES.map(name => load(hosts[name].target, { revision })))),
    /** One seat collects motes, on the server and then on its screen. */
    async collect(name, bag) {
      const { worlds } = server
      worlds[worlds.active].seats[name].bag = bag
      hosts[name].state[SERIAL] = ++byName[name].serial
      hosts[name].state[TICK] += 60
      fact(name, BAG_FACT, bag)
      await self.idle()
    },
    /** Everything a failed operation must leave alone. */
    snapshot: () => NAMES.map(name => {
      const { state, paused, held } = hosts[name]
      const { client: _, history, ...books } = byName[name]
      return { state: state.slice(), paused, held, history, books }
    }),
  }
  return self
}

/** Both clients released, on the frames, histories and counters they had. */
function assertIntact(world, before) {
  const now = world.snapshot()
  now.forEach(({ history, ...rest }, i) => {
    const { history: original, ...expected } = before[i]
    assert.deepEqual(rest, expected, NAMES[i])
    assert.equal(history, original, `${NAMES[i]} history`)
  })
  assert.equal(world.server.worlds.active, "original")
  assert.equal(world.server.staged, null)
}

/** A checkpoint, after which the original went on. */
async function advanced() {
  const world = setup()
  await world.run("checkpoint")
  await world.collect("native", 24)
  world.server.log.length = 0
  for (const name of NAMES) world.hosts[name].log.length = 0
  return world
}

test("reading the worlds touches no client and drops private fields", async () => {
  const { run, hosts, server } = setup()
  const result = await run("worlds")
  assert.equal(result.ok, true)
  assert.equal(result.worlds.original.digest, "d0")
  assert.deepEqual(result.worlds.original.seats.web, { bag: 0, ground: 0, kills: 0, bolas: 3 })
  assert.deepEqual(result.seats, { native: null, web: null }) // nothing presented yet
  assert.ok(Number.isInteger(result.ms))
  assert.doesNotMatch(JSON.stringify(result), new RegExp(PRIVATE))
  assert.deepEqual([hosts.native.log, hosts.web.log, server.log], [[], [], ["read"]])
})

test("a branch starts at the checkpoint and the return finds the advanced original", async () => {
  const world = setup()
  const { run, hosts, byName, server } = world
  const start = NAMES.map(name => hosts[name].state.slice())
  const saved = await run("checkpoint")
  assert.deepEqual(server.log, ["checkpoint"])
  assert.deepEqual(server.views.web, { world: "world-a", serial: 0, bag: 0, ground: 0, bolas: 3, phase: 0, hero: 5 })
  assert.equal(saved.seats.native.hash, saved.seats.native.checkpointHash)
  const trail = byName.native.history.steps.slice(0, 1)

  await world.collect("native", 24)
  const original = NAMES.map(name => hosts[name].state.slice())
  const { pickup } = byName.native
  assert.equal(original[0][BAG], 24)

  const branched = await run("branch")
  assert.deepEqual(NAMES.map(name => hosts[name].state), start)
  assert.deepEqual(server.log.slice(-2), ["branch", "commit"])
  assert.equal(branched.worlds.active, "branch")
  assert.equal(branched.worlds.matched, true)
  assert.equal(branched.worlds.originalUnchanged, true)
  assert.deepEqual(branched.seats.native, {
    world: "branch-1", revision: REVISION, tick: 100, paused: true, draws: 9, hash: hashOf(start[0]),
    previousHash: hashOf(original[0]), checkpointHash: hashOf(start[0]),
  })
  assert.doesNotMatch(JSON.stringify(branched), new RegExp(`${PRIVATE}|"state"`))
  for (const name of NAMES) {
    const { world: id, lane, receipt, serial, restoring, pickup } = byName[name]
    assert.deepEqual({ id, lane, receipt, serial, restoring, pickup },
      { id: "branch-1", lane: 1, receipt: 0, serial: 0, restoring: false, pickup: null })
    assert.equal(hosts[name].held, false)
  }
  // The saved prefix and the release, without the original's later pickup or the restore.
  assert.deepEqual(byName.native.history.steps, [...trail, [hashOf(start[0]), 0]])

  await world.collect("web", 21)
  assert.equal(server.worlds.original.seats.web.bag, 0)
  const returned = await run("return")
  assert.deepEqual(NAMES.map(name => hosts[name].state), original)
  assert.equal(returned.worlds.active, "original")
  assert.equal(returned.worlds.branch.seats.web.bag, 21)
  assert.equal(returned.seats.web.hash, hashOf(original[1]))
  assert.deepEqual([byName.native.world, byName.native.lane, byName.native.receipt, byName.native.serial],
    ["world-a", 2, 1, 1])
  assert.equal(byName.native.pickup, pickup)

  // The play above changed neither the checkpoint nor its history.
  await run("branch")
  assert.deepEqual(NAMES.map(name => hosts[name].state), start)
  assert.equal(byName.web.world, "branch-2")
  assert.equal(byName.web.history.steps.length, 2)
})

test("a restore keeps each client's own pause mode", async () => {
  const world = setup()
  world.hosts.web.paused = false
  await world.run("checkpoint")
  world.hosts.web.paused = true
  const { seats } = await world.run("branch")
  assert.deepEqual([seats.native.paused, seats.web.paused, world.hosts.web.paused], [true, false, false])
})

test("operations out of order reach neither the server's worlds nor the frames", async () => {
  const world = setup()
  const before = world.snapshot()
  await assert.rejects(world.run("fork"), /Unknown/)
  await assert.rejects(world.run("branch"), /Save a checkpoint first/)
  await assert.rejects(world.run("return"), /No branch is active/)
  assert.deepEqual(world.server.log, [])
  assertIntact(world, before)

  await world.run("checkpoint")
  await world.run("branch")
  const count = world.server.log.length
  await assert.rejects(world.run("branch"), /Return to the original first/)
  await assert.rejects(world.run("checkpoint"), /Return to the original first/)
  assert.equal(world.server.log.length, count)
  await world.run("return")

  for (const name of NAMES) world.byName[name].world = "world-b"
  world.server.worlds.original.id = "world-b"
  await assert.rejects(world.run("branch"), /earlier hunt/)
})

const web = change => ({ hosts, byName }) => change(hosts.web.state, byName.web, hosts.web)
const UNREADY = [
  ["another schema", web(state => { state[0] = 1 }), /web has an unsupported state schema/],
  ["an offline client", web(state => { state[STATUS] = 2 }), /web is not online/],
  ["a pending request", web(state => { state[PENDING] = 1 }), /web is waiting for the server/],
  ["a held control", web(state => { state[HELD] = 5 }), /web has a held press/],
  ["a held pointer", web(state => { state[POINTER] = 1 }), /web has a held press/],
  ["a suspended client", web(state => { state[SUSPENDED] = 1 }), /web is suspended/],
  ["an update not yet shown", web((_, seat) => { seat.receipt++ }), /web has not shown every server update/],
  ["a stalled seat", web((_, seat) => { seat.stalled = true }), /web missed a server update/],
  ["another world", web((_, seat) => { seat.world = "world-b" }), /different worlds/],
  ["a hero who is waiting", web(state => { state[HERO] = 7 }), /together/],
  ["the same hero twice", web(state => { state[HERO] = 4 }), /together/],
  ["another revision", web((_, _seat, host) => { host.revision = REBUILT }), /did not match/],
  ["a client that cannot hold", web((_, _seat, host) => {
    host.fail.hold = (_reply, { held }) => { if (held) throw Error("no screen") }
  }), /web: no screen/],
]
for (const [name, change, message] of UNREADY) {
  test(`${name} is refused before the server hears of it`, async () => {
    const world = await advanced()
    change(world)
    const before = world.snapshot()
    for (const op of ["checkpoint", "branch"]) await assert.rejects(world.run(op), message)
    assert.deepEqual(world.server.log, [])
    assert.ok(!world.hosts.native.log.includes("restore") && !world.hosts.web.log.includes("restore"))
    assertIntact(world, before)
  })
}

test("both seats must be open, with nobody else", async () => {
  const world = await advanced()
  const extra = new Host("web-2", 5)
  world.seats.set(extra.target.key, { ...world.byName.web, client: extra.target })
  await assert.rejects(world.run("branch"), /extra clients/)
  extra.target.close()
  world.hosts.web.target.close()
  await assert.rejects(world.run("branch"), /Open the web client/)
  assert.deepEqual(world.hosts.native.log, []) // never held
})

const reply = (action, change) => ({ server }) => {
  server.after[action] = worlds => { change(worlds) }
}
const STAGING = [
  ["the server cannot stage", ({ server }) => { server.before.branch = () => { throw Error("no room") } }, /no room/],
  ["the branch does not match", reply("branch", worlds => { worlds.matched = false }), /does not match/],
  ["a match is not confirmed", reply("branch", worlds => { delete worlds.matched }), /does not match/],
  ["the prefix is not confirmed", reply("branch", worlds => { delete worlds.prefixMatched }), /does not match/],
  ["the original changed", reply("branch", worlds => { worlds.originalUnchanged = false }), /original world changed/],
  ["the original is another one", reply("branch", worlds => { worlds.original.id = "x" }), /different original/],
  ["the checkpoint is another one", reply("branch", worlds => { worlds.checkpoint.id = "x" }), /different checkpoint/],
  ["the original stays active", reply("branch", worlds => { worlds.active = "original" }), /wrong world/],
  ["the reply is malformed", reply("branch", worlds => { worlds.branch = null }), /invalid description/],
]
for (const [name, change, message] of STAGING) {
  test(`nothing is drawn when ${name}`, async () => {
    const world = await advanced()
    change(world)
    const before = world.snapshot()
    await assert.rejects(world.run("branch"), message)
    assert.deepEqual(world.server.log, ["branch", "abort"])
    for (const host of NAMES) assert.deepEqual(world.hosts[host].log, ["hold true", "hold false"])
    assertIntact(world, before)
    world.server.before = {}
    world.server.after = {}
    assert.equal((await world.run("branch")).worlds.active, "branch") // and it can be tried again
  })
}

test("an update during the staging cancels it and still reaches the original", async () => {
  const world = await advanced()
  world.server.before.branch = () => world.fact("web", STAGE_FACT, 2)
  await assert.rejects(world.run("branch"), /web received an update meanwhile/)
  await world.idle()
  assert.equal(world.server.worlds.active, "original")
  assert.deepEqual([world.hosts.web.state[PHASE], world.hosts.web.state[RECEIPT]], [2, 1])
  assert.deepEqual([world.byName.web.receipt, world.byName.web.lane], [1, 0])
})

test("an update while the clients draw cancels the switch and still reaches the original", async () => {
  const world = await advanced()
  let sent = false
  world.hosts.web.fail.restore = () => {
    if (!sent) world.fact("native", STAGE_FACT, 3)
    sent = true
  }
  await assert.rejects(world.run("branch"), /native received an update meanwhile/)
  await world.idle()
  assert.ok(!world.server.log.includes("commit"))
  assert.deepEqual([world.hosts.native.state[BAG], world.hosts.native.state[PHASE]], [24, 3])
})

const once = change => {
  let done = false
  return frame => {
    if (done) return
    done = true
    return change(frame)
  }
}
const REDRAWS = [
  ["refuses", () => { throw Error("no screen") }, /no screen/],
  ["draws another hash", frame => ({ ...frame, hash: (frame.hash ^ 1) >>> 0 }), /differs/],
  ["draws another list", frame => ({ ...frame, draws: 8 }), /differs/],
  ["changes a word", frame => ({ ...frame, state: frame.state.with(31, 1) }), /differs/],
  ["loses the pause", frame => ({ ...frame, paused: !frame.paused }), /differs/],
  ["answers for another build", frame => ({ ...frame, revision: REBUILT }), /did not match/],
]
for (const name of NAMES) {
  for (const [what, change, message] of REDRAWS) {
    test(`both clients go back when ${name} ${what}`, async () => {
      const world = await advanced()
      const before = world.snapshot()
      world.hosts[name].fail.restore = once(change)
      await assert.rejects(world.run("branch"), error => message.test(error.message) && error.message.startsWith(name))
      assert.deepEqual(world.server.log, ["branch", "abort"])
      for (const host of NAMES) assert.deepEqual(world.hosts[host].log, ["hold true", "restore", "restore", "hold false"])
      assertIntact(world, before)
    })
  }
}

const COMMITS = [
  ["fails", ({ server }) => { server.before.commit = () => { throw Error("lost it") } }, /lost it/],
  ["names another world", ({ server }) => {
    server.commit = () => { server.staged = null; return server.worlds }
  }, /committed a different world/],
]
for (const [what, change, message] of COMMITS) {
  test(`both clients go back when the commit ${what}`, async () => {
    const world = await advanced()
    const before = world.snapshot()
    change(world)
    await assert.rejects(world.run("branch"), message)
    assert.deepEqual(world.server.log, ["branch", "commit", "abort", "read"])
    assertIntact(world, before)
  })
}

test("a failed return stays on the branch and can be tried again", async () => {
  const world = await advanced()
  const original = world.hosts.native.state.slice()
  await world.run("branch")
  await world.collect("web", 21)
  const branch = world.hosts.web.state.slice()
  const { history } = world.byName.web
  world.server.before.commit = () => { throw Error("lost it") }
  await assert.rejects(world.run("return"), /lost it/)
  assert.deepEqual(world.hosts.web.state, branch)
  assert.equal(world.byName.web.history, history)
  assert.deepEqual([world.byName.web.world, world.byName.web.lane, world.byName.web.stalled], ["branch-1", 1, false])

  world.server.before = {}
  world.server.after.return = worlds => { worlds.originalUnchanged = false }
  await assert.rejects(world.run("return"), /original world changed/)
  world.server.after = {}
  await world.run("return")
  assert.deepEqual(world.hosts.native.state, original)
})

test("an update sent along with the commit belongs to the new world", async () => {
  const world = await advanced()
  world.server.after.commit = () => { world.fact("web", STAGE_FACT, 1) }
  await world.run("branch")
  await world.idle()
  assert.deepEqual([world.hosts.web.state[PHASE], world.hosts.web.state[RECEIPT], world.byName.web.receipt], [1, 1, 1])
  await world.run("return") // its counters still agree
})

test("an update lost to a failed commit asks for a reconnect", async () => {
  const world = await advanced()
  const state = world.hosts.web.state.slice()
  world.server.before.commit = () => {
    world.fact("web", STAGE_FACT, 1)
    throw Error("lost it")
  }
  await assert.rejects(world.run("branch"), /lost it.*web missed a server update.*Reconnect/)
  await world.idle()
  assert.deepEqual(world.hosts.web.state, state)
  const { native, web } = world.byName
  assert.deepEqual([native.stalled, web.stalled, web.lane, web.receipt], [false, true, 0, 0])
  assert.match(web.error, /Reconnect/)
  await assert.rejects(world.run("branch"), /web missed a server update/)
})

test("neither seat is trusted if the server may have committed anyway", async () => {
  for (const broken of [false, true]) {
    const world = await advanced()
    const before = NAMES.map(name => world.hosts[name].state.slice())
    world.server.after.commit = () => { throw Error("no reply") }
    if (broken) world.server.before.read = () => { throw Error("gone") }
    await assert.rejects(world.run("branch"), /no reply.*may not match the server's world/)
    assert.deepEqual(NAMES.map(name => world.hosts[name].state), before)
    for (const name of NAMES) assert.deepEqual([world.byName[name].stalled, world.hosts[name].held], [true, false])
  }
})

test("a failed abort is reported and changes nothing else", async () => {
  const world = await advanced()
  const before = world.snapshot()
  world.server.after.branch = worlds => { worlds.matched = false }
  world.server.before.abort = () => { world.server.staged = null; throw Error("busy") }
  await assert.rejects(world.run("branch"), /does not match.*could not abort. busy/)
  assertIntact(world, before)
})

test("a client that cannot go back is not trusted, and the other one goes back", async () => {
  const world = await advanced()
  const before = world.hosts.native.state.slice()
  let draws = 0
  world.hosts.web.fail.restore = () => { if (++draws === 2) throw Error("no screen") }
  world.server.before.commit = () => { throw Error("lost it") }
  await assert.rejects(world.run("branch"), /lost it.*web could not go back to its frame. no screen/)
  assert.deepEqual(world.hosts.native.state, before)
  assert.deepEqual([world.byName.native.stalled, world.byName.web.stalled], [false, true])
  assert.deepEqual([world.hosts.native.held, world.hosts.web.held], [false, false])
})

test("a client that closes while it draws sends the other one back", async () => {
  const world = await advanced()
  const before = world.hosts.native.state.slice()
  world.hosts.web.fail.restore = () => { world.hosts.web.target.close("tab closed") }
  await assert.rejects(world.run("branch"), error => /tab closed/.test(error.message) && !/release/.test(error.message))
  assert.deepEqual(world.hosts.native.state, before)
  assert.deepEqual([world.hosts.native.held, world.byName.native.stalled], [false, false])
  assert.deepEqual(world.server.log, ["branch", "abort"])
})

test("a checkpoint of an earlier build is never restored", async () => {
  const world = await advanced()
  await world.rebuild(REBUILT)
  await assert.rejects(world.run("branch", REBUILT), /game was rebuilt/)
  await assert.rejects(world.run("branch", REVISION), /another revision/)
  assert.deepEqual(world.server.log, [])
  await world.rebuild(REVISION)
  await world.run("branch")
  assert.equal(world.hosts.native.state[BAG], 0)
})

/** A branch that was played on and then edited. Its original has 24 motes. */
async function edited() {
  const world = await advanced()
  const original = NAMES.map(name => world.hosts[name].state.slice())
  await world.run("branch")
  await world.collect("web", 21)
  await world.rebuild(REBUILT)
  world.server.log.length = 0
  for (const name of NAMES) world.hosts[name].log.length = 0
  return { ...world, original }
}

/** The edited branch, exactly as it was, with a return still possible. */
function assertOnBranch(world, before) {
  assert.deepEqual(world.snapshot(), before)
  for (const name of NAMES) assert.equal(world.hosts[name].revision, REBUILT)
  assert.equal(world.server.worlds.active, "branch")
  assert.equal(world.server.staged, null)
  assert.deepEqual(world.neededBuilds(), [{ revision: REVISION }])
}

test("a return after an edit proves the original in its own build, then reloads the edit", async () => {
  const world = await edited()
  const { hosts, byName, server, original } = world
  const branch = NAMES.map(name => hosts[name].state.slice())
  assert.deepEqual(world.neededBuilds(), [{ revision: REVISION }])
  server.before.commit = () => {
    for (const name of NAMES) assert.deepEqual([hosts[name].revision, hosts[name].held], [REBUILT, true])
  }
  const result = await world.run("return", REBUILT)
  assert.deepEqual(server.log, ["return", "commit"])
  NAMES.forEach((name, i) => {
    assert.deepEqual(hosts[name].log, ["hold true", "load original", "restore", "load edited", "hold false"])
    assert.deepEqual([hosts[name].state, hosts[name].revision, hosts[name].held], [original[i], REBUILT, false])
    assert.deepEqual(result.restored[name], { revision: REVISION, tick: original[i][TICK], draws: 9, hash: hashOf(original[i]) })
    const { revision, hash, previousHash } = result.seats[name]
    assert.deepEqual([revision, hash, previousHash], [REBUILT, hashOf(original[i], REBUILT), hashOf(branch[i], REBUILT)])
    assert.deepEqual([byName[name].world, byName[name].restoring, byName[name].stalled], ["world-a", false, false])
  })
  assert.match(result.note, new RegExp(`exact original frames in build ${REVISION}, then hot reloaded build ${REBUILT}`))
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${PRIVATE}|"state"`))
  assert.deepEqual(world.neededBuilds(), [])

  await assert.rejects(world.run("branch", REBUILT), /game was rebuilt/) // the checkpoint is still outdated
  await world.run("checkpoint", REBUILT)
  await world.run("branch", REBUILT)
})

test("a return without an edit loads nothing and has nothing to explain", async () => {
  const world = await advanced()
  await world.run("branch")
  const result = await world.run("return")
  assert.deepEqual([result.note, result.restored], [undefined, undefined])
  for (const name of NAMES) assert.ok(!world.hosts[name].log.some(line => line.startsWith("load")))
})

test("the original's recording ends at the edit, as after any reload", async () => {
  const world = setup()
  for (const name of NAMES) world.byName[name].history = new History()
  await world.run("checkpoint")
  await world.run("branch")
  await world.rebuild(REBUILT)
  await world.run("return", REBUILT)
  for (const name of NAMES) {
    const { history, client } = world.byName[name]
    await world.enqueue(() => client.request("call", { ...IDLE }))
    assert.equal(history.save(client.latest).boundary, "reload")
  }
})

const refuseOnce = when => {
  let done = false
  return (revision, state) => {
    if (done || !when(revision, state)) return
    done = true
    throw Error("restart required")
  }
}
const DETOURS = [
  ["the original build refuses the branch", host => {
    host.refuse = refuseOnce(revision => revision === REVISION)
  }, /original build cannot show this branch. restart required/],
  ["the original frame differs", host => {
    host.fail.restore = once(frame => ({ ...frame, hash: (frame.hash ^ 1) >>> 0 }))
  }, /restored frame differs/],
  ["the original frame cannot be drawn", host => {
    host.fail.restore = once(() => { throw Error("no screen") })
  }, /no screen/],
  // This one lasts. The way back must not ask the edited build for the original either.
  ["the edited build refuses the original", (host, original) => {
    host.refuse = (revision, state) => {
      if (revision === REBUILT && state[TICK] === original[TICK] && state[BAG] === original[BAG]) throw Error("restart required")
    }
  }, /edited build cannot continue the original hunt. Undo the edit, then return. restart required/],
  ["the edited build changes the original", host => {
    let loads = 0
    host.fail.load = frame => ++loads === 2 ? { ...frame, state: frame.state.with(31, 1) } : undefined
  }, /The reload changed the state/],
]
for (const [i, name] of NAMES.entries()) {
  for (const [what, change, message] of DETOURS) {
    test(`both clients stay on the edited branch when ${what} on ${name}`, async () => {
      const world = await edited()
      const before = world.snapshot()
      const recorded = NAMES.map(seat => world.byName[seat].history.steps.length)
      change(world.hosts[name], world.original[i])
      await assert.rejects(world.run("return", REBUILT), error =>
        message.test(error.message) && error.message.startsWith(name) && !/could not go back/.test(error.message))
      assert.deepEqual(world.server.log, ["return", "abort"])
      assertOnBranch(world, before)
      // Only the hold and the release are part of the branch's recording.
      assert.deepEqual(NAMES.map(seat => world.byName[seat].history.steps.length), recorded.map(steps => steps + 2))

      world.hosts[name].refuse = null
      world.hosts[name].fail = {}
      await world.run("return", REBUILT)
      assert.deepEqual(NAMES.map(seat => world.hosts[seat].state), world.original)
    })
  }
}

test("undoing a refused edit still leads back to the original", async () => {
  const world = await edited()
  world.hosts.web.refuse = (revision, state) => {
    if (revision === REBUILT && state[BAG] === 0) throw Error("restart required")
  }
  await assert.rejects(world.run("return", REBUILT), /Undo the edit/)
  await world.rebuild(REVISION)
  await world.run("return")
  assert.deepEqual(NAMES.map(name => world.hosts[name].state), world.original)
})

test("an update or a failed commit after the reloads goes back to the edited branch", async () => {
  const world = await edited()
  const before = world.snapshot()
  world.server.before.commit = () => { throw Error("lost it") }
  await assert.rejects(world.run("return", REBUILT), /lost it/)
  assert.deepEqual(world.server.log, ["return", "commit", "abort", "read"])
  assertOnBranch(world, before)

  world.server.before = {}
  world.hosts.web.fail.load = once(() => { world.fact("native", STAGE_FACT, 3) })
  await assert.rejects(world.run("return", REBUILT), /native received an update meanwhile/)
  await world.idle()
  assert.equal(world.server.worlds.active, "branch")
  assert.deepEqual([world.hosts.native.state[PHASE], world.hosts.native.revision], [3, REBUILT])
})

test("a client that cannot reload the edit again is not trusted", async () => {
  const world = await edited()
  world.server.before.commit = () => {
    world.hosts.web.refuse = revision => { if (revision === REBUILT) throw Error("no screen") }
    throw Error("lost it")
  }
  await assert.rejects(world.run("return", REBUILT), /lost it.*web could not go back to its frame. no screen/)
  assert.deepEqual([world.byName.native.stalled, world.byName.web.stalled], [false, true])
  assert.deepEqual([world.hosts.native.held, world.hosts.web.held], [false, false])
  assert.equal(world.hosts.native.revision, REBUILT)
})

test("a client that closes on the way sends the other one back to the edited branch", async () => {
  const world = await edited()
  const { state } = world.hosts.native
  world.hosts.web.fail.restore = () => { world.hosts.web.target.close("tab closed") }
  await assert.rejects(world.run("return", REBUILT), error => /tab closed/.test(error.message) && !/release/.test(error.message))
  assert.deepEqual([world.hosts.native.state, world.hosts.native.revision, world.hosts.native.held], [state, REBUILT, false])
  assert.equal(world.byName.native.stalled, false)
  assert.deepEqual(world.server.log, ["return", "abort"])
})

test("a client that cannot resume does not undo a finished switch", async () => {
  const world = await advanced()
  world.hosts.web.fail.hold = (_reply, { held }) => { if (!held) throw Error("no screen") }
  await assert.rejects(world.run("branch"), /branch is complete.*web: no screen/)
  assert.equal(world.server.worlds.active, "branch")
  assert.equal(world.byName.web.world, "branch-1")
  world.hosts.web.fail = {}
  await world.run("return")
  assert.equal(world.hosts.native.state[BAG], 24)
})

test("a failed release is reported beside the first failure", async () => {
  const world = await advanced()
  world.hosts.web.fail.hold = (_reply, { held }) => { if (!held) throw Error("no screen") }
  world.server.before.branch = () => { throw Error("no room") }
  await assert.rejects(world.run("branch"), /no room.*Could not release web: no screen/)
  assert.equal(world.hosts.native.held, false)
})

test("a checkpoint counts only if nothing moved while the server saved it", async () => {
  const world = await advanced()
  world.server.before.checkpoint = () => world.fact("web", STAGE_FACT, 1)
  await assert.rejects(world.run("checkpoint"), /web received an update meanwhile/)
  await world.idle()
  world.server.before = {}
  // The server now has a newer image than the frames kept here.
  await assert.rejects(world.run("branch"), /different checkpoint/)
  await world.run("checkpoint")
  const { seats } = await world.run("branch")
  assert.equal(seats.native.previousHash, seats.native.hash)
})
