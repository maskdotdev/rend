// Checks that an installed game's calls, input, saves, polls and updates never get in each other's way.
// The session is real. The update core, host, store and feed are fakes that refuse overlapping use.
// Usage: node --test --test-timeout=20000 tests/ota-session.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const TICK = 1, HELD = 4, POINTER = 5, SUSPENDED = 10 // checkpoint words
const COMMAND_OF_AN_ANSWER = 2
const LOOK = { ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: 0xffffffff, paused: 2, capture: 0 }
const STEP = { ...LOOK, ticks: 1 }

globalThis.otaCore = options => fakeCore(options)
const CORE = 'data:text/javascript,export const updater = options => globalThis.otaCore(options)'
registerHooks({
  resolve: (name, context, next) => name === './updater.mjs' ? { url: CORE, shortCircuit: true } : next(name, context),
})
const { session } = await import('../platform/updates/session.mjs')
const { launch } = await import('../platform/updates/settings.mjs')
const { httpSource } = await import('../platform/updates/fetch.mjs')

const revisionOf = sequence => sequence.toString(16).padStart(16, '0')
/// Every fake answers in microtasks, so one turn of the event loop finishes all that can finish.
const settle = () => new Promise(resolve => setImmediate(resolve))

/// Fails when a second call arrives before the first has ended.
function alone(label) {
  let running = null
  let paused = null
  async function only(name, job) {
    assert.equal(running, null, `${label} got ${name} during ${running}`)
    if (paused) assert.equal(name, 'save', `${label} got ${name} while ${paused} waits for the feed`)
    running = name
    try {
      await null
      return await job()
    } finally {
      running = null
    }
  }
  /// Lets saves in while the running call waits for `job`. They must have ended when it goes on.
  only.pause = async job => {
    paused = running
    running = null
    try {
      return await job()
    } finally {
      const early = running
      running = paused
      paused = null
      assert.equal(early, null, `${label} went on with ${running} during ${early}`)
    }
  }
  return only
}

/// After a failure here no game runs.
async function orFatal(job) {
  try {
    return await job()
  } catch (error) {
    throw Object.assign(error, { fatal: true })
  }
}

/// Follows the updater's contract with sequences in place of signed heads. `bad` heads roll back.
function fakeCore({ store, host, source, transition = async () => {} }) {
  const only = alone('core')
  const release = () => orFatal(() => host.release())
  let active = null
  let lost = false // neither game could be shown
  const bundle = sequence => ({ revision: revisionOf(sequence) })
  const describe = (outcome, extra) => ({ outcome, ...active, downloaded: [], bytes: 0, ...extra })
  const activate = sequence => { active = { sequence, highWater: sequence, revision: revisionOf(sequence) } }

  return {
    status: () => ({ ...active }),
    boot: () => only('boot', async () => {
      const doc = await store.read()
      const sequence = doc?.sequence ?? 1
      const frame = await host.install(bundle(sequence), doc?.save ?? null)
      activate(sequence)
      await release()
      return describe('booted', { frame })
    }),
    update: () => only('update', async () => {
      const { sequence, bad } = await only.pause(() => source.head())
      await transition('fetched', { sequence })
      if (sequence === active.sequence) return describe('current')
      await only.pause(() => source.object('hash', 1))
      const { state, paused } = await host.hold().catch(async error => {
        await release()
        throw error
      })
      await transition('trial', { sequence })
      const saved = { state, paused }
      let frame = await host.install(bundle(sequence), saved)
      await host.call(STEP)
      if (bad) {
        lost = true
        frame = await orFatal(() => host.install(bundle(active.sequence), saved))
        lost = false
        await release()
        return describe('rolled-back', { frame })
      }
      await store.commit({ sequence, save: saved })
      activate(sequence)
      await transition('confirmed', { sequence })
      await release()
      return describe('updated', { frame })
    }),
    save: ({ revision, state, paused }) => only('save', async () => {
      assert.equal(lost, false, 'saved over an interrupted trial')
      assert.equal(revision, active.revision, 'saved progress of another revision')
      await store.commit({ sequence: active.sequence, save: { state, paused } })
    }),
  }
}

