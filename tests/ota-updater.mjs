// Checks that an update can fail or die at any point without losing the working game or its save.
// The updater, the manifests and the signatures are real. The store, the feed and the host are fakes.
// Usage: node --test --test-timeout=60000 tests/ota-updater.mjs (Node 22.13 or later)
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { test } from 'node:test'
import { ROLES, sha256 } from '../platform/updates/manifest.mjs'
import { session } from '../platform/updates/session.mjs'
import { updater } from '../platform/updates/updater.mjs'

const PROFILE = {
  title: 'wispwake', channel: 'internal', shell: 1, abi: 2, protocol: 1, save: 1,
  capabilities: ['material', 'sprites', 'wasm'],
}
const NOW = 1_800_000_000_000
const LATER = NOW + 1000
const HOOKS = ['fetched', 'verified', 'staged', 'trial', 'presented', 'confirmed']
const [TICK, SCORE, HELD, POINTER, SUSPENDED] = [1, 2, 4, 5, 10] // checkpoint words

// Signed games

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { privateKey, raw: new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)) }
}
const KEY = keyPair()

const utf8 = text => new TextEncoder().encode(text)

/// The rules are the module's text, so the fake host can read what it should do.
const game = (name, rules = {}) =>
  new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...utf8(JSON.stringify({ name, ...rules }))])
const rulesOf = bytes => JSON.parse(new TextDecoder().decode(bytes.subarray(8)))

function png(name, width, height) {
  const size = value => [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255]
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...size(width), ...size(height),
    ...utf8(name.padEnd(20)), 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ])
}
const lake = name => png(name, 960, 540)
const atlas = name => png(name, 1024, 512)
const material = water => utf8(JSON.stringify({ water, glow: 1, exposure: 1, hue: 0 }))

const FIRST = { game: game('one'), lake: lake('one'), atlas: atlas('one'), material: material(1) }

/// A signed head and its objects. `change` overrides manifest fields.
async function publish(sequence, files = {}, change = {}, key = KEY) {
  const all = { ...FIRST, ...files }
  const objects = new Map()
  const described = {}
  for (const role of ROLES) {
    const hash = await sha256(all[role])
    objects.set(hash, all[role])
    described[role] = { sha256: hash, size: all[role].length }
  }
  const manifest = {
    format: 1, title: 'wispwake', channel: 'internal', sequence, expires: LATER, action: 'update',
    shell: { min: 1, max: 2 }, abi: 2, protocol: 1, save: 1, capabilities: PROFILE.capabilities, files: described,
    ...change,
  }
  const payload = Buffer.from(JSON.stringify(manifest))
  const head = new Uint8Array(utf8(JSON.stringify({
    payload: payload.toString('base64url'), signature: sign(null, payload, key.privateKey).toString('base64url'),
  })))
  const revision = (await sha256(head)).slice(0, 16)
  return { head, objects, revision, hash: role => described[role].sha256 }
}

const ONE = await publish(1)
const TWO = await publish(2, { game: game('two'), material: material(2) })
const THREE = await publish(3, { game: game('three') })

// Fakes

/// Serves one published game and counts what was asked for.
function feed(published) {
  const self = {
    published, heads: 0, asked: [],
    async head() {
      self.heads++
      return self.published.head
    },
    async object(hash, size) {
      self.asked.push(hash)
      const bytes = self.published.objects.get(hash)
      if (!bytes) throw new Error('HTTP 404')
      assert.equal(typeof size, 'number')
      return bytes
    },
  }
  return self
}

const offline = {
  async head() { throw new Error('feed unavailable') },
  async object() { throw new Error('feed unavailable') },
}

/// `disk` survives a crash. `fail(op, n)` may return 'before' or 'after', for a write that is lost or
/// one that lands although it reports an error.
function openStore(disk = { doc: null, objects: new Map() }, fail = () => null) {
  let count = 0
  const write = async (op, apply) => {
    const when = fail(op, count++)
    if (when === 'before') throw new Error('disk full')
    apply()
    if (when === 'after') throw new Error('disk full')
  }
  return {
    disk,
    get writes() { return count },
    async read() { return disk.doc && JSON.parse(disk.doc) },
    commit: doc => write('commit', () => {
      const text = JSON.stringify(doc)
      assert.ok(text.length <= 64 * 1024)
      assert.deepEqual(JSON.parse(text), doc)
      disk.doc = text
    }),
    async get(hash) { return disk.objects.get(hash)?.slice() ?? null },
    put: (hash, bytes) => write('put', () => disk.objects.set(hash, bytes.slice())),
    prune: keep => write('prune', () => {
      for (const hash of disk.objects.keys()) if (!keep.has(hash)) disk.objects.delete(hash)
    }),
    async close() {},
  }
}

const copy = disk => ({ doc: disk.doc, objects: new Map(disk.objects) })

