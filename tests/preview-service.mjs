// Tests the preview queue, targets and live commands against in-process hosts.
// Compiling, spawning, replaying, watching and saving are replaced at import.
// Usage: node --test --test-timeout=5000 tests/preview-service.mjs (Node 22.15 or later)
// The limit matters. A queue that deadlocks would otherwise hang the run.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { basename } from 'node:path'
import { test } from 'node:test'
import { PassThrough, Writable } from 'node:stream'

const tools = new URL('../tools/preview/', import.meta.url).href
const fractara = new URL('../examples/fractara/', import.meta.url).href
const fakes = globalThis.previewFakes = {}
const fake = (...names) => 'data:text/javascript,' + encodeURIComponent(
  names.map(name => `export const ${name} = (...args) => previewFakes.${name}(...args)`).join('\n'))
const replaced = {
  './objects.mjs': 'data:text/javascript,export const createPruner = () => () => {}',
  'node:child_process': fake('spawn'),
  'node:fs': fake('watch', 'mkdirSync', 'readFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'writeFileSync'),
  'node:fs/promises': fake('access', 'mkdir', 'readFile', 'rename', 'stat', 'writeFile'),
  'node:http': fake('createServer'),
  '../../tools/export/resolver.mjs': fake('artFiles'),
  './build.mjs': fake('createBuilder', 'buildDesktop'),
  './preview.mjs': fake('preview'), // Only serve.mjs imports it by this name.
  './replay.mjs': fake('replay'),
}
registerHooks({
  resolve(specifier, context, next) {
    const ours = [tools, fractara].some(path => context.parentURL?.startsWith(path))
    if (ours && Object.hasOwn(replaced, specifier)) {
      return { url: replaced[specifier], format: 'module', shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { Target, openBrowser, openDesktop } = await import(tools + 'targets.mjs')
const { drive } = await import(tools + 'commands.mjs')
const { preview } = await import(tools + 'preview.mjs')

const ANY = 0xffffffff
const TIMEOUT = 15000
const PNG = Buffer.from('89504e470d0a1a0a00', 'hex')
const manifest = digit => ({
  revision: digit.repeat(16), game: digit.repeat(15) + '1', vert: digit.repeat(15) + '2',
  frag: digit.repeat(15) + '3', lake: digit.repeat(15) + '4', atlas: digit.repeat(15) + '5',
  material: [1, 1, 1, 0],
})
const A = manifest('a'), B = manifest('b'), C = manifest('c')

const frame = (id, revision, extra) => ({
  type: 'frame', id, revision, paused: false, hash: 7, draws: 1, activated: 0, command: 0,
  state: Array(32).fill(0), ...extra,
})
const rejected = (id, error) => ({ type: 'rejected', id, revision: '', error })
const loads = host => host.received.filter(m => m.type === 'load').map(m => m.revision)
const calls = host => host.received.filter(m => m.type === 'call')

// Everything faked settles in microtasks or stream callbacks. Timers are mocked.
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const useTimers = t => t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })

// `showing` is what the host really displays, whatever the service believes.
// A test overrides `reply`. Returning nothing leaves the request pending.
class Host {
  received = []
  showing = null
  reply = message => this.present(message)

  present(message) {
    if (message.type === 'load') this.showing = message.revision
    return frame(message.id, this.showing, { paused: message.paused === 1 })
  }

  handle(message) {
    this.received.push(message)
    if (message.type !== 'load' && message.type !== 'call') return
    queueMicrotask(() => {
      const receipt = this.reply(message)
      if (receipt) this.send(receipt)
    })
  }
}

function attach(name, revision = A.revision) {
  const host = new Host()
  host.showing = revision
  host.target = new Target(name, message => host.handle(message), () => {})
  host.send = receipt => host.target.receive(receipt)
  return host
}

function eventStream(host) {
  const response = new EventEmitter()
  return Object.assign(response, {
    writeHead() {},
    write(text) { if (text.startsWith('data: ')) host.handle(JSON.parse(text.slice(6))) },
    end() { response.emit('close') },
  })
}

// Speaks the desktop's line protocol without a process.
function desktopProcess(host) {
  const child = new EventEmitter()
  const lines = host.lines = []
  child.exitCode = null
  child.kill = () => {}
  child.stdout = new PassThrough()
  child.stdin = new Writable({
    write(chunk, _, done) {
      const line = String(chunk).trimEnd()
      lines.push(line)
      const [verb, id, ...rest] = line.split(' ')
      if (verb === 'LOAD') host.handle({ type: 'load', id: Number(id), revision: rest[0] })
      if (verb === 'CALL') host.handle({ type: 'call', id: Number(id), op: Number(rest[1]), paused: Number(rest[6]) })
      done()
    },
  })
  host.send = receipt => child.stdout.write(JSON.stringify(receipt) + '\n')
  host.exit = () => { child.exitCode = 0; child.emit('exit', 0, null) }
  return child
}

// `service.build` stands in for the sources on disk.
function service(t, { native = false, windows = false, game } = {}) {
  useTimers(t)
  const s = { build: async () => A, builds: 0, replayed: [], watchers: [], spawned: [], native: new Host(), windows: new Host() }
  s.log = t.mock.method(console, 'error', () => {})
  Object.assign(fakes, {
    createBuilder: options => { s.options = options; return () => { s.builds++; return s.build() } },
    buildDesktop: async () => 'desktop',
    replay: async file => { s.replayed.push(file) },
    watch: (path, options, changed) => {
      const watcher = Object.assign(new EventEmitter(), { path, changed, close() { this.closed = true } })
      s.watchers.push(watcher)
      return watcher
    },
    spawn: (binary, args, options) => {
      s.spawned.push({ binary, args, ...options })
      const host = binary === 'desktop' ? s.native : s.windows
      const child = desktopProcess(host)
      host.send({ type: 'ready' })
      return child
    },
  })
  s.app = preview({
    root: '/root', dir: '/run/objects', paused: false, url: 'http://x', game,
    targets: [...(native ? ['native'] : []), 'web', ...(windows ? ['windows'] : [])],
  })
  t.after(() => { s.app.close().catch(() => {}) })
  s.join = () => {
    const tab = new Host()
    tab.response = eventStream(tab)
    tab.send = receipt => s.app.receive(tab.received[0].key, receipt)
    s.app.join(tab.response)
    return tab
  }
  s.reload = next => {
    s.build = async () => { if (next instanceof Error) throw next; return next }
    return s.app.request({ op: 'reload' })
  }
  return s
}

async function running(t, options) {
  const s = service(t, options)
  await s.app.start()
  s.web = s.join()
  await settle()
  return s
}

test('only the pending request can be acknowledged', async t => {
  useTimers(t)
  const sent = []
  const target = new Target('web', message => sent.push(message), () => {})
  const settled = t.mock.fn()
  const load = target.request('load', B)
  load.then(settled)
  target.receive(frame(0, B.revision))
  target.receive(frame(2, B.revision))
  target.receive(frame(undefined, B.revision))
  target.receive(rejected(0, 'unrelated'))
  await settle()
  assert.equal(settled.mock.callCount(), 0)

  target.receive(frame(1, B.revision))
  assert.equal((await load).revision, B.revision)
  target.receive(frame(1, A.revision))
  assert.equal(target.latest.revision, B.revision, 'a duplicate changed the revision')

  const next = target.request('load', C)
  target.receive(frame(1, C.revision))
  target.receive(rejected(1, 'late'))
  target.receive(frame(2, C.revision))
  assert.equal((await next).id, 2)
  assert.deepEqual(sent.map(m => m.id), [1, 2])
})

test('out-of-order browser posts preserve both current state and the exact requested frame', async () => {
  const target = new Target('web', () => {}, () => {})
  const load = target.request('load', A)
  target.receive(frame(1, A.revision, { serial: 1 }))
  await load
  const capture = target.request('call', {})
  target.receive(frame(0, A.revision, { serial: 4, hash: 40 }))
  target.receive(frame(0, A.revision, { serial: 3, hash: 30 }))
  target.receive(frame(2, A.revision, { serial: 2, hash: 20 }))
  assert.equal((await capture).hash, 20)
  assert.equal(target.latest.hash, 40)
})

test('a load rejects other revisions, host errors and malformed receipts', async t => {
  useTimers(t)
  const host = attach('web')
  const load = reply => { host.reply = reply; return host.target.request('load', B) }
  await load(m => frame(m.id, B.revision))
  const malformed = [
    { revision: 'B'.repeat(16) }, { revision: undefined }, { paused: 1 }, { state: Array(31).fill(0) },
    { state: Array(32).fill(-1) }, { state: Array(32).fill(0.5) }, { hash: ANY + 1 }, { draws: 0 },
    { draws: 1025 }, { activated: null }, { command: '0' }, { type: 'done' },
  ]
  for (const extra of malformed) {
    await assert.rejects(load(m => frame(m.id, B.revision, extra)), /Invalid frame receipt/, JSON.stringify(extra))
    assert.equal(host.target.latest.revision, B.revision)
  }
  await assert.rejects(load(m => rejected(m.id, 'shader failed')), /shader failed/)
  await assert.rejects(load(m => frame(m.id, A.revision)), /did not match/)
})

test('a host has one request at a time, bounded by a timeout or disconnect', async t => {
  useTimers(t)
  const dispose = t.mock.fn()
  const target = new Target('web', () => {}, dispose)
  const slow = assert.rejects(target.request('call', {}), /took too long/)
  await assert.rejects(target.request('call', {}), /busy/)
  t.mock.timers.tick(TIMEOUT)
  await slow

  const next = target.request('load', B)
  target.receive(frame(1, B.revision))
  assert.equal(target.latest, null, 'a late reply was accepted')
  const closed = assert.rejects(next, /tab closed/)
  target.close('tab closed')
  target.close()
  await closed
  await assert.rejects(target.request('call', {}), /disconnected/)
  target.receive(frame(0, B.revision))
  assert.equal(target.latest, null)
  assert.equal(dispose.mock.callCount(), 1)
})

test('the desktop target speaks the line protocol and notices exit', async t => {
  useTimers(t)
  t.mock.method(console, 'error', () => {})
  const host = new Host()
  let child
  fakes.spawn = () => { child = desktopProcess(host); return child }
  const opening = openDesktop('desktop', '/run', true)
  child.stdout.write('not json\n{"type":"ready"}\n')
  const target = await opening
  await target.request('load', A)
  await target.request('call', { ticks: 2, op: 1, x: 3, y: 4, pointer: 5, expected: 6, paused: 1, capture: 0 })
  assert.deepEqual(host.lines, [
    ['LOAD 1', A.revision, A.game, A.vert, A.frag, A.lake, A.atlas, '1 1 1 0'].join(' '),
    'CALL 2 2 1 3 4 5 6 1 0',
  ])
  host.reply = () => {}
  const pending = assert.rejects(target.request('call', {}), /window closed/)
  host.exit()
  await pending
  assert.equal(target.closed, true)

  const failed = openDesktop('desktop', '/run', false)
  host.exit()
  await assert.rejects(failed, /Native window closed/)
})

test('a cold desktop launch has a separate deadline from presenting a frame', async t => {
  useTimers(t)
  const host = new Host()
  fakes.spawn = () => desktopProcess(host)
  const slow = openDesktop('desktop', '/run', true)
  t.mock.timers.tick(TIMEOUT + 1)
  host.send({ type: 'ready' })
  const target = await slow
  const first = target.request('load', A)
  t.mock.timers.tick(TIMEOUT + 1)
  await first
  host.reply = () => {}
  const late = assert.rejects(target.request('call', {}), /took too long to present/)
  t.mock.timers.tick(TIMEOUT)
  await late
  host.exit()

  const stalled = assert.rejects(openDesktop('desktop', '/run', true), /did not report ready within 60 seconds/)
  t.mock.timers.tick(60_000)
  await stalled
  host.exit()
})

test('a browser target sends artifact URLs and closes with its stream', async t => {
  useTimers(t)
  const host = new Host()
  const response = eventStream(host)
  const target = openBrowser(response)
  host.send = receipt => target.receive(receipt)
  await target.request('load', A)
  const [hello, load] = host.received
  assert.deepEqual(hello, { type: 'hello', key: target.key })
  assert.deepEqual(load, {
    type: 'load', id: 1, revision: A.revision, material: A.material, game: `/art/${A.game}.wasm`,
    vert: `/art/${A.vert}.vert`, frag: `/art/${A.frag}.frag`, lake: `/art/${A.lake}.png`, atlas: `/art/${A.atlas}.png`,
  })
  response.emit('close')
  assert.equal(target.closed, true)
})

test('commands become exact host calls', async t => {
  useTimers(t)
  const idle = { type: 'call', ticks: 0, op: 0, x: 0, y: 0, pointer: 0, expected: ANY, paused: 2, capture: 0 }
  const cases = [
    [{ op: 'inspect' }, {}],
    [{ op: 'pause' }, { paused: 1 }],
    [{ op: 'resume' }, { paused: 0 }],
    [{ op: 'step' }, { paused: 1, ticks: 1 }],
    [{ op: 'step', ticks: 8, expected: 0 }, { paused: 1, ticks: 8, expected: 0 }],
    [{ op: 'down', x: 5, y: ANY }, { op: 1, pointer: 1, x: 5, y: ANY }],
    [{ op: 'up', x: 5, y: 6, pointer: 9 }, { op: 2, pointer: 9, x: 5, y: 6 }],
    [{ op: 'cancel' }, { op: 3 }],
    [{ op: 'reset' }, { op: 4 }],
    [{ op: 'help-panel' }, { op: 5 }],
    // The stale guard covers the press. The release must always arrive.
    [{ op: 'tap', spirit: 1, expected: 7 }, { op: 1, x: 345, y: 290, pointer: 1, expected: 7 }, { op: 2, x: 345, y: 290, pointer: 1 }],
    [{ op: 'tap', spirit: 2, pointer: 3 }, { op: 1, x: 615, y: 290, pointer: 3 }, { op: 2, x: 615, y: 290, pointer: 3 }],
  ]
  for (const [request, ...expected] of cases) {
    const host = attach('web')
    const result = await drive({ target: 'all', ...request }, [host.target], '/run/objects', A)
    assert.equal(result.ok, true)
    assert.deepEqual(host.received, expected.map((call, i) => ({ ...idle, ...call, id: i + 1 })), request.op)
  }

  const host = attach('web')
  const invalid = [
    { op: 'step', ticks: 0 }, { op: 'step', ticks: 9 }, { op: 'tap' }, { op: 'tap', spirit: 3 }, { op: 'down', x: 1 },
    { op: 'down', x: 1.5, y: 1 }, { op: 'up', x: 1, y: 1, pointer: 0 }, { op: 'inspect', expected: ANY }, { op: 'eval' }, {},
  ]
  for (const request of invalid) {
    await assert.rejects(drive({ target: 'all', ...request }, [host.target], '/run/objects', A), /Invalid|Unknown/)
  }
  await assert.rejects(drive({ target: 'native', op: 'inspect' }, [host.target], '/run/objects', A), /No matching client/)
  assert.deepEqual(host.received, [])
})

test('one failing host does not hide the others', async t => {
  useTimers(t)
  const native = attach('native'), web = attach('web'), second = attach('web-2')
  const hosts = [native.target, web.target, second.target]
  web.reply = m => rejected(m.id, 'stale tick')
  second.reply = m => {
    if (m.op === 2) return second.target.close('tab closed')
    return second.present(m)
  }
  const result = await drive({ op: 'tap', spirit: 1, target: 'all' }, hosts, '/run/objects', A)
  assert.equal(result.ok, false)
  assert.equal(result.error, 'web — stale tick\nweb-2 — web-2 — tab closed')
  assert.deepEqual(result.frames.map(f => f.name), ['native'])
  assert.equal(web.received.length, 1, 'a refused press was released')

  await drive({ op: 'inspect', target: 'web' }, hosts, '/run/objects', A)
  assert.deepEqual([native, web].map(h => h.received.length), [2, 2])
})

test('capture and verify save real evidence', async t => {
  useTimers(t)
  const module = Buffer.from('the exact module')
  const saved = new Map([[`/run/objects/${A.game}.wasm`, module]]), renames = []
  const sha256 = data => createHash('sha256').update(data).digest('hex')
  const proof = { ok: true }
  Object.assign(fakes, {
    mkdir: async () => {},
    writeFile: async (file, data) => { saved.set(file, data) },
    readFile: async file => saved.get(file),
    stat: async file => ({ size: saved.get(file).length, isFile: () => true }),
    rename: async (from, to) => { renames.push([from, to]) },
    replay: t.mock.fn(async () => proof),
  })
  const web = attach('web'), native = attach('native')
  let tick = 4
  web.reply = m => {
    tick += m.ticks
    const state = Array(32).fill(0)
    state[1] = tick
    const png = m.capture ? 'data:image/png;base64,' + PNG.toString('base64') : undefined
    return frame(m.id, web.showing, { state, png, paused: true })
  }
  const verify = () => drive({ op: 'verify', target: 'web' }, [web.target], '/run/objects', A)
  const { frames: [checked] } = await verify()
  assert.match(checked.file, /^\/run\/captures\/web-a{16}-t5-[0-9a-f]{8}\.png$/)
  assert.deepEqual(saved.get(checked.file), PNG)
  assert.equal('png' in checked, false)
  assert.equal(checked.proof, proof)
  const [wasm, recorded] = fakes.replay.mock.calls[0].arguments
  assert.equal(wasm, `/run/objects/${A.game}.wasm`)
  assert.deepEqual([recorded.before.state[1], recorded.call.expected, recorded.call.ticks, recorded.after.state[1]], [4, 4, 1, 5])
  assert.deepEqual(JSON.parse(saved.get(checked.file + '.json')), JSON.parse(JSON.stringify({
    version: 1, ...recorded, manifest: A, proof, screenshot: { sha256: sha256(PNG) },
    module: { sha256: sha256(module), base64: module.toString('base64') },
  })))

  web.showing = B.revision
  assert.match((await verify()).error, /revision did not match/)
  assert.equal(fakes.replay.mock.callCount(), 1)

  const { frames: [shot] } = await drive({ op: 'capture', target: 'native' }, [native.target], '/run/objects', A)
  assert.deepEqual(renames, [['/run/objects/1.png', shot.file]])
  for (const png of [undefined, 'data:image/png;base64,AAAA']) {
    web.reply = m => frame(m.id, A.revision, { png })
    const result = await drive({ op: 'capture', target: 'web' }, [web.target], '/run/objects', A)
    assert.equal(result.ok, false)
  }
})

test('startup needs a playable first revision', async t => {
  await t.test('failed build', async t => {
    const s = service(t)
    s.build = async () => { throw new Error('syntax error') }
    await assert.rejects(s.app.start(), /syntax error/)
  })
  await t.test('failed replay check', async t => {
    const s = service(t, { native: true })
    fakes.replay = async () => { throw new Error('trap') }
    await assert.rejects(s.app.start(), /trap/)
    assert.deepEqual(loads(s.native), [])
  })
  await t.test('window closed', async t => {
    const s = service(t, { native: true })
    s.native.reply = () => { s.native.exit() }
    await assert.rejects(s.app.start(), /closed during startup/)
  })
})

test('a failed edit leaves the last valid game playable', async t => {
  const s = await running(t, { native: true })
  assert.deepEqual(s.replayed, [`/run/objects/${A.game}.wasm`])

  const broken = await s.reload(new Error('syntax error'))
  assert.equal(broken.ok, true)
  assert.equal(broken.revision, A.revision)
  assert.equal(broken.error, 'syntax error')
  assert.deepEqual(s.web.received.at(-1), { type: 'notice', error: 'syntax error' })

  fakes.replay = async () => { throw new Error('trap') }
  assert.equal((await s.reload(B)).error, 'trap')
  assert.deepEqual([loads(s.native), loads(s.web)], [[A.revision], [A.revision]], 'an unchecked game reached a host')

  const played = await s.app.request({ op: 'tap', spirit: 1, target: 'all' })
  assert.deepEqual(played.frames.map(f => [f.name, f.revision]), [['native', A.revision], ['web', A.revision]])
  const late = s.join()
  await settle()
  assert.deepEqual(loads(late), [A.revision])
  assert.deepEqual(late.received.at(-1), { type: 'notice', error: 'trap' })

  fakes.replay = async () => {}
  const fixed = await s.reload(C)
  assert.deepEqual([fixed.revision, fixed.error], [C.revision, null])
  assert.deepEqual(fixed.clients.map(c => c.revision), Array(3).fill(C.revision))
  assert.deepEqual(s.web.received.at(-1), { type: 'notice', error: null })
})

test('reopening the window presents the active game without disturbing the tab', async t => {
  const s = await running(t, { native: true })
  await s.reload(B)
  s.native.exit()
  await settle()
  assert.deepEqual(s.app.status().clients.map(c => c.name), ['web'])
  s.native = new Host()
  const reopen = () => s.app.request({ op: 'reopen', target: 'native' })
  const [first, second] = await Promise.all([reopen(), reopen()])
  assert.deepEqual(first.clients.map(c => c.name).sort(), ['native', 'web'])
  assert.deepEqual(second.clients, first.clients)
  assert.deepEqual(loads(s.native), [B.revision])
  assert.deepEqual(loads(s.web), [A.revision, B.revision])
  assert.equal(s.builds, 2)
})

function windowsEnv(t, values = {}) {
  const names = ['REND_WINDOWS_HOST', 'REND_WINDOWS_RUNNER', 'WSLENV']
  const old = names.map(name => process.env[name])
  const set = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value }
  for (const name of names) set(name, values[name])
  t.after(() => names.forEach((name, i) => set(name, old[i])))
}

test('a Windows preview plays the scalar module beside the other clients', async t => {
  windowsEnv(t)
  fakes.stat = async () => ({ isFile: () => true })
  const s = await running(t, { native: true, windows: true })
  assert.equal(s.options.interpreter, true)
  const [native, windows] = s.spawned
  assert.equal(native.env.WSLENV, undefined)
  assert.deepEqual([windows.binary, windows.args, windows.cwd], ['/root/.rend/windows/RendPreview.exe', [], '/run/objects'])
  assert.deepEqual([windows.env.REND_START_PAUSED, windows.env.WSLENV], ['0', 'REND_START_PAUSED'])
  assert.deepEqual((await s.reload(B)).clients.map(c => [c.name, c.revision]),
    ['native', 'windows', 'web'].map(name => [name, B.revision]))
  const { frames } = await s.app.request({ op: 'inspect', target: 'windows' })
  assert.deepEqual(frames.map(f => f.name), ['windows'])

  s.windows.exit()
  await settle()
  s.windows = new Host()
  const reopened = await s.app.request({ op: 'reopen', target: 'windows' })
  assert.ok(reopened.clients.some(c => c.name === 'windows'))
  assert.deepEqual(loads(s.windows), [B.revision])
})

test('a Windows runner receives only the host path', async t => {
  fakes.stat = async () => ({ isFile: () => true })
  for (const [runner, binary] of [['wine', 'wine'], ['bin/my wine', '/root/bin/my wine']]) {
    await t.test(runner, async t => {
      windowsEnv(t, { REND_WINDOWS_HOST: 'out/Preview.exe', REND_WINDOWS_RUNNER: runner, WSLENV: 'A/p' })
      const s = await running(t, { windows: true })
      assert.deepEqual(s.spawned.map(c => [c.binary, c.args]), [[binary, ['/root/out/Preview.exe']]])
      assert.equal(s.spawned[0].env.WSLENV, 'A/p:REND_START_PAUSED')
      assert.equal(s.spawned[0].shell, undefined)
    })
  }
})

test('a missing Windows app names its build command before anything opens', async t => {
  windowsEnv(t)
  fakes.stat = async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) }
  const s = service(t, { native: true, windows: true })
  await assert.rejects(s.app.start(), /RendPreview\.exe.*\.\/tools\/build-windows/)
  assert.deepEqual([s.spawned.length, s.builds], [0, 0])
})

test('without a Windows target the build and native launch are unchanged', async t => {
  const s = await running(t, { native: true })
  assert.equal(s.options.interpreter, false)
  assert.deepEqual(s.spawned.map(c => [c.binary, c.args]), [['desktop', []]])
})

test('a web-only preview can pause before the first tab connects', async t => {
  const s = service(t)
  await s.app.start()
  await assert.rejects(s.app.request({ op: 'reopen', target: 'native' }), /without a native window/)
  await s.app.request({ op: 'pause', target: 'all' })
  const tab = s.join()
  await settle()
  assert.equal(tab.received.find(m => m.type === 'load').paused, true)
})

test('a revision refused by one host is rolled back on the others', async t => {
  const s = await running(t, { native: true })
  s.native.reply = m => m.revision === B.revision ? rejected(m.id, 'shader failed') : s.native.present(m)
  const result = await s.reload(B)
  assert.equal(result.revision, A.revision)
  assert.equal(result.error, 'native — shader failed')
  assert.deepEqual(loads(s.web), [A.revision, B.revision, A.revision])
  assert.deepEqual([s.native.showing, s.web.showing], [A.revision, A.revision])
  assert.deepEqual(result.clients.map(c => c.revision), [A.revision, A.revision])

  s.web.reply = m => m.revision === A.revision ? rejected(m.id, 'context lost') : s.web.present(m)
  assert.match((await s.reload(B)).error, /native — shader failed\nweb could not restore the previous version — context lost/)
})

test('a host leaving mid-reload does not block the edit', async t => {
  const s = await running(t, { native: true })
  s.native.reply = () => { s.native.exit() }
  const result = await s.reload(B)
  assert.deepEqual([result.revision, result.error], [B.revision, null])
  assert.deepEqual(result.clients.map(c => c.name), ['web'])

  const key = s.web.received[0].key
  s.web.response.emit('close')
  assert.equal(s.app.receive(key, frame(0, B.revision)), false)
  assert.deepEqual(s.app.status().clients, [])
  await assert.rejects(s.app.request({ op: 'inspect', target: 'all' }), /No matching client/)
  s.join()
  await settle()
  assert.deepEqual(s.app.status().clients.map(c => [c.name, c.revision]), [['web', B.revision]])
})

test('reloads, joins and actions run in order while status stays live', async t => {
  const s = await running(t)
  const gate = deferred()
  s.build = () => gate.promise
  const reload = s.app.request({ op: 'reload' })
  const tap = s.app.request({ op: 'tap', spirit: 1, target: 'all' })
  const pause = s.app.request({ op: 'pause', target: 'all' })
  const bad = assert.rejects(s.app.request({ op: 'eval', target: 'all' }), /Unknown live command/)
  const late = s.join()
  await settle()
  assert.equal(s.app.status().revision, A.revision)
  assert.deepEqual(calls(s.web), [])
  assert.deepEqual(loads(late), [])

  gate.resolve(B)
  assert.equal((await reload).revision, B.revision)
  assert.equal((await tap).frames[0].revision, B.revision)
  assert.equal((await pause).ok, true)
  await bad
  await settle()
  assert.deepEqual(calls(s.web).map(m => [m.op, m.paused]), [[1, 2], [2, 2], [0, 1]])
  assert.deepEqual(loads(late), [B.revision])
  assert.equal(s.app.status().paused, true)
  assert.throws(() => s.app.request({ op: 'inspect', target: 'phone' }), /Unknown target/)
})

test('edits are debounced and an edit during a build is not lost', async t => {
  const s = await running(t)
  const edit = (tree, name) => s.watchers.find(w => w.path === tree).changed('change', name)
  const source = '/root/examples/wispwake/src'
  edit(source, 'rules_tests.blood')
  edit(source, 'notes.txt')
  t.mock.timers.tick(1000)
  await settle()
  assert.equal(s.builds, 1)

  const gate = deferred()
  s.build = () => gate.promise
  edit(source, 'frame.blood')
  t.mock.timers.tick(8)
  edit('/root/engine/shaders', 'stage.frag')
  t.mock.timers.tick(15)
  await settle()
  assert.equal(s.builds, 1)
  t.mock.timers.tick(1)
  await settle()
  assert.equal(s.builds, 2)

  edit(source, 'frame.blood')
  t.mock.timers.tick(16)
  s.build = async () => C
  gate.reject(Object.assign(new Error('changed'), { code: 'STALE_BUILD' }))
  await settle()
  const status = s.app.status()
  assert.deepEqual([s.builds, status.revision, status.error], [4, C.revision, null])
  assert.deepEqual(loads(s.web), [A.revision, C.revision])
})

test('receipts need a live browser key', async t => {
  const s = await running(t, { native: true })
  const key = s.web.received[0].key
  assert.equal(s.app.receive('0'.repeat(32), frame(0, A.revision)), false)
  assert.equal(s.app.receive(key, null), false)
  assert.equal(s.app.receive(key, frame(0, A.revision, { hash: 99 })), true)
  assert.deepEqual(s.app.status().clients.map(c => [c.name, c.hash]), [['native', 7], ['web', 99]])
})

test('closing stops hosts, watchers and queued work', async t => {
  const s = await running(t)
  s.web.reply = () => {}
  const pending = s.app.request({ op: 'inspect', target: 'all' })
  const queued = assert.rejects(s.app.request({ op: 'reload' }), /Preview stopped/)
  await settle()
  s.app.close()
  assert.match((await pending).error, /Preview closed/)
  await queued
  assert.equal(s.web.received.at(-1).type, 'stop')
  assert.ok(s.watchers.length && s.watchers.every(w => w.closed))
  assert.equal(s.builds, 1)
})

// Stands in for the fixture's process. It ends only when a test says so.
function fixtureProcess() {
  const child = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough() })
  child.stdin = new Writable({ write(chunk, _, done) { done() } })
  child.finish = (code, signal = null) => {
    child.emit('exit', code, signal)
    child.emit('close', code, signal)
  }
  return child
}