/// Tests replace `head`, `object`, `commit`, `install`, `hold`, `release`, `call` or `closeHost` to stall
/// or fail that part.
function open(t, options = {}) {
  const log = [], results = [], errors = []
  const world = {
    log, results, errors, doc: null, store: null, host: null,
    head: async () => ({ sequence: 1 }), object: async () => {}, commit: async () => {},
  }

  const store = world.store = {
    read: async () => structuredClone(world.doc),
    async commit(doc) {
      await world.commit()
      world.doc = structuredClone(doc)
      log.push('commit ' + doc.save.state[TICK])
    },
    close: async () => { log.push('store closed') },
  }

  const only = alone('host')
  const game = { revision: '', state: null, paused: false, held: false }
  const frame = extra => structuredClone({ revision: game.revision, state: game.state, paused: game.paused, command: 0, ...extra })
  const host = world.host = {
    install: ({ revision }, save) => only('install', async () => {
      assert.ok(game.held || !game.revision, 'installed without a hold')
      await world.install?.()
      Object.assign(game, { revision, held: true, state: [...save?.state ?? words()], paused: save?.paused ?? false })
      return frame()
    }),
    hold: () => only('hold', async () => {
      await world.hold?.()
      game.held = true
      return frame()
    }),
    release: () => only('release', async () => {
      await world.release?.()
      game.held = false
    }),
    call: request => only('call', async () => {
      await world.call?.()
      game.state[TICK] += request.ticks
      return frame()
    }),
    close: () => only('close', async () => {
      log.push('host closed')
      await world.closeHost?.()
    }),
  }

  const app = session({
    store, host, interval: 0,
    source: { head: (...args) => world.head(...args), object: (...args) => world.object(...args) },
    onResult: result => results.push(`${result.outcome} ${result.sequence}`),
    onError: error => errors.push(error.message),
    ...options,
  })
  t.after(() => app.close().catch(() => {}))

  return Object.assign(world, {
    app, game,
    saved: () => world.doc?.save.state[TICK],
    /// Plays on a device: moves the game to `tick` and reports it. Returns the reported frame.
    press(tick, changes = {}, extra) {
      assert.equal(game.held, false, 'a held host drops input')
      Object.assign(game.state, { [TICK]: tick, [HELD]: 0, [POINTER]: 0, [SUSPENDED]: 0, ...changes })
      const reported = frame(extra)
      app.input(reported)
      return reported
    },
  })
}

function words() {
  const state = Array(32).fill(0)
  state[0] = 1
  return state
}

/// Stalls one part of the world until `resolve` or `reject`.
function stall(world, name) {
  const gate = Promise.withResolvers()
  world[name] = () => gate.promise
  return gate
}

const refuses = (promise, message) => assert.rejects(promise, { message })

test('boots once, and refuses to play or update before that', async t => {
  const world = open(t)
  const { app, results } = world
  await refuses(app.call(LOOK), 'session has not started')
  await refuses(app.update(), 'session has not started')

  world.install = async () => { throw new Error('no context') }
  await refuses(app.start(), 'no context')
  await refuses(app.call(LOOK), 'session has not started')
  world.install = null

  const boot = app.start()
  const early = [app.call(STEP), app.update()]
  await refuses(app.start(), 'session has already started')
  assert.equal((await boot).outcome, 'booted')
  assert.equal((await early[0]).state[TICK], 1)
  assert.equal((await early[1]).outcome, 'current')
  await refuses(app.start(), 'session has already started')
  assert.deepEqual(results, ['booted 1', 'current 1'])
  assert.equal(app.status().sequence, 1)
})

test('resumes from the saved progress', async t => {
  const world = open(t)
  world.doc = { sequence: 3, save: { state: words().with(TICK, 40), paused: true } }
  await world.app.start()
  assert.deepEqual([world.game.state[TICK], world.game.paused, world.app.status().sequence], [40, true, 3])
})