function hashOf(words) {
  let hash = 2166136261
  for (const word of words) hash = Math.imul(hash ^ word, 16777619)
  return hash >>> 0
}

/// A window running the rules in the game file. `fail(op, n)` returns true to refuse one request.
function openHost({ paused = false, fail = () => false } = {}) {
  let count = 0
  const request = op => {
    if (fail(op, count++)) throw new Error(`host refused ${op}`)
  }
  const host = {
    running: null, state: null, paused, held: false, installs: [], calls: 0,
    get requests() { return count },
    frame(more = {}) {
      const { revision, name, rules } = host.running
      const words = [...host.state, host.paused ? 1 : 0, ...utf8(name)]
      return {
        type: 'frame', revision, state: [...host.state], paused: host.paused, hash: hashOf(words),
        draws: rules.draws ?? 9, command: 0, activated: 0, ...more,
      }
    },
    async hold() {
      request('hold')
      assert.ok(host.running)
      host.held = true
      return host.frame(host.holding)
    },
    async install(bundle, save) {
      const { manifest, files, revision } = bundle
      for (const role of ROLES) assert.equal(await sha256(files[role]), manifest.files[role].sha256)
      if (host.running) assert.ok(host.held, 'an install needs a held clock')
      const { name, ...rules } = rulesOf(files.game)
      host.installs.push({ name, save: structuredClone(save) })
      request('install')
      if (rules.broken) throw new Error('game trapped')
      if (rules.refusesSave && save) throw new Error('invalid checkpoint')
      host.held = true
      host.running = { revision, name, rules }
      if (save) {
        host.state = [...save.state]
        host.paused = save.paused
      } else {
        host.state = [1, ...new Array(31).fill(0)]
        host.paused = paused
      }
      if (rules.migrates) host.state[SCORE] += 1
      if (rules.unpauses) host.paused = false
      return host.frame(rules.frame)
    },
    async call(body) {
      request('call')
      assert.deepEqual(body, { ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: 0xffffffff, paused: 2, capture: 0 })
      assert.ok(host.held)
      host.calls++
      if (host.running.rules.drifts) host.state[TICK]++
      return host.frame(host.running.rules.again)
    },
    async release() {
      request('release')
      host.held = false
    },
    async close() {},
    /// Plays on, as a person would while the clock runs.
    play(score) {
      assert.ok(!host.held, 'the game is frozen')
      host.state[TICK] += 60
      host.state[SCORE] = score
      return host.frame({ activated: 1, command: 1 }) // the receipt of a tap
    },
  }
  return host
}

/// One launch of the shell.
function launch({ disk, source = offline, base = ONE, host = openHost(), store = openStore(disk), ...options } = {}) {
  const bundled = feed(base)
  const feeds = source.published || source === offline ? source : feed(source)
  const app = updater({
    store, host, key: KEY.raw, profile: PROFILE, base: bundled, source: feeds, now: () => NOW, ...options,
  })
  return { app, host, store, disk: store.disk, base: bundled, feed: feeds }
}

/// A device that installed ONE and scored 500.
async function played(options) {
  const device = launch(options)
  await device.app.boot()
  assert.equal(await device.app.save(device.host.play(500)), true)
  return device
}

const poseOf = host => ({ state: [...host.state], paused: host.paused })

// The first start and ordinary boots

test('the first start installs the bundled game without the feed', async () => {
  const { app, host, disk, base } = launch()
  assert.deepEqual(app.status(), { sequence: null, highWater: null, revision: null })
  const { frame, ...result } = await app.boot()
  assert.deepEqual(result, {
    outcome: 'installed', sequence: 1, highWater: 1, revision: ONE.revision, downloaded: [], bytes: 0,
  })
  assert.equal(frame.revision, ONE.revision)
  assert.equal(host.installs[0].save, null)
  assert.equal(host.held, false)
  assert.equal(base.asked.length, 4)
  assert.equal(JSON.parse(disk.doc).active.head, new TextDecoder().decode(ONE.head))
  assert.deepEqual(app.status(), { sequence: 1, highWater: 1, revision: ONE.revision })
  await assert.rejects(app.boot(), /already started/)
})

test('a boot restores the exact save, long after expiry and without writing', async () => {
  for (const paused of [false, true]) {
    const before = await played({ host: openHost({ paused }) })
    const pose = poseOf(before.host)
    const store = openStore(before.disk, () => 'before')
    const { app, host } = launch({ store, now: () => LATER * 2 })
    const result = await app.boot()
    assert.equal(result.outcome, 'booted')
    assert.equal('reason' in result, false)
    assert.deepEqual(poseOf(host), pose)
    assert.equal(store.writes, 0)
  }
})