function fractaraService(t) {
  const s = service(t, { game: 'fractara' })
  s.fixture = fixtureProcess()
  Object.assign(fakes, { access: async () => {}, artFiles: async () => {}, spawn: () => s.fixture })
  return s
}

test('closing waits for a slow fixture but releases clients at once', async t => {
  const s = fractaraService(t)
  await s.app.start()
  const web = s.join()
  await settle()
  const done = t.mock.fn()
  const closing = s.app.close()
  closing.then(done)
  assert.equal(s.app.close(), closing, 'a second stop started another cleanup')
  assert.equal(web.received.at(-1).type, 'stop')
  assert.ok(s.watchers.length && s.watchers.every(w => w.closed))
  await settle()
  assert.equal(s.fixture.stdin.writableEnded, true)
  assert.equal(done.mock.callCount(), 0)
  s.fixture.finish(0)
  await closing
})

test('closing reports a fixture that failed during or before cleanup', async t => {
  await t.test('during', async t => {
    const s = fractaraService(t)
    await s.app.start()
    const closed = assert.rejects(s.app.close(), /stopped with status 1/)
    s.fixture.finish(1)
    await closed
  })
  await t.test('before', async t => {
    const s = fractaraService(t)
    await s.app.start()
    s.fixture.finish(null, 'SIGKILL')
    await settle()
    await assert.rejects(s.app.close(), /stopped with SIGKILL/)
  })
})