test('saves settled input, including the answer to a light', async t => {
  const world = open(t)
  await world.app.start()
  world.press(5, {}, { command: COMMAND_OF_AN_ANSWER })
  assert.equal(world.app.status().unsaved, true)
  await world.app.flush()
  assert.equal(world.saved(), 5)
  assert.equal(world.app.status().unsaved, false)

  world.press(6, { [HELD]: 1, [POINTER]: 7 })
  world.press(7, { [SUSPENDED]: 1 })
  await world.app.flush()
  assert.equal(world.saved(), 5)

  world.game.paused = true
  world.press(8)
  await world.app.flush()
  assert.deepEqual([world.saved(), world.doc.save.paused], [8, true])
})

test('saves only the newest input while the store is busy', async t => {
  const world = open(t)
  await world.app.start()
  const disk = stall(world, 'commit')
  world.press(1)
  await settle()
  for (const tick of [2, 3, 4]) world.press(tick)
  world.commit = async () => {}
  disk.resolve()
  await settle()
  assert.deepEqual(world.log, ['commit 1', 'commit 4'])
})

test('saves what a script plays, but not what it only looks at', async t => {
  const world = open(t)
  await world.app.start()
  await world.app.call(LOOK)
  await world.app.flush()
  assert.equal(world.doc, null)
  const frame = await world.app.call(STEP)
  await world.app.flush()
  assert.deepEqual([frame.state[TICK], world.saved()], [1, 1])
  await world.app.call({ ...LOOK, paused: 1 })
  await world.app.flush()
  assert.deepEqual(world.log, ['commit 1', 'commit 1'])
})

test('a late reply does not replace newer input', async t => {
  const world = open(t)
  await world.app.start()
  const reply = stall(world, 'call')
  const call = world.app.call(STEP)
  await settle()
  world.press(50)
  world.game.state[TICK] = 9 // the reply describes an earlier moment
  reply.resolve()
  await call
  await world.app.flush()
  assert.equal(world.saved(), 50)
})

test('play goes on during a slow download, and the held progress moves to the new version', async t => {
  const world = open(t)
  await world.app.start()
  world.head = async () => ({ sequence: 2 })
  const network = stall(world, 'object')
  const update = world.app.update()
  await settle()

  assert.equal((await world.app.call(STEP)).revision, revisionOf(1))
  world.press(10)
  world.game.state[TICK] = 25 // the clock runs on after the last input
  await settle()
  assert.deepEqual([world.log, world.doc.sequence], [['commit 1', 'commit 10'], 1])

  network.resolve()
  assert.equal((await update).outcome, 'updated')
  await world.app.flush()
  assert.deepEqual(world.log.slice(2), ['commit 25'], 'input from the old version was saved over the new one')
  assert.deepEqual([world.doc.sequence, world.app.status().unsaved], [2, false])
})

test('saves and flushes while any download stalls, but starts no other update', async t => {
  for (const part of ['head', 'object']) {
    await t.test(part, async t => {
      const world = open(t)
      await world.app.start()
      let heads = 0
      world.head = async () => { heads++; return { sequence: 2 } }
      const network = Promise.withResolvers()
      const answer = world[part]
      world[part] = async () => { await network.promise; return answer() }
      const updates = [world.app.update(), world.app.update()]
      await settle()

      world.press(5)
      await settle()
      assert.deepEqual([world.saved(), world.app.status().unsaved], [5, false], 'saved without being asked')
      await world.app.call(STEP)
      await world.app.flush()
      assert.deepEqual([world.saved(), world.doc.sequence], [6, 1])
      assert.equal(heads, part === 'head' ? 0 : 1)

      network.resolve()
      assert.deepEqual((await Promise.all(updates)).map(({ outcome }) => outcome), ['updated', 'current'])
      assert.deepEqual([world.saved(), world.doc.sequence, heads, world.errors], [6, 2, 2, []])
    })
  }
})

test('a save asked for while the update works runs as soon as it downloads again', async t => {
  const check = Promise.withResolvers()
  const world = open(t, { transition: async name => { if (name === 'fetched') await check.promise } })
  await world.app.start()
  world.head = async () => ({ sequence: 2 })
  const network = stall(world, 'object')
  const update = world.app.update()
  await settle()
  world.press(5)
  let flushed = false
  const flush = world.app.flush().then(() => { flushed = true })
  await settle()
  assert.deepEqual([world.log, flushed], [[], false])

  check.resolve()
  await flush // the object has not arrived
  assert.deepEqual(world.log, ['commit 5'])
  network.resolve()
  assert.equal((await update).outcome, 'updated')
})