test('a first game that cannot start leaves nothing behind and can be tried again', async () => {
  let refuse = true
  const host = openHost({ fail: op => refuse && op === 'install' })
  const { app, disk } = launch({ host })
  await assert.rejects(app.boot(), /game 1 did not start: host refused install/)
  assert.equal(disk.doc, null)
  await assert.rejects(app.update(), /start the game before updating/)
  await assert.rejects(app.save({}), /start the game before saving/)
  refuse = false
  assert.equal((await app.boot()).outcome, 'installed')
})

test('the bundled game must be signed for this shell, even when it is not needed', async () => {
  const { disk } = await played()
  const stranger = await publish(1, {}, {}, keyPair())
  await assert.rejects(launch({ disk, base: stranger }).app.boot(), /signature/)
  const other = await publish(1, {}, { channel: 'beta' })
  await assert.rejects(launch({ disk, base: other }).app.boot(), /channel beta/)
})

// Updates

test('an update keeps the save and downloads only what changed', async () => {
  const { app, host, disk, feed, base } = await played({ source: TWO })
  host.play(700) // newer than the last autosave
  const pose = poseOf(host)
  const { frame, ...result } = await app.update()
  assert.deepEqual(result, {
    outcome: 'updated', sequence: 2, highWater: 2, revision: TWO.revision, downloaded: ['game', 'material'],
    bytes: TWO.objects.get(TWO.hash('game')).length + TWO.objects.get(TWO.hash('material')).length,
  })
  assert.deepEqual(feed.asked, [TWO.hash('game'), TWO.hash('material')])
  assert.deepEqual({ state: frame.state, paused: frame.paused }, pose)
  assert.deepEqual(poseOf(host), pose)
  assert.equal(host.held, false)
  const doc = JSON.parse(disk.doc)
  assert.deepEqual(doc.active.save, pose)
  assert.deepEqual(doc.previous, { head: new TextDecoder().decode(ONE.head), save: pose })
  assert.equal(base.asked.length, 4) // the two shared images never leave memory

  // Everything the update needs is now on the device.
  const next = launch({ disk })
  assert.equal((await next.app.boot()).sequence, 2)
  assert.equal(next.base.asked.length, 0)
  assert.deepEqual(poseOf(next.host), pose)
})

test('a rule swap reuses authenticated art without reading or writing it again', async () => {
  const { app, feed, store } = await played({ source: TWO })
  await app.update()
  const reads = [], writes = []
  const { get, put } = store
  store.get = hash => { reads.push(hash); return get(hash) }
  store.put = (hash, bytes) => { writes.push(hash); return put(hash, bytes) }
  const next = feed.published = await publish(3, { game: game('three'), material: material(2) })
  assert.deepEqual((await app.update()).downloaded, ['game'])
  assert.deepEqual(reads, [next.hash('game')])
  assert.deepEqual(writes, reads)
})

test('even a one-byte change to the active signature goes through verification', async () => {
  const { app, feed } = await played({ source: ONE })
  assert.equal((await app.update()).outcome, 'current')
  const head = ONE.head.slice()
  head[head.length - 7] = head[head.length - 7] === 65 ? 66 : 65
  feed.published = { ...ONE, head }
  await assert.rejects(app.update(), /signature does not match/)
})

test('the installed update is current, even once its head has expired', async () => {
  let time = NOW
  const { app, host, feed } = await played({ source: TWO, now: () => time })
  await app.update()
  const installs = host.installs.length
  time = LATER
  const result = await app.update()
  assert.equal(result.outcome, 'current')
  assert.deepEqual([result.downloaded, result.bytes], [[], 0])
  assert.equal(feed.asked.length, 2)
  assert.equal(host.installs.length, installs)
})

test('two roles may share one file, which is fetched once', async () => {
  const shared = atlas('shared')
  const { app, feed } = await played({ source: await publish(2, { lake: shared, atlas: shared }) })
  assert.deepEqual((await app.update()).downloaded, ['lake'])
  assert.equal(feed.asked.length, 1)
})

test('a withdrawal returns to the old files under a newer sequence, with the current save', async () => {
  const { app, host, feed, disk } = await played({ source: TWO })
  await app.update()
  host.play(900)
  const pose = poseOf(host)
  feed.published = await publish(3, {}, { action: 'withdraw' })
  feed.asked.length = 0
  const result = await app.update()
  assert.equal(result.outcome, 'withdrawn')
  assert.deepEqual([result.sequence, result.highWater, result.bytes], [3, 3, 0])
  assert.deepEqual(feed.asked, [])
  assert.equal(host.running.name, 'one')
  assert.deepEqual(poseOf(host), pose)

  feed.published = TWO // a replay of the withdrawn game
  await assert.rejects(app.update(), /update 2 is older than 3/)
  assert.equal((await launch({ disk }).app.boot()).sequence, 3)
})