test('a fixture that could not be spawned has nothing to clean up', async t => {
  const s = fractaraService(t)
  s.fixture.pid = undefined
  await s.app.start()
  s.fixture.emit('error', new Error('spawn bun ENOENT'))
  await s.app.close()
})

test('closing during preparation stops the fixture that follows', async t => {
  const s = fractaraService(t)
  const art = deferred(), done = t.mock.fn()
  fakes.artFiles = () => art.promise
  const starting = s.app.start()
  await settle()
  const closing = s.app.close()
  closing.then(done)
  art.resolve()
  await starting
  await settle()
  assert.equal(s.fixture.stdin.writableEnded, true)
  assert.deepEqual([done.mock.callCount(), s.builds], [0, 0])
  s.fixture.finish(0)
  await closing
})

// Runs serve.mjs against an in-memory disk, HTTP server and preview.
let served = 0
function serve(t, app) {
  const files = new Map(), signals = {}, sent = [], server = new EventEmitter()
  Object.assign(server, {
    listen() { process.nextTick(() => server.emit('listening')) },
    address: () => ({ port: 1 }),
    close() { server.closed = true },
    closeAllConnections() {},
  })
  const remove = path => { files.delete(basename(path)) }
  Object.assign(fakes, {
    mkdirSync() {},
    readFileSync(path) {
      if (!files.has(basename(path))) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return files.get(basename(path))
    },
    writeFileSync: (path, data) => { files.set(basename(path), data) },
    renameSync: (from, to) => { files.set(basename(to), files.get(basename(from))); remove(from) },
    rmSync: remove,
    unlinkSync: remove,
    createServer: handler => { server.handler = handler; return server },
    preview: () => app,
  })
  useTimers(t)
  t.mock.method(console, 'error', () => {})
  t.mock.method(process, 'on', (signal, handler) => { signals[signal] = handler })
  const { argv, exitCode, send, connected } = process
  t.after(() => Object.assign(process, { argv, exitCode, send, connected }))
  Object.assign(process, {
    argv: [...argv.slice(0, 2), JSON.stringify({ targets: ['web'], port: 0 })],
    connected: true, send: message => { sent.push(message) },
  })
  const loaded = import(tools + 'serve.mjs?' + ++served)
  const post = op => {
    const reply = {}
    const request = Object.assign(new PassThrough(), {
      method: 'POST', url: '/api',
      headers: {
        host: '127.0.0.1:1', 'content-type': 'application/json',
        authorization: 'Bearer ' + JSON.parse(files.get('session.json')).token,
      },
    })
    request.end(JSON.stringify({ op }))
    server.handler(request, {
      setHeader() {}, writeHead(code) { reply.code = code }, end(text) { reply.body = JSON.parse(text) },
    })
    return reply
  }
  return { files, signals, sent, server, loaded, post }
}