test('however a download ends, the update goes on only after the save under way', async t => {
  const endings = {
    arrives: [({ network }) => network.resolve(), 'updated', ['commit 1', 'commit 2', 'commit 2']],
    fails: [({ network }) => network.reject(new Error('offline')), 'offline', ['commit 1', 'commit 2']],
    'is given up': [
      ({ app }) => { app.close() }, 'session is closed', ['commit 1', 'commit 2', 'host closed', 'store closed'],
    ],
  }
  for (const [name, [end, expected, log]] of Object.entries(endings)) {
    await t.test(name, async t => {
      const world = open(t)
      await world.app.start()
      world.head = async () => ({ sequence: 2 })
      world.network = stall(world, 'object')
      let settled = null
      const update = world.app.update().then(({ outcome }) => outcome, error => error.message)
      update.then(value => { settled = value })
      await settle()
      const disk = stall(world, 'commit')
      world.press(1)
      await settle()
      world.press(2) // its save is queued behind the first

      end(world)
      await settle()
      assert.deepEqual([settled, world.game.held, world.log], [null, false, []])
      world.commit = async () => {}
      disk.resolve()
      assert.equal(await update, expected)
      await settle()
      assert.deepEqual([world.log, world.errors], [log, []])
    })
  }
})

test('a save that fails during a download stops neither the update nor the next save', async t => {
  const world = open(t)
  await world.app.start()
  world.head = async () => ({ sequence: 2 })
  const network = stall(world, 'object')
  const update = world.app.update()
  await settle()
  world.commit = failing('disk full')
  world.press(1)
  await refuses(world.app.flush(), 'disk full')
  assert.deepEqual([world.errors, world.app.status().unsaved], [['disk full'], true])

  world.commit = async () => {}
  await world.app.flush()
  assert.deepEqual([world.saved(), world.app.status().unsaved], [1, false])
  network.resolve()
  assert.equal((await update).outcome, 'updated')
  assert.deepEqual([world.saved(), world.doc.sequence], [1, 2])
})

test('a call waits while an update holds the game', async t => {
  const trial = Promise.withResolvers()
  const world = open(t, { transition: async name => { if (name === 'trial') await trial.promise } })
  await world.app.start()
  world.head = async () => ({ sequence: 2 })
  const update = world.app.update()
  await settle()
  let answered = false
  const call = world.app.call(STEP).finally(() => { answered = true })
  await settle()
  assert.deepEqual([world.game.held, answered], [true, false])
  trial.resolve()
  await update
  assert.equal((await call).revision, revisionOf(2))
})

test('ignores old input that arrives during or after an activation', async t => {
  let old
  const world = open(t, { transition: async name => { if (name === 'trial') world.app.input(old) } })
  await world.app.start()
  old = world.press(10)
  world.game.state[TICK] = 20
  world.head = async () => ({ sequence: 2 })
  await world.app.update()
  const fresh = world.press(30)
  world.app.input(old)
  await world.app.flush()
  assert.equal(fresh.revision, revisionOf(2))
  assert.deepEqual([world.doc.sequence, world.saved()], [2, 30])
})

test('a rollback keeps the progress taken when the game was held', async t => {
  let old
  const world = open(t, { transition: async name => { if (name === 'trial') world.app.input(old) } })
  await world.app.start()
  world.head = async () => ({ sequence: 2, bad: true })
  const network = stall(world, 'object')
  const update = world.app.update()
  await settle()
  old = world.press(10)
  world.game.state[TICK] = 25
  network.resolve()
  assert.equal((await update).outcome, 'rolled-back')
  await world.app.flush()
  assert.deepEqual([world.doc.sequence, world.saved(), world.game.held], [1, 25, false])
})