test('offline recovery never reopens a withdrawn game when its replacement is damaged', async () => {
  const { app, feed, host, disk } = await played({ source: TWO })
  await app.update()
  feed.published = THREE
  await app.update()
  host.play(900)
  const pose = poseOf(host)
  const old = JSON.parse(disk.doc).active
  feed.published = await publish(4, { game: game('two'), material: material(2) }, { action: 'withdraw' })
  assert.equal((await app.update()).outcome, 'withdrawn')
  const record = JSON.parse(disk.doc)
  assert.equal(record.previous, null)
  assert.equal(disk.objects.has(THREE.hash('game')), false)

  // Also exercise a record made before withdrawal started dropping the previous entry.
  record.previous = old
  disk.doc = JSON.stringify(record)
  disk.objects.set(THREE.hash('game'), THREE.objects.get(THREE.hash('game')))
  disk.objects.get(TWO.hash('game'))[9] ^= 1
  const next = launch({ disk })
  const result = await next.app.boot()
  assert.deepEqual([result.outcome, result.sequence, result.highWater], ['recovered', 1, 4])
  assert.equal(next.host.running.name, 'one')
  assert.deepEqual(poseOf(next.host), pose)
})

test('only the installed and previous games stay in the store', async () => {
  const { app, feed, disk } = await played({ source: TWO })
  await app.update()
  feed.published = THREE
  await app.update()
  const kept = new Set([...TWO.objects.keys(), ...THREE.objects.keys()])
  assert.deepEqual([...disk.objects.keys()].sort(), [...kept].sort())
})

// Refused updates

test('a refused head changes nothing but the highest sequence', async t => {
  const tampered = TWO.head.slice()
  tampered[40] = tampered[40] === 65 ? 66 : 65 // another base64url letter in the payload
  const swapped = { ...FIRST, game: lake('not a game') }
  const cases = {
    'tampered head': [{ ...TWO, head: tampered }, /signature does not match/],
    'another key': [await publish(2, {}, {}, keyPair()), /signature/],
    'another title': [await publish(2, {}, { title: 'fractara' }), /title fractara/],
    'another channel': [await publish(2, {}, { channel: 'beta' }), /channel beta/],
    'missing capability': [
      await publish(2, {}, { capabilities: ['lights', 'material', 'sprites', 'wasm'] }), /needs lights/],
    'newer shell': [await publish(2, {}, { shell: { min: 2, max: 2 } }), /needs shell 2 to 2/],
    'changed save schema': [await publish(2, {}, { save: 2 }), /save 2/],
    'expired': [await publish(2, {}, { expires: NOW }), /update 2 has expired/],
    'same sequence, other files': [await publish(1, { game: game('evil') }), /a different update 1/],
    'missing object': [{ ...TWO, objects: new Map() }, /404/, 2],
    'damaged object': [{ ...TWO, objects: new Map([[TWO.hash('game'), game('bad')]]) }, /game .*(hash|bytes)/, 2],
    'files in the wrong roles': [await publish(2, swapped), /game is not a WebAssembly/, 2],
  }
  for (const [name, [published, message, highWater = 1]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const { app, host, disk } = await played({ source: published })
      const pose = poseOf(host)
      const { active, previous } = JSON.parse(disk.doc)
      await assert.rejects(app.update(), message)
      assert.deepEqual(app.status(), { sequence: 1, highWater, revision: ONE.revision })
      assert.equal(host.installs.length, 1)
      assert.equal(host.held, false)
      assert.deepEqual(poseOf(host), pose)
      const doc = JSON.parse(disk.doc)
      assert.deepEqual([doc.active, doc.previous], [active, previous])
      assert.equal((await launch({ disk }).app.boot()).outcome, 'booted')
    })
  }
})

test('an unavailable feed leaves the game alone', async () => {
  const { app, host } = await played()
  await assert.rejects(app.update(), /feed unavailable/)
  host.play(600)
})

test('an update that expires during its download is not installed', async () => {
  let time = NOW
  const { app, host } = await played({
    source: TWO, now: () => time, transition: async name => { if (name === 'staged') time = LATER },
  })
  await assert.rejects(app.update(), /update 2 has expired/)
  assert.equal(host.installs.length, 1)
})

test('a seen update blocks older ones and resumes where its download stopped', async () => {
  const partial = { ...TWO, objects: new Map([[TWO.hash('game'), TWO.objects.get(TWO.hash('game'))]]) }
  const { app, feed, disk } = await played({ source: await publish(3, { game: game('two'), material: material(2) }) })
  feed.published = { ...feed.published, objects: partial.objects }
  await assert.rejects(app.update(), /404/)
  feed.published = TWO
  await assert.rejects(app.update(), /update 2 is older than 3/)

  const next = launch({ disk, source: await publish(3, { game: game('two'), material: material(2) }) })
  await next.app.boot()
  assert.deepEqual((await next.app.update()).downloaded, ['material'])
})