test('a stop is acknowledged only after cleanup', async t => {
  const outcomes = {
    clean: [gate => gate.resolve(), { ok: true }, undefined],
    failed: [gate => gate.reject(new Error('cleanup failed')), { ok: false, error: 'cleanup failed' }, 1],
  }
  for (const [name, [finish, expected, exitCode]] of Object.entries(outcomes)) {
    await t.test(name, async t => {
      const gate = deferred()
      const close = t.mock.fn(() => gate.promise)
      const s = serve(t, { start: async () => ({ ok: true }), close })
      await s.loaded
      const first = s.post('stop'), second = s.post('stop')
      await settle()
      s.signals.SIGTERM()
      const status = s.post('status')
      await settle()
      assert.deepEqual([first, second], [{}, {}])
      assert.deepEqual(status, { code: 503, body: { ok: false, error: 'Preview is stopping.' } })
      assert.deepEqual([...s.files.keys()].sort(), ['owner', 'session.json'])
      assert.equal(s.server.closed, undefined, 'a later stop could not connect')

      finish(gate)
      await settle()
      assert.deepEqual([first.body, second.body], [expected, expected])
      assert.deepEqual([...s.files.keys()], [])
      assert.equal(s.server.closed, true)
      assert.equal(close.mock.callCount(), 1)
      assert.equal(process.exitCode, exitCode)
    })
  }
})

