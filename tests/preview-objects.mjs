// Checks which preview build artifacts are evicted, and when the service does it.
// Usage: node --test --test-timeout=20000 tests/preview-objects.mjs (Node 22.15 or later)
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const tools = new URL('../tools/preview/', import.meta.url).href
const fakes = globalThis.objectFakes = {}
const fake = (...names) => 'data:text/javascript,' + encodeURIComponent(
  names.map(name => `export const ${name} = (...args) => objectFakes.${name}(...args)`).join('\n'))
const replaced = {
  'node:fs': fake('watch'),
  './build.mjs': fake('createBuilder', 'buildDesktop'),
  './replay.mjs': fake('replay'),
}
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === tools + 'preview.mjs' && Object.hasOwn(replaced, specifier)) {
      return { url: replaced[specifier], format: 'module', shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const { LIMITS, RELOADS_PER_SCAN, createPruner, prune } = await import(tools + 'objects.mjs')
const { preview } = await import(tools + 'preview.mjs')

const hash = n => n.toString(16).padStart(16, '0')
const ATLAS = 0x1000
const manifest = n => ({
  revision: hash(n), game: hash(n), vert: hash(n), frag: hash(n), lake: hash(n), atlas: hash(n + ATLAS),
  material: [1, 1, 1, 0],
})
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i)

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rend-objects-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // A larger `n` is a newer file.
  const put = (name, n) => {
    writeFileSync(join(dir, name), name)
    utimesSync(join(dir, name), 1e9 + n, 1e9 + n)
  }
  const kept = kind => readdirSync(dir).filter(f => f.endsWith('.' + kind)).sort()
  return { dir, put, kept }
}

test('each kind keeps its newest files and every file in use', t => {
  const { dir, put, kept } = folder(t)
  for (const kind of Object.keys(LIMITS)) for (const n of range(0, 50)) put(`${hash(n)}.${kind}`, n)
  put(hash(3 + ATLAS) + '.png', 0)
  prune(dir, [manifest(3), manifest(49)])
  for (const [kind, limit] of Object.entries(LIMITS)) {
    const expected = [3, ...range(50 - limit, 50), ...(kind === 'png' ? [3 + ATLAS] : [])]
    assert.deepEqual(kept(kind), expected.map(n => `${hash(n)}.${kind}`), kind)
  }
})

test('nothing else in the folder is touched', t => {
  const { dir, put } = folder(t)
  const others = [
    '1.png', '123.png', `desktop-${hash(1)}`, hash(1), `${hash(1)}.png.json`, `${hash(1)}.jpg`, 'ABCDEF0123456789.png',
    `x${hash(1)}.png`, `${hash(1)}0.png`, `${hash(1)}.png\n`, `native-${hash(1)}-t1-00000000.png`, 'notes.txt',
  ]
  for (const name of others) put(name, 0)
  mkdirSync(join(dir, '.wasm'))
  put(`.wasm/${hash(1)}.wasm`, 0)
  mkdirSync(join(dir, hash(0xaaaa) + '.png'))
  const link = join(dir, hash(0xbbbb) + '.png')
  symlinkSync('notes.txt', link)
  const list = () => readdirSync(dir, { recursive: true }).sort()
  const before = list()
  for (const n of range(0, 40)) put(hash(n) + '.png', n + 1)
  prune(dir, [])
  const newest = range(40 - LIMITS.png, 40).map(n => hash(n) + '.png')
  assert.deepEqual(list(), [...before, ...newest].sort())
  assert.ok(lstatSync(link).isSymbolicLink())
})

test('a failed cleanup is logged and tried again later', { skip: process.getuid?.() === 0 }, t => {
  const { dir, put, kept } = folder(t)
  const log = t.mock.method(console, 'error', () => {})
  for (const n of range(0, 40)) put(hash(n) + '.wasm', n)
  const run = createPruner(dir)
  chmodSync(dir, 0o500)
  try { run([]) } finally { chmodSync(dir, 0o700) }
  assert.equal(log.mock.callCount(), 1)
  assert.match(log.mock.calls[0].arguments[0], /Could not remove old preview files/)
  for (let i = 1; i < RELOADS_PER_SCAN; i++) run([])
  assert.equal(kept('wasm').length, 40, 'an ordinary reload scanned the folder')
  run([])
  assert.equal(kept('wasm').length, LIMITS.wasm)
  createPruner(join(dir, 'missing'))([])
  assert.equal(log.mock.callCount(), 1)
})