test('repeated failed downloads do not fill the store', async () => {
  const { app, feed, disk } = await played({ source: TWO })
  for (let sequence = 2; sequence < 12; sequence++) {
    const published = await publish(sequence, { game: game(`try ${sequence}`), material: material(2) })
    published.objects.delete(published.hash('material'))
    feed.published = published
    await assert.rejects(app.update(), /404/)
    assert.ok(disk.objects.size <= 4)
  }
})

test('there is no update while a press, a suspension or a command is pending', async () => {
  const words = change => state => Object.assign([...state], change)
  for (const [change, message] of [
    [{ words: words({ [HELD]: 1, [POINTER]: 7 }) }, /held press/],
    [{ words: words({ [SUSPENDED]: 1 }) }, /suspended/],
    [{ command: 1 }, /pending command/],
    [{ revision: '0'.repeat(16) }, /frame is from/],
  ]) {
    const { app, host } = await played({ source: TWO })
    const { words: edit, ...more } = change
    host.holding = edit ? { state: edit(host.state) } : more
    await assert.rejects(app.update(), message)
    assert.equal(host.held, false)
    assert.equal(host.installs.length, 1)
    host.holding = undefined
    const result = await app.update()
    assert.deepEqual([result.outcome, result.downloaded], ['updated', []])
  }
})

// Failed trials

test('an unhealthy update rolls back to the same save and is not tried again', async t => {
  const cases = {
    'does not load': { broken: true },
    'refuses the save': { refusesSave: true },
    'changes the save': { migrates: true },
    'changes the pause mode': { unpauses: true },
    'draws nothing': { draws: 0 },
    'draws too much': { draws: 1025 },
    'acts on its own': { frame: { activated: 1 } },
    'sends a command': { again: { command: 1 } },
    'moves while held': { drifts: true },
    'draws differently': { again: { hash: 1 } },
    'reports another revision': { frame: { revision: ONE.revision } },
    'returns a short state': { frame: { state: [1] } },
  }
  for (const [name, rules] of Object.entries(cases)) {
    await t.test(name, async () => {
      const device = await played({ source: await publish(2, { game: game('bad', rules) }), host: openHost({ paused: true }) })
      const { app, host, feed, disk } = device
      const pose = poseOf(host)
      const result = await app.update()
      assert.equal(result.outcome, 'rolled-back')
      assert.ok(result.reason)
      assert.deepEqual([result.sequence, result.highWater, result.revision], [1, 2, ONE.revision])
      assert.equal(result.frame.revision, ONE.revision)
      assert.deepEqual(result.downloaded, ['game'])
      assert.deepEqual(poseOf(host), pose)
      assert.equal(host.held, false)
      assert.equal(host.running.name, 'one')
      assert.equal(disk.objects.has(feed.published.hash('game')), false)

      const installs = host.installs.length
      const again = await app.update()
      assert.deepEqual([again.outcome, again.bytes], ['blocked', 0])
      assert.equal(host.installs.length, installs)

      const next = launch({ disk, source: feed.published })
      assert.equal((await next.app.boot()).outcome, 'booted')
      assert.equal((await next.app.update()).outcome, 'blocked')
      assert.equal(next.feed.asked.length, 0)
      next.feed.published = THREE
      assert.equal((await next.app.update()).outcome, 'updated')
    })
  }
})

test('if the old game cannot return either, nothing is released and the next boot recovers', async () => {
  let broken = false
  const host = openHost({ fail: op => broken && op === 'install' })
  const { app, disk } = await played({ source: TWO, host, transition: async name => { broken ||= name === 'trial' } })
  const pose = poseOf(host)
  await assert.rejects(app.update(), { message: 'could not return to game 1: host refused install', fatal: true })
  assert.equal(host.held, true)
  await assert.rejects(app.save(host.frame()), /start the game/)
  const next = launch({ disk })
  assert.equal((await next.app.boot()).outcome, 'recovered')
  assert.deepEqual(poseOf(next.host), pose)
})

test('a game that cannot be released is fatal, and the next boot has its save', async t => {
  const bad = await publish(2, { game: game('bad', { broken: true }) })
  const cases = {
    'after a confirmation': [TWO, {}, 'game 2 could not resume: host refused release', 'booted', 2],
    'after a rollback': [bad, {}, 'game 1 could not resume: host refused release', 'booted', 1],
    'after a refused hold': [
      TWO, { command: 1 }, /pending command.*\. The game could not resume: host refused release$/, 'booted', 1],
  }
  for (const [name, [source, holding, message, outcome, sequence]] of Object.entries(cases)) {
    await t.test(name, async () => {
      let stuck = false
      const { app, host, disk } = await played({ source, host: openHost({ fail: op => stuck && op === 'release' }) })
      const pose = poseOf(host)
      host.holding = holding
      stuck = true
      await assert.rejects(app.update(), { message, fatal: true })
      const next = launch({ disk })
      const result = await next.app.boot()
      assert.deepEqual([result.outcome, result.sequence], [outcome, sequence])
      assert.deepEqual(poseOf(next.host), pose)
    })
  }

  await t.test('at the first boot', async () => {
    const { app, disk } = launch({ host: openHost({ fail: op => op === 'release' }) })
    await assert.rejects(app.boot(), { message: 'game 1 could not resume: host refused release', fatal: true })
    assert.equal((await launch({ disk }).app.boot()).outcome, 'booted')
  })
})