test('a failed update still saves the input that waited for it', async t => {
  const check = Promise.withResolvers()
  const world = open(t, { transition: () => check.promise })
  await world.app.start()
  const update = world.app.update()
  await settle()
  world.press(12)
  await settle()
  assert.equal(world.doc, null)
  check.reject(new Error('bad head'))
  await refuses(update, 'bad head')
  await settle()
  assert.equal(world.saved(), 12)
  assert.deepEqual(world.errors, [], 'the caller already has this error')
})

test('polls one at a time and reports only news', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const world = open(t, { interval: 2000 })
  let heads = 0
  const serve = sequence => async () => { heads++; return { sequence } }
  world.head = serve(1)
  await world.app.start()
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(2000)
    await settle()
  }
  assert.equal(heads, 3)
  assert.deepEqual(world.results, ['booted 1', 'current 1'])

  // A stalled poll is the only one, and a requested update follows it.
  const network = stall(world, 'head')
  t.mock.timers.tick(2000)
  await settle()
  world.head = serve(2)
  const update = world.app.update()
  t.mock.timers.tick(60_000)
  await settle()
  assert.equal(heads, 3)
  network.resolve({ sequence: 1 })
  assert.equal((await update).outcome, 'updated')
  assert.equal(heads, 4)

  // The request restarted the pause.
  t.mock.timers.tick(1999)
  await settle()
  assert.equal(heads, 4)
  t.mock.timers.tick(1)
  await settle()
  assert.equal(heads, 5)
  assert.deepEqual(world.results, ['booted 1', 'current 1', 'updated 2', 'current 2'])

  // No poll comes due behind a stalled request.
  const slow = stall(world, 'head')
  const request = world.app.update()
  await settle()
  t.mock.timers.tick(60_000)
  world.head = serve(2)
  slow.resolve({ sequence: 2 })
  await request
  await settle()
  assert.equal(heads, 5)
})

test('polls less often while the feed is down, and reports each failure once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const world = open(t, { interval: 2000 })
  await world.app.start()
  let heads = 0
  const fail = message => async () => { heads++; throw new Error(message) }
  world.head = fail('offline')
  t.mock.timers.tick(2000)
  await settle()
  for (const delay of [4000, 8000, 16_000, 32_000, 60_000, 60_000]) {
    const before = heads
    t.mock.timers.tick(delay - 1)
    await settle()
    assert.equal(heads, before, `polled before ${delay} ms`)
    t.mock.timers.tick(1)
    await settle()
    assert.equal(heads, before + 1, `did not poll after ${delay} ms`)
  }
  assert.deepEqual(world.errors, ['offline'])

  world.head = async () => ({ sequence: 1 })
  t.mock.timers.tick(60_000)
  await settle()
  assert.deepEqual(world.results, ['booted 1', 'current 1'])
  world.head = fail('offline')
  t.mock.timers.tick(2000)
  await settle()
  assert.deepEqual(world.errors, ['offline', 'offline'])
})

test('an interval of 0 never polls, and a bad one is refused', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const world = open(t)
  world.head = () => assert.fail('polled')
  await world.app.start()
  t.mock.timers.tick(1_000_000)
  await settle()
  assert.deepEqual(world.errors, [])
  for (const interval of [-1, 1.5, NaN, '2000', 2 ** 31]) {
    assert.throws(() => open(t, { interval }), { message: 'invalid update interval' })
  }
})

test('a callback that throws does not stop anything', async t => {
  const errors = []
  const world = open(t, {
    onResult: () => { throw new Error('bad result handler') },
    onError: error => { errors.push(error.message); throw new Error('bad error handler') },
  })
  assert.equal((await world.app.start()).outcome, 'booted')
  world.head = async () => ({ sequence: 2 })
  assert.equal((await world.app.update()).outcome, 'updated')
  assert.deepEqual(errors, ['bad result handler', 'bad result handler'])
  world.press(3)
  await world.app.flush()
  assert.equal(world.saved(), 3)
})