// Publishes real files the way the builder does, with a browser on the other end.
async function running(t, first = 1, leftovers = []) {
  const { dir, put, kept } = folder(t)
  for (const n of leftovers) put(hash(n) + '.wasm', n)
  const s = { kept, next: first, accept: () => true }
  t.mock.method(console, 'error', () => {})
  Object.assign(fakes, {
    createBuilder: () => async () => {
      const n = s.next
      const names = [`${hash(n)}.wasm`, `${hash(n)}.vert`, `${hash(n)}.frag`, `${hash(n)}.png`, `${hash(n + ATLAS)}.png`]
      for (const name of names) if (!existsSync(join(dir, name))) put(name, n)
      return manifest(n)
    },
    replay: async () => {},
    watch: () => Object.assign(new EventEmitter(), { close() {} }),
  })
  const app = preview({ root: '/root', dir, targets: ['web'], paused: false, url: 'http://x' })
  t.after(() => app.close())
  s.reload = n => { s.next = n; return app.request({ op: 'reload' }) }
  s.has = n => [`${hash(n)}.wasm`, `${hash(n)}.vert`, `${hash(n)}.frag`, `${hash(n)}.png`, `${hash(n + ATLAS)}.png`]
    .every(name => existsSync(join(dir, name)))
  await app.start()

  let key
  s.tab = Object.assign(new EventEmitter(), {
    writeHead() {},
    end() { s.tab.emit('close') },
    write(text) {
      if (!text.startsWith('data: ')) return
      const message = JSON.parse(text.slice(6))
      if (message.type === 'hello') key = message.key
      if (message.type !== 'load') return
      const { id, revision } = message
      queueMicrotask(() => app.receive(key, s.accept(revision)
        ? { type: 'frame', id, revision, paused: false, state: Array(32).fill(0), hash: 1, draws: 1, activated: 0, command: 0 }
        : { type: 'rejected', id, error: 'refused' }))
    },
  })
  app.join(s.tab)
  return s
}

test('startup clears earlier sessions but keeps an old revision it reuses', async t => {
  const s = await running(t, 1, range(1, 100))
  assert.ok(s.has(1))
  assert.equal(s.kept('wasm').length, LIMITS.wasm + 1)
})

test('a long session stays bounded', async t => {
  const s = await running(t)
  for (const n of range(2, 200)) {
    assert.equal((await s.reload(n)).error, null)
    assert.ok(s.has(n))
    assert.ok(s.kept('wasm').length <= LIMITS.wasm + RELOADS_PER_SCAN)
    assert.ok(s.kept('png').length <= LIMITS.png + 2 * RELOADS_PER_SCAN)
  }
})

test('refused edits keep the playable revision and the latest attempt', async t => {
  const s = await running(t)
  // Every edit after the first is refused, so the active files become the oldest.
  await s.reload(1)
  s.accept = revision => revision === hash(1)
  for (const n of range(2, 100)) {
    const result = await s.reload(n)
    assert.deepEqual([result.revision, result.error], [hash(1), 'web — refused'])
    assert.ok(s.has(1) && s.has(n))
  }
  assert.ok(s.kept('wasm').length <= LIMITS.wasm + RELOADS_PER_SCAN + 1)
  // Going back to an old source builds a manifest from the oldest files.
  for (let i = 0; i < RELOADS_PER_SCAN; i++) {
    await s.reload(60)
    assert.ok(s.has(1) && s.has(60))
  }
})

test('nothing is evicted while a host could be on an unknown revision', async t => {
  const s = await running(t)
  await s.reload(1)
  s.accept = () => false
  for (const n of range(2, 80)) await s.reload(n)
  assert.equal(s.kept('wasm').length, 79)
  s.tab.emit('close')
  for (const n of range(80, 80 + RELOADS_PER_SCAN)) await s.reload(n)
  assert.ok(s.kept('wasm').length <= LIMITS.wasm + RELOADS_PER_SCAN)
})