test('a failed start is reported only after cleanup', async t => {
  const gate = deferred(), cleaning = deferred()
  const s = serve(t, {
    start: async () => { throw new Error('build failed') },
    close: () => { cleaning.resolve(); return gate.promise },
  })
  await cleaning.promise
  await settle()
  assert.deepEqual([[...s.files.keys()], s.sent], [['owner'], []])
  gate.resolve()
  await s.loaded
  assert.deepEqual([[...s.files.keys()], s.sent], [[], [{ ok: false, error: 'build failed' }]])
})

test('a host whose acknowledgement was lost is rolled back', async t => {
  const lost = { missing: () => {}, malformed: m => frame(m.id, B.revision, { draws: 0 }) }
  for (const [name, reply] of Object.entries(lost)) {
    await t.test(name, async t => {
      const s = await running(t)
      s.web.reply = m => {
        const receipt = s.web.present(m)
        return m.revision === B.revision ? reply(m) : receipt
      }
      const reload = s.reload(B)
      await settle()
      t.mock.timers.tick(TIMEOUT)
      assert.equal((await reload).revision, A.revision)
      assert.equal(s.web.showing, A.revision, 'the host still shows the failed revision')
    })
  }
})

test('a host that could not be restored is loaded again', async t => {
  const s = await running(t)
  s.web.reply = () => { s.web.showing = B.revision }
  const reload = s.reload(B)
  for (let i = 0; i < 2; i++) {
    await settle()
    t.mock.timers.tick(TIMEOUT)
  }
  assert.match((await reload).error, /took too long/)
  s.web.reply = m => s.web.present(m)
  assert.equal((await s.reload(A)).error, null)
  assert.equal(s.web.showing, A.revision, 'the error cleared while the host shows the failed revision')
})