test('keeps progress that could not be saved, and tries again', async t => {
  const world = open(t)
  await world.app.start()
  world.commit = async () => { throw new Error('disk full') }
  world.press(1)
  await settle()
  world.press(2)
  await settle()
  assert.deepEqual(world.errors, ['disk full'])
  await refuses(world.app.flush(), 'disk full')
  assert.equal(world.app.status().unsaved, true)

  world.commit = async () => {}
  await world.app.update() // any check retries
  await settle()
  assert.deepEqual([world.saved(), world.app.status().unsaved], [2, false])

  world.commit = async () => { throw new Error('disk full') }
  world.press(3)
  await settle()
  assert.deepEqual(world.errors, ['disk full', 'disk full'])
})

test('flush waits for calls requested before it, and for an update that holds the game', async t => {
  const trial = Promise.withResolvers()
  const world = open(t, { transition: async name => { if (name === 'trial') await trial.promise } })
  await world.app.start()
  const reply = stall(world, 'call')
  const done = []
  world.app.call(STEP).then(() => done.push('call'))
  const first = world.app.flush().then(() => done.push('flush'))
  await settle()
  assert.deepEqual(done, [])
  world.call = null
  reply.resolve()
  await first
  assert.deepEqual([done, world.saved()], [['call', 'flush'], 1])

  world.head = async () => ({ sequence: 2 })
  world.app.update().then(() => done.push('update'))
  await settle()
  const second = world.app.flush().then(() => done.push('flush'))
  await settle()
  assert.equal(done.length, 2)
  trial.resolve()
  await second
  assert.deepEqual(done.slice(2), ['update', 'flush'])
  assert.deepEqual([world.doc.sequence, world.saved()], [2, 1])
})

test('close gives up a stalled download, saves, and closes each part once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const world = open(t, { interval: 2000 })
  await world.app.start()
  stall(world, 'head')
  const update = world.app.update()
  const queued = world.app.update()
  const refused = [refuses(update, 'session is closed'), refuses(queued, 'session is closed')]
  await settle()
  world.press(9)
  world.closeHost = async () => world.app.input({ ...world.game, state: words().with(TICK, 11) })
  await Promise.all([world.app.close(), world.app.close(), ...refused])
  assert.deepEqual(world.log, ['commit 9', 'host closed', 'commit 11', 'store closed'])

  world.app.input({ ...world.game, state: words().with(TICK, 12) })
  t.mock.timers.tick(1_000_000)
  await settle()
  for (const request of [() => world.app.start(), () => world.app.update(), () => world.app.call(LOOK), () => world.app.flush()]) {
    await refuses(request(), 'session is closed')
  }
  await world.app.close()
  assert.equal(world.log.length, 4)
  assert.deepEqual(world.errors, [])
})