test('a session that loses both games leaves the trial as recorded for the next boot', async () => {
  let recorded = null
  const { host, store, disk, base, feed } = launch({ source: TWO, host: openHost({ fail: op => recorded && op === 'install' }) })
  const fatal = []
  const app = session({
    store, host, key: KEY.raw, profile: PROFILE, base, source: feed, now: () => NOW, interval: 0,
    transition: async name => { if (name === 'trial') recorded = disk.doc },
    onError: error => assert.fail(error),
    onFatal: error => fatal.push(error),
  })
  await app.start()
  const update = app.update()
  app.input(host.play(500)) // its save waits for the update
  const pose = poseOf(host)
  const error = await update.catch(error => error)
  assert.match(error.message, /could not return to game 1/)
  await app.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fatal, [error])
  assert.equal(disk.doc, recorded)

  const next = launch({ disk })
  assert.equal((await next.app.boot()).outcome, 'recovered')
  assert.deepEqual(poseOf(next.host), pose)
})

// Crashes

test('a kill at any transition recovers the save and finishes or blocks the update', async t => {
  const expected = {
    fetched: ['booted', 1, 1, 'updated'],
    verified: ['booted', 1, 2, 'updated'],
    staged: ['booted', 1, 2, 'updated'],
    trial: ['recovered', 1, 2, 'blocked'],
    presented: ['recovered', 1, 2, 'blocked'],
    confirmed: ['booted', 2, 2, 'current'],
  }
  const images = {}
  const device = await played({
    source: TWO,
    transition: async (name, { sequence }) => {
      assert.equal(sequence, 2)
      images[name] = copy(device.disk)
    },
  })
  const pose = poseOf(device.host)
  await device.app.update()
  assert.deepEqual(Object.keys(images), HOOKS)
  for (const [name, [outcome, sequence, highWater, then]] of Object.entries(expected)) {
    await t.test(name, async () => {
      const { app, host, feed, disk } = launch({ disk: images[name], source: TWO })
      const result = await app.boot()
      assert.deepEqual([result.outcome, result.sequence, result.highWater], [outcome, sequence, highWater])
      if (outcome === 'recovered') assert.match(result.reason, /update 2 was interrupted/)
      assert.deepEqual(poseOf(host), pose)
      assert.equal((await app.update()).outcome, then)
      if (name === 'staged') assert.equal(feed.asked.length, 0)
      assert.deepEqual(poseOf(host), pose)
      assert.equal((await launch({ disk }).app.boot()).outcome, 'booted')
    })
  }
})

test('cleaning up an interrupted trial keeps the files selected for recovery', async () => {
  let crash
  const device = await played({
    source: TWO,
    transition: async (name, { sequence }) => {
      if (sequence === 4 && name === 'trial') crash = copy(device.disk)
    },
  })
  await device.app.update()
  device.feed.published = THREE
  await device.app.update()
  device.feed.published = await publish(4, {}, { action: 'withdraw' })
  await device.app.update()
  // Neither installed game can open. The bundled game can use the staged copy of its module.
  for (const build of [TWO, THREE]) crash.objects.delete(build.hash('game'))
  const next = launch({ disk: crash, source: await publish(5, { lake: lake('five') }) })
  assert.equal((await next.app.boot()).sequence, 1)
  assert.equal((await next.app.update()).sequence, 5)
  for (const hash of next.feed.published.objects.keys()) assert.ok(crash.objects.has(hash))
})

test('any single storage fault leaves a playable game, now and after a restart', async () => {
  const writes = await (async () => {
    const device = await played({ source: TWO })
    const before = device.store.writes
    await device.app.update()
    return [before, device.store.writes]
  })()
  let thrown = 0
  for (let at = writes[0]; at < writes[1]; at++) {
    for (const when of ['before', 'after']) {
      for (const lasting of [false, true]) {
        const label = `write ${at} ${when}${lasting ? ' and all later ones' : ''}`
        const store = openStore(undefined, (op, n) => n === at || (lasting && n > at) ? when : null)
        const { app, host, disk } = await played({ source: TWO, store })
        const pose = poseOf(host)
        const settled = await app.update().catch(error => error)
        if (settled instanceof Error) {
          thrown++
          assert.match(settled.message, /disk full/, label)
          assert.equal(settled.fatal, undefined, label)
          assert.equal(host.running.name, 'one', label)
          assert.equal(app.status().sequence, 1, label)
        } else {
          assert.equal(settled.outcome, 'updated', label)
          assert.equal(host.running.name, 'two', label)
        }
        assert.equal(host.held, false, label)
        assert.deepEqual(poseOf(host), pose, label)

        const next = launch({ disk: copy(disk), source: TWO })
        const booted = await next.app.boot()
        assert.deepEqual(poseOf(next.host), pose, label)
        assert.ok(['current', 'updated', 'blocked'].includes((await next.app.update()).outcome), label)
        assert.ok(next.app.status().highWater >= booted.sequence, label)

        // Storage trouble is not the update's fault, so this process may try again.
        if (!lasting) assert.notEqual((await app.update()).outcome, 'blocked', label)
      }
    }
  }
  assert.ok(thrown > 10)
})