test('a late unsolicited frame cannot hide a rollback', async t => {
  const s = await running(t, { native: true })
  s.native.reply = m => m.revision === B.revision ? undefined : s.native.present(m)
  const reload = s.reload(B)
  await settle()
  assert.equal(s.web.showing, B.revision)
  s.web.send(frame(0, A.revision))
  s.native.send(rejected(2, 'shader failed'))
  assert.equal((await reload).revision, A.revision)
  assert.equal(s.web.showing, A.revision, 'the host still shows the failed revision')
})

test('a late unsolicited frame cannot make a reload skip a host', async t => {
  const s = await running(t)
  await s.reload(B)
  s.web.send(frame(0, A.revision))
  assert.equal((await s.reload(A)).revision, A.revision)
  assert.equal(s.web.showing, A.revision, 'the host was never asked to load the active revision')
})

test('a duplicate in the same read cannot replace the acknowledged frame', async t => {
  useTimers(t)
  const target = new Target('native', () => {}, () => {})
  const load = target.request('load', B)
  target.receive(frame(1, B.revision))
  target.receive(frame(1, A.revision))
  assert.equal((await load).revision, B.revision)
  assert.equal(target.latest.revision, B.revision)
})

test('tabs that join before the queue drains get distinct names', async t => {
  const s = service(t)
  await s.app.start()
  s.join()
  s.join()
  await settle()
  assert.deepEqual(s.app.status().clients.map(c => c.name), ['web', 'web-2'])
})

test('a tab that joins before the first revision waits for it', async t => {
  const s = service(t, { native: true })
  const gate = deferred()
  fakes.buildDesktop = () => gate.promise
  const starting = s.app.start()
  const tab = s.join()
  await settle()
  gate.resolve('desktop')
  await starting
  await settle()
  assert.deepEqual(loads(tab), [A.revision])
  assert.deepEqual(s.log.mock.calls.map(c => c.arguments[0]), [])
})