/// Starts an update against a real feed that stalls before the headers or, if `partial`, during the body.
async function stalledFeed(t, part, partial) {
  const waiting = Promise.withResolvers()
  const cut = Promise.withResolvers()
  const server = createServer((_, response) => {
    response.on('close', () => cut.resolve(!response.writableFinished))
    if (partial) response.writeHead(200, { 'content-length': 100 }).write('partial')
    else waiting.resolve()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const fetcher = async (...args) => {
    const response = await fetch(...args)
    setImmediate(waiting.resolve) // by then the body is being read
    return response
  }
  const source = httpSource(`http://127.0.0.1:${server.address().port}`, { timeout: 60_000, fetcher })
  const world = open(t)
  await world.app.start()
  world.head = part === 'head' ? source.head : async () => ({ sequence: 2 })
  world.object = (hash, size, options) => source.object('ab'.repeat(32), 100, options)
  const update = refuses(world.app.update(), 'session is closed')
  await waiting.promise
  return { world, update, cut: cut.promise }
}

test('close hangs up on a stalled feed at once', async t => {
  for (const part of ['head', 'object']) {
    for (const partial of [false, true]) {
      await t.test(`${part}, ${partial ? 'during the body' : 'before the headers'}`, async t => {
        const { world, update, cut } = await stalledFeed(t, part, partial)
        await world.app.close()
        await update
        assert.equal(await cut, true)
        assert.deepEqual([world.log, world.errors], [['host closed', 'store closed'], []])
      })
    }
  }
})

test('close needs nothing from the source, whatever it does with the signal', async t => {
  const answers = {
    'ignores it': () => {},
    'fails at once': ({ reject }) => reject(new Error('aborted')),
    'fails late': ({ reject }) => setImmediate(reject, new Error('aborted')),
    'arrives late': ({ resolve }) => setImmediate(resolve, { sequence: 2 }),
  }
  for (const [name, answer] of Object.entries(answers)) {
    await t.test(name, async t => {
      const world = open(t)
      await world.app.start()
      let given
      world.head = ({ signal }) => {
        given = signal
        const network = Promise.withResolvers()
        signal.addEventListener('abort', () => answer(network), { once: true })
        return network.promise
      }
      world.object = () => assert.fail('the update went on')
      const update = refuses(world.app.update(), 'session is closed')
      await settle()
      assert.equal(given.aborted, false)
      world.press(4)
      await world.app.close()
      await update
      assert.equal(given.reason.message, 'session is closed')
      const log = ['commit 4', 'host closed', 'store closed']
      assert.deepEqual(world.log, log)
      await settle()
      await settle()
      assert.deepEqual([world.log, world.errors], [log, []])
    })
  }
})

test('close lets an activation under way finish', async t => {
  const trial = Promise.withResolvers()
  const world = open(t, { transition: async name => { if (name === 'trial') await trial.promise } })
  await world.app.start()
  world.head = async () => ({ sequence: 2 })
  const update = world.app.update()
  await settle()
  const close = world.app.close()
  await settle()
  assert.deepEqual(world.log, [])
  trial.resolve()
  assert.equal((await update).outcome, 'updated')
  await close
  assert.deepEqual(world.log, ['commit 0', 'host closed', 'store closed'])
})

test('closes the store even if the last save and the host fail', async t => {
  const world = open(t)
  await world.app.start()
  world.commit = async () => { throw new Error('disk full') }
  world.closeHost = async () => { throw new Error('window stuck') }
  world.press(1)
  await refuses(world.app.close(), 'window stuck')
  assert.deepEqual(world.errors, ['disk full'])
  assert.deepEqual(world.log, ['host closed', 'store closed'])
})

// No game left

const failing = message => async () => { throw new Error(message) }

/// Makes the next update fail its trial, and then the return to the old game.
function loseBoth(world) {
  let installs = 0
  world.head = async () => ({ sequence: 2, bad: true })
  world.install = async () => { if (++installs === 2) throw new Error('no way back') }
}

test('a poll that loses both games closes everything, tells every waiting caller, and saves nothing more', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const trial = Promise.withResolvers()
  const world = open(t, {
    interval: 2000,
    transition: async name => { if (name === 'trial') await trial.promise },
    onFatal: error => world.log.push('fatal: ' + error.message),
  })
  const { app, log } = world
  await app.start()
  loseBoth(world)
  const network = stall(world, 'object')
  t.mock.timers.tick(2000)
  await settle()
  const old = world.press(10)
  await settle()
  assert.deepEqual(log, ['commit 10'])
  world.game.state[TICK] = 20 // the save of the held game waits for the poll
  network.resolve()
  await settle()
  const waiting = [refuses(app.call(STEP), 'no way back'), refuses(app.update(), 'no way back')]
  trial.resolve()
  await Promise.all(waiting)
  await settle()
  assert.deepEqual(log, ['commit 10', 'host closed', 'store closed', 'fatal: no way back'])

  world.head = () => assert.fail('polled')
  app.input(old)
  t.mock.timers.tick(1_000_000)
  await settle()
  for (const request of [() => app.start(), () => app.update(), () => app.call(LOOK), () => app.flush()]) {
    await refuses(request(), 'no way back')
  }
  await app.close()
  assert.equal(log.length, 4)
  assert.deepEqual([world.doc.sequence, world.saved()], [1, 10])
  assert.equal(app.status().unsaved, false)
  assert.deepEqual([world.errors, world.results], [[], ['booted 1']])
})

test('a game that cannot resume ends the session, whatever the update had reached', async t => {
  const cases = {
    'after a confirmation': [{ sequence: 2 }, {}, 2, 20],
    'after a rollback': [{ sequence: 2, bad: true }, {}, 1, 20],
    'after a failed hold': [{ sequence: 2 }, { hold: failing('no answer') }, 1, 10], // the last input is still worth saving
  }
  for (const [name, [head, faults, sequence, tick]] of Object.entries(cases)) {
    await t.test(name, async t => {
      const fatal = []
      const world = open(t, { onFatal: error => fatal.push([error.message, world.log.at(-1)]) })
      await world.app.start()
      const network = stall(world, 'object')
      world.head = async () => head
      const update = refuses(world.app.update(), 'frozen')
      await settle()
      world.press(10)
      world.game.state[TICK] = 20
      Object.assign(world, faults, { release: failing('frozen') })
      network.resolve()
      await update
      await settle()
      assert.deepEqual(fatal, [['frozen', 'store closed']])
      assert.deepEqual([world.doc.sequence, world.saved()], [sequence, tick])
      assert.deepEqual(world.errors, [])
    })
  }
})

test('a rollback or a refused update is not fatal', async t => {
  const world = open(t, { onFatal: () => assert.fail('fatal') })
  await world.app.start()
  world.head = async () => ({ sequence: 2, bad: true })
  assert.equal((await world.app.update()).outcome, 'rolled-back')
  world.hold = failing('held press')
  await refuses(world.app.update(), 'held press')
  world.hold = null
  world.head = async () => ({ sequence: 3 })
  assert.equal((await world.app.update()).outcome, 'updated')
  assert.equal((await world.app.call(STEP)).revision, revisionOf(3))
})

test('without a fatal handler, or if one throws, the error handler hears of it', async t => {
  const quiet = open(t)
  await quiet.app.start()
  loseBoth(quiet)
  quiet.closeHost = failing('window stuck')
  await refuses(quiet.app.update(), 'no way back')
  await settle()
  assert.deepEqual(quiet.errors, ['window stuck', 'no way back'])
  assert.deepEqual(quiet.log, ['host closed', 'store closed'])

  const broken = open(t, { onFatal: () => { throw new Error('bad fatal handler') } })
  await broken.app.start()
  loseBoth(broken)
  await refuses(broken.app.update(), 'no way back')
  await settle()
  assert.deepEqual(broken.errors, ['bad fatal handler'])
})

/// Launches as a shell does, over the fakes of `open`. `leave(reason)` is the player closing the window.
async function shell(t, prepare = () => {}) {
  const world = open(t)
  const { log } = world
  prepare(world)
  const core = globalThis.otaCore
  globalThis.otaCore = options => core({ ...options, source: { head: () => world.head(), object: () => world.object() } })
  t.after(() => { globalThis.otaCore = core })
  const app = await launch({
    config: { feed: 'http://127.0.0.1:1/', key: '0'.repeat(64), baseHash: '0'.repeat(64), interval: 0 },
    openStore: async () => world.store,
    openHost: async ({ onClose }) => {
      world.leave = onClose
      return world.host
    },
    onError: error => log.push('error: ' + error.message),
    onClose: reason => log.push('closed: ' + reason),
    onFatal: error => log.push('fatal: ' + error.message),
  }).catch(error => {
    log.push('launch: ' + error.message)
  })
  return { world, app, log }
}

test('a launched game reports one ending, after everything is closed', async t => {
  await t.test('when both games are lost', async t => {
    const { world, app, log } = await shell(t)
    loseBoth(world)
    await refuses(app.update(), 'no way back')
    await settle()
    assert.deepEqual(log, ['host closed', 'store closed', 'fatal: no way back'])
  })

  await t.test('when the player closes the window during a trial', async t => {
    const { world, app, log } = await shell(t)
    loseBoth(world)
    world.hold = async () => { world.leave('window closed') }
    await refuses(app.update(), 'no way back')
    await settle()
    assert.deepEqual(log, ['host closed', 'store closed', 'closed: window closed'])
  })

  await t.test('when the first game cannot run', async t => {
    const { app, log } = await shell(t, world => { world.release = failing('frozen') })
    await settle()
    assert.equal(app, undefined)
    assert.deepEqual(log, ['host closed', 'store closed', 'launch: frozen'])
  })
})