test('a failed write never lowers the highest sequence again', async () => {
  let failing = false
  const store = openStore(undefined, op => failing && op === 'commit' ? 'after' : null)
  const { app, host, disk } = await played({ source: TWO, store })
  failing = true
  await assert.rejects(app.update(), /disk full/)
  failing = false
  await app.save(host.play(800))
  assert.equal(JSON.parse(disk.doc).highest.sequence, 2)
})

test('any single host fault ends with one game running or a recoverable restart', async () => {
  const clean = await played({ source: TWO })
  const before = clean.host.requests
  await clean.app.update()
  for (let at = before; at < clean.host.requests; at++) {
    const host = openHost({ fail: (op, n) => n === at })
    const { app, disk } = await played({ source: TWO, host })
    const pose = poseOf(host)
    const settled = await app.update().catch(error => error)
    assert.deepEqual(poseOf(host), pose)
    assert.equal(host.running.revision, app.status().revision, `request ${at}`)
    assert.equal(settled.fatal ?? false, host.held, `request ${at}`)
    if (!(settled instanceof Error)) assert.equal(settled.outcome, 'rolled-back')
    const next = launch({ disk })
    assert.equal((await next.app.boot()).revision, app.status().revision)
    assert.deepEqual(poseOf(next.host), pose)
  }
})

// Damage on the device

test('a damaged file falls back with the current save, then heals from the feed', async () => {
  const { app, host, disk } = await played({ source: TWO })
  await app.update()
  await app.save(host.play(900))
  const pose = poseOf(host)
  disk.objects.get(TWO.hash('game'))[9] ^= 1

  const next = launch({ disk, source: TWO })
  const result = await next.app.boot()
  assert.deepEqual([result.outcome, result.sequence, result.highWater], ['recovered', 1, 2])
  assert.match(result.reason, /game 2 did not start: game does not match its hash/)
  assert.deepEqual(poseOf(next.host), pose)
  const healed = await next.app.update()
  assert.deepEqual([healed.outcome, healed.downloaded], ['updated', ['game']])
  assert.equal((await launch({ disk }).app.boot()).outcome, 'booted')
})

test('a damaged cached file is downloaded again', async () => {
  const { app, disk } = await played({ source: TWO })
  disk.objects.set(TWO.hash('game'), game('junk'))
  assert.deepEqual((await app.update()).downloaded, ['game', 'material'])
})

test('with both installed games gone, the bundled one continues the save', async () => {
  const { app, host, feed, disk } = await played({ source: TWO })
  await app.update()
  feed.published = THREE
  await app.update()
  const pose = poseOf(host)
  disk.objects.clear()
  const next = launch({ disk })
  const result = await next.app.boot()
  assert.deepEqual([result.outcome, result.sequence, result.highWater], ['recovered', 1, 3])
  assert.deepEqual(poseOf(next.host), pose)
})

test('an older game that refuses the current save continues its own', async () => {
  const picky = await publish(1, { game: game('one') })
  const { app, host, disk } = await played({ source: TWO, base: picky })
  await app.update()
  const kept = JSON.parse(disk.doc).previous.save
  await app.save(host.play(900))
  disk.objects.delete(TWO.hash('game'))
  let installs = 0
  const next = launch({ disk, base: picky, host: openHost({ fail: op => op === 'install' && installs++ === 0 }) })
  assert.equal((await next.app.boot()).outcome, 'recovered')
  assert.deepEqual(poseOf(next.host), kept)
})

test('if no game starts, the boot fails and the record survives', async () => {
  const { app, disk } = await played({ source: TWO })
  await app.update()
  const { doc } = disk
  const next = launch({ disk, host: openHost({ fail: op => op === 'install' }) })
  await assert.rejects(next.app.boot(), /game 2 did not start.*game 1 did not start/)
  assert.equal(disk.doc, doc)
})

test('a damaged record is an error, not a fresh install', async t => {
  const { app, disk } = await played({ source: TWO })
  await app.update()
  const foreign = new TextDecoder().decode((await publish(2, {}, { channel: 'beta' })).head)
  const forged = new TextDecoder().decode((await publish(2, {}, {}, keyPair())).head)
  const cases = {
    'no highest': [doc => { delete doc.highest }, /exactly/],
    'an extra field': [doc => { doc.extra = 1 }, /exactly/],
    'another format': [doc => { doc.format = 2 }, /format/],
    'a lowered sequence': [doc => { doc.highest.sequence = 1 }, /game 2 is installed/],
    'another digest': [doc => { doc.highest.digest = '0'.repeat(64) }, /digest/],
    'an unknown status': [doc => { doc.highest.status = 'fine' }, /status/],
    'no active game': [doc => { doc.active = null }, /not an object/],
    'a forged head': [doc => { doc.active.head = forged }, /signature/],
    'a forged previous head': [doc => { doc.previous.head = forged }, /signature/],
    'a head for another channel': [doc => { doc.active.head = foreign }, /beta/],
    'no save': [doc => { doc.active.save = null }, /save is missing/],
    'an empty save': [doc => { doc.active.save.state.fill(0) }, /no schema/],
    'a held press': [doc => { doc.active.save.state[HELD] = 1 }, /held press/],
    'a short save': [doc => { doc.active.save.state.pop() }, /32 unsigned words/],
  }
  for (const [name, [damage, message]] of Object.entries(cases)) {
    await t.test(name, async () => {
      const doc = JSON.parse(disk.doc)
      damage(doc)
      const text = JSON.stringify(doc)
      const next = launch({ disk: { doc: text, objects: new Map(disk.objects) } })
      await assert.rejects(next.app.boot(), error => /cannot trust the installed game's record/.test(error.message) &&
        message.test(error.message))
      assert.equal(next.disk.doc, text)
      assert.equal(next.host.installs.length, 0)
    })
  }
})

// Saves and new shells

test('a held frame already saved by rollback needs no third commit', async () => {
  const source = await publish(2, { game: game('bad', { refusesSave: true }) })
  const { app, host, store } = await played({ source })
  const held = host.play(825)
  assert.equal((await app.update()).outcome, 'rolled-back')
  const before = store.writes
  assert.equal(await app.save(held), true)
  assert.equal(store.writes, before)
  assert.equal(await app.save({ ...held, paused: !held.paused }), true)
  assert.equal(store.writes, before + 1, 'a change in pause mode still needs a save')
})

test('an identical frame retries a failed commit even when the write may have landed', async () => {
  for (const when of ['before', 'after']) {
    let fault = null
    const store = openStore(undefined, () => fault)
    const { app, host } = await played({ store })
    const held = host.play(825)
    fault = when
    await assert.rejects(app.save(held), /disk full/)
    fault = null
    const before = store.writes
    assert.equal(await app.save(held), true)
    assert.equal(store.writes, before + 1)
    assert.equal(JSON.parse(store.disk.doc).active.save.state[SCORE], 825)
  }
})

test('a save is refused quietly while pressed or suspended, and loudly when malformed', async () => {
  const { app, host, disk } = await played()
  const { doc } = disk
  const frame = host.frame()
  const withWord = (at, value) => ({ ...frame, state: frame.state.with(at, value) })
  assert.equal(await app.save(withWord(HELD, 1)), false)
  assert.equal(await app.save(withWord(SUSPENDED, 1)), false)
  assert.equal(await app.save({ ...frame, revision: TWO.revision }), false)
  await assert.rejects(app.save({ ...frame, state: [] }), /32 unsigned words/)
  await assert.rejects(app.save(withWord(TICK, -1)), /32 unsigned words/)
  assert.equal(disk.doc, doc)
})

test('a new shell keeps a compatible game, or carries the save to its own', async () => {
  const { app, host, disk } = await played({ source: await publish(2, { game: game('two') }, { shell: { min: 1, max: 1 } }) })
  await app.update()
  const pose = poseOf(host)
  const base = await publish(4, { game: game('four'), lake: lake('four') }, { shell: { min: 1, max: 2 } })

  const same = launch({ disk: copy(disk), base, source: THREE })
  const kept = await same.app.boot()
  assert.deepEqual([kept.outcome, kept.sequence, kept.highWater], ['booted', 2, 4])
  await assert.rejects(same.app.update(), /update 3 is older than 4/)
  same.feed.published = base
  const local = await same.app.update()
  assert.deepEqual([local.outcome, local.sequence, local.bytes], ['updated', 4, 0])

  disk.doc = JSON.stringify({ ...JSON.parse(disk.doc), previous: null })
  const newer = launch({ disk, base, profile: { ...PROFILE, shell: 2 } })
  const moved = await newer.app.boot()
  assert.deepEqual([moved.outcome, moved.sequence, moved.highWater], ['recovered', 4, 4])
  assert.match(moved.reason, /needs shell 1 to 1/)
  assert.deepEqual(poseOf(newer.host), pose)
})
