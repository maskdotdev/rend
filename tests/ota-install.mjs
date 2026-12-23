// Checks what goes into the installed shells, and runs the generated service worker against fake caches.
// Usage: node --test tests/ota-install.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { assemble } from '../tools/ota/install.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const FEED = 'http://127.0.0.1:61923'
const ORIGIN = 'http://127.0.0.1:4173'

// Written out again here, so that a change to the shipped files has to be made twice.
const RUNTIME = [
  'session', 'updater', 'store', 'manifest', 'fetch', 'bundles', 'checkpoint', 'record', 'settings',
].map(name => `platform/updates/${name}.mjs`)
const NATIVE = [
  ...RUNTIME, 'platform/updates/native.mjs', 'platform/updates/files.mjs', 'tools/preview/targets.mjs',
  'tools/preview/actions.mjs',
]
const WEB = [
  ...RUNTIME, 'platform/updates/browser.mjs', 'platform/updates/indexed.mjs',
  ...['game', 'renderer', 'host', 'input'].map(name => `platform/web/${name}.mjs`),
]
const MOVED = {
  native: { 'native.mjs': 'platform/shell/native.mjs' },
  web: {
    'web.mjs': 'platform/shell/web.mjs', 'shell.css': 'platform/shell/shell.css',
    'index.html': 'platform/shell/index.html', 'wisp.svg': 'platform/web/wisp.svg',
  },
}
const WORKER = 'platform/shell/sw.js'
const ALL_SOURCES = [...new Set([...NATIVE, ...WEB, ...Object.values(MOVED).flatMap(moved => Object.values(moved))])]

const text = value => new TextEncoder().encode(value)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const base64url = bytes => Buffer.from(bytes).toString('base64url')

function png(width, height) {
  const bytes = new Uint8Array(45)
  bytes.set(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  bytes.set(Buffer.from('0000000049454e44ae426082', 'hex'), 33)
  return bytes
}

const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
const key = new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))

async function signedBase(changes = {}) {
  const files = {
    game: Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0), lake: png(8, 8), atlas: png(1024, 512),
    material: text('{"water":1,"glow":1,"exposure":1,"hue":0}'),
  }
  const manifest = {
    format: 1, title: 'wispwake', channel: 'internal', sequence: 1, expires: 1, action: 'update',
    shell: { min: 1, max: 2 }, abi: 2, protocol: 1, save: 1, capabilities: ['material', 'sprites', 'wasm'],
    files: Object.fromEntries(Object.entries(files).map(([role, bytes]) =>
      [role, { sha256: hash(bytes), size: bytes.length }])),
    ...changes,
  }
  const payload = text(JSON.stringify(manifest))
  const signature = await crypto.subtle.sign('Ed25519', privateKey, payload)
  const head = text(JSON.stringify({ payload: base64url(payload), signature: base64url(signature) }))
  return { manifest, head, files }
}

function put(root, name, content) {
  mkdirSync(dirname(join(root, name)), { recursive: true })
  writeFileSync(join(root, name), content)
}

/// A repository of stand-ins with the real worker template, and files that must never ship.
async function setup(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rend-install-')))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'repo')
  for (const name of ALL_SOURCES) put(root, name, `/* ${name} */\n`)
  put(root, WORKER, readFileSync(join(REPO, WORKER)))
  for (const name of [
    '.rend/session.json', 'platform/updates/notes.mjs', 'platform/shell/private.pem', 'platform/web/app.mjs',
    'tools/ota/publisher.mjs', 'tools/preview/serve.mjs',
  ]) put(root, name, 'PRIVATE')
  const host = join(parent, 'built-host')
  writeFileSync(host, Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe, 0, 255), { mode: 0o755 })
  const out = join(parent, 'out')
  const options = {
    root, dir: join(out, 'one'), base: await signedBase(), key, feed: FEED, host,
    shaders: { vert: text('vertex'), frag: text('fragment') },
  }
  return { parent, root, out, options }
}

const listFiles = dir => readdirSync(dir, { recursive: true }).filter(name => statSync(join(dir, name)).isFile()).sort()

test('each shell holds exactly its own files, copied byte for byte', async t => {
  const { root, out, options } = await setup(t)
  const { base, shaders } = options
  const shells = await assemble(options)
  assert.deepEqual(shells, { native: join(options.dir, 'native'), web: join(options.dir, 'web') })
  assert.deepEqual(readdirSync(out), ['one'])
  assert.deepEqual(readdirSync(options.dir).sort(), ['native', 'web'])

  const content = {
    'shaders/stage.vert': shaders.vert, 'shaders/stage.frag': shaders.frag, 'base/head.json': base.head,
    ...Object.fromEntries(Object.values(base.files).map(bytes => [`base/objects/${hash(bytes)}`, bytes])),
  }
  for (const [platform, inPlace, generated] of [['native', NATIVE, ['host']], ['web', WEB, ['sw.js']]]) {
    const dir = shells[platform]
    const sources = { ...Object.fromEntries(inPlace.map(name => [name, name])), ...MOVED[platform] }
    const expected = [...Object.keys(sources), ...Object.keys(content), 'config.json', ...generated]
    assert.deepEqual(listFiles(dir), expected.sort())
    for (const [name, source] of Object.entries(sources)) {
      assert.deepEqual(readFileSync(join(dir, name)), readFileSync(join(root, source)), name)
    }
    for (const [name, bytes] of Object.entries(content)) {
      assert.deepEqual(new Uint8Array(readFileSync(join(dir, name))), bytes, name)
    }
    for (const name of listFiles(dir)) assert.equal(statSync(join(dir, name)).mode & 0o222, 0, `${name} is writable`)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'))), {
      key: Buffer.from(key).toString('hex'), feed: FEED, interval: 2000, baseHash: hash(base.head),
      profile: {
        title: 'wispwake', channel: 'internal', shell: platform === 'native' ? 1 : 2, abi: 2, protocol: 1, save: 1,
        capabilities: ['material', 'sprites', 'wasm'],
      },
    })
  }
  const host = join(shells.native, 'host')
  assert.deepEqual(readFileSync(host), readFileSync(options.host))
  assert.equal(statSync(host).mode & 0o100, 0o100)
})

test('the real modules import nothing that their shell lacks', async t => {
  const { root, options } = await setup(t)
  const pending = []
  for (const name of ALL_SOURCES) {
    if (existsSync(join(REPO, name))) put(root, name, readFileSync(join(REPO, name)))
    else pending.push(name)
  }
  if (pending.length) t.diagnostic(`stand-ins for ${pending.join(', ')}`)
  await assemble(options)
})

test('an existing directory is never replaced', async t => {
  const { out, options } = await setup(t)
  const { web } = await assemble(options)
  const before = readFileSync(join(web, 'sw.js'))
  await assert.rejects(assemble({ ...options, interval: 5 }), /one already exists.*choose a new directory/)
  assert.deepEqual(readFileSync(join(web, 'sw.js')), before)
  mkdirSync(join(out, 'empty'))
  symlinkSync(join(out, 'nowhere'), join(out, 'link'))
  writeFileSync(join(out, 'file'), '')
  for (const name of ['empty', 'link', 'file']) {
    await assert.rejects(assemble({ ...options, dir: join(out, name) }), /already exists/, name)
  }

  const race = await Promise.allSettled([1, 2, 3].map(() => assemble({ ...options, dir: join(out, 'race') })))
  const refused = race.filter(result => result.status === 'rejected')
  assert.equal(refused.length, 2)
  for (const { reason } of refused) assert.match(reason.message, /already exists/)
  assert.deepEqual(readdirSync(out).sort(), ['empty', 'file', 'link', 'one', 'race'])
})

test('invalid options leave nothing behind', async t => {
  const { parent, out, options } = await setup(t)
  const { base, shaders } = options
  const plain = join(parent, 'plain')
  writeFileSync(plain, '', { mode: 0o644 })
  const otherKey = key.map(byte => byte ^ 1)
  const file = (role, bytes) => ({ base: { ...base, files: { ...base.files, [role]: bytes } } })
  const cases = [
    [{ root: 'repo' }, /^root must be an absolute path/],
    [{ dir: 'out' }, /^dir must be an absolute path/],
    [{ host: undefined }, /^host must be an absolute path/],
    [{ host: join(parent, 'none') }, /no native host at .*build-ota-host/],
    [{ host: plain }, /not an executable file/],
    [{ host: parent }, /not an executable file/],
    ...['http://example.com', 'https://127.0.0.1:1', `${FEED}/`, `${FEED}/feed`, 'http://a@127.0.0.1:1', '', undefined]
      .map(feed => [{ feed }, /^feed must be a loopback HTTP origin/]),
    ...[0, -1, 1.5, 2 ** 31, '2000', null].map(interval => [{ interval }, /^interval must be from 1/]),
    [{ shaders: { vert: shaders.vert } }, /^frag shader must be/],
    [{ shaders: { ...shaders, vert: new Uint8Array() } }, /^vert shader must be/],
    [{ key: key.subarray(1) }, /public key must be 32 raw bytes/],
    [{ key: otherKey }, /public key/],
    [{ base: { ...base, manifest: { ...base.manifest, sequence: 2 } } }, /not the one its head signs/],
    [file('lake', png(9, 9)), /lake does not match its hash/],
    [file('game', undefined), /base game must be a Uint8Array/],
    [file('frag', shaders.frag), /unknown file "frag"/],
    [{ base: await signedBase({ shell: { min: 1, max: 1 } }) }, /needs shell 1 to 1, this is shell 2/],
    [{ base: await signedBase({ shell: { min: 2, max: 2 } }) }, /needs shell 2 to 2, this is shell 1/],
    [{ base: await signedBase({ capabilities: ['lights', 'material', 'sprites', 'wasm'] }) }, /needs lights/],
  ]
  for (const [change, message] of cases) await assert.rejects(assemble({ ...options, ...change }), { message })
  assert.ok(!existsSync(out))
})

test('missing, linked and incomplete sources are named', async t => {
  const { parent, root, out, options } = await setup(t)
  const updater = join(root, 'platform/updates/updater.mjs')
  const css = join(root, 'platform/shell/shell.css')
  const web = join(root, 'platform/web')

  unlinkSync(updater)
  unlinkSync(css)
  await assert.rejects(assemble(options), /is missing platform\/updates\/updater\.mjs, platform\/shell\/shell\.css$/)
  writeFileSync(join(parent, 'outside'), '')
  symlinkSync(join(parent, 'outside'), updater)
  writeFileSync(css, '')
  await assert.rejects(assemble(options), /updater\.mjs must not be a link/)
  unlinkSync(updater)

  for (const [source, message] of [
    ["import { a } from './helper.mjs'", /updater\.mjs imports \.\/helper\.mjs, which is not in the native shell/],
    ["export * from '../web/game.mjs'", /not in the native shell/],
    ["await import('../../tools/preview/actions.mjs')", /not in the web shell/],
    ["import 'node:fs'", /imports node:fs, which is not in the web shell/],
    ["import x from 'library'", /imports library, which is not in the native shell/],
  ]) {
    writeFileSync(updater, source)
    await assert.rejects(assemble(options), message, source)
  }
  writeFileSync(updater, "import './store.mjs'\nArray.from('text')")

  for (const template of ['', 'const SHELL = null\nconst SHELL = null']) {
    writeFileSync(join(root, WORKER), template)
    await assert.rejects(assemble(options), /sw\.js must contain "const SHELL = null" exactly once/)
  }
  writeFileSync(join(root, WORKER), 'const SHELL = null')
  renameSync(web, join(parent, 'web'))
  symlinkSync(join(parent, 'web'), web)
  await assert.rejects(assemble(options), /must not be a link/)
  assert.ok(!existsSync(out))
})

/// One browser origin: its caches outlive workers, and `dir` is what the server has now.
function browser() {
  const stores = new Map()
  const page = {
    stores, dir: null, online: true, requests: [], answer: null, full: false,
    names: () => [...stores.keys()],
  }
  const address = request => new URL(request, ORIGIN).href
  const caches = {
    has: async name => stores.has(name),
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)
      return {
        match: async request => store.get(address(request))?.clone(),
        async put(request, response) {
          if (page.full && store.size >= 3) throw new Error('QuotaExceededError')
          store.set(address(request), response)
        },
      }
    },
  }
  async function fetch(path, options) {
    assert.deepEqual({ ...options }, { cache: 'no-store', redirect: 'error' })
    page.requests.push(path)
    if (!page.online) throw new TypeError('Failed to fetch')
    const answer = page.answer?.(path)
    if (answer) return answer
    const file = join(page.dir, path === '/' ? 'index.html' : path)
    return existsSync(file) ? new Response(readFileSync(file)) : new Response('Not found', { status: 404 })
  }

  /// Starts the worker that `dir` has now. `send` resolves with its response, or null if it passes.
  page.worker = () => {
    const listeners = {}
    const self = { location: new URL('/sw.js', ORIGIN), addEventListener: (type, run) => { listeners[type] = run } }
    vm.runInNewContext(readFileSync(join(page.dir, 'sw.js'), 'utf8'), { self, caches, fetch, crypto, URL })
    const lifecycle = async type => {
      let work
      listeners[type]({ waitUntil: promise => { work = promise } })
      await work
    }
    return {
      install: () => lifecycle('install'),
      activate: () => lifecycle('activate'),
      async send(url, method = 'GET') {
        let response = null
        listeners.fetch({ request: { method, url: address(url) }, respondWith: promise => { response = promise } })
        return response
      },
    }
  }
  return page
}

/// Two shells that differ in one file, and a browser at the first one's address.
async function twoShells(t) {
  const { root, out, options } = await setup(t)
  const first = (await assemble(options)).web
  put(root, 'platform/shell/web.mjs', 'changed')
  const second = (await assemble({ ...options, dir: join(out, 'two') })).web
  const page = browser()
  page.dir = first
  return { page, first, second, out, options }
}

test('the worker serves the whole shell offline, and nothing else', async t => {
  const { page, first } = await twoShells(t)
  const worker = page.worker()
  await worker.install()
  await worker.activate()
  const names = listFiles(first).filter(name => name !== 'sw.js')
  const paths = names.map(name => name === 'index.html' ? '/' : `/${name}`)
  assert.deepEqual(page.requests.splice(0).sort(), paths.sort())

  page.online = false
  const served = async url => Buffer.from(await (await worker.send(url)).arrayBuffer())
  for (const name of names) assert.deepEqual(await served(`/${name}`), readFileSync(join(first, name)), name)
  const index = readFileSync(join(first, 'index.html'))
  for (const url of ['/', '/?paused=1', '/index.html?paused=1']) assert.deepEqual(await served(url), index, url)

  for (const url of [`${FEED}/head.json`, `${FEED}/`, `${FEED}/config.json`, '/sw.js', '/other', '/base/']) {
    assert.equal(await worker.send(url), null, url)
  }
  assert.equal(await worker.send('/', 'POST'), null)
  assert.deepEqual(page.requests, [])
})

test('the worker identity follows the files', async t => {
  const { first, second, out, options } = await twoShells(t)
  const source = dir => readFileSync(join(dir, 'sw.js'), 'utf8')
  assert.notEqual(source(first), source(second))
  const again = await assemble({ ...options, dir: join(out, 'again') })
  assert.equal(source(again.web), source(second))
  const configured = await assemble({ ...options, dir: join(out, 'configured'), interval: 9 })
  assert.notEqual(source(configured.web), source(second))
})

test('a missing, changed or failed file keeps the old shell and leaves no partial one', async t => {
  const { page, first, second } = await twoShells(t)
  const old = page.worker()
  await old.install()
  await old.activate()
  const kept = page.names()
  assert.equal(kept.length, 1)

  page.dir = second
  const next = page.worker()
  const failures = {
    'an error page': ['Oops', 500, /^\/web\.mjs failed with HTTP 500/],
    'an error page with status 200': ['Oops', 200, /^\/web\.mjs is not the file/],
    'the right bytes with a wrong status': ['changed', 404, /^\/web\.mjs failed with HTTP 404/],
    'a file of the old shell': [readFileSync(join(first, 'web.mjs')), 200, /^\/web\.mjs is not the file/],
  }
  for (const [name, [body, status, pattern]] of Object.entries(failures)) {
    page.answer = path => path === '/web.mjs' && new Response(body, { status })
    const message = { message: pattern }
    await assert.rejects(next.install(), message, name)
    assert.deepEqual(page.names(), kept, name)
  }
  page.answer = null
  page.online = false
  await assert.rejects(next.install(), /Failed to fetch/)
  page.online = true
  page.full = true
  await assert.rejects(next.install(), /Quota/)
  assert.deepEqual(page.names(), kept)
  page.full = false

  // The old worker serves its own files until the new one activates.
  await next.install()
  assert.equal(page.names().length, 2)
  assert.equal(await (await old.send('/web.mjs')).text(), readFileSync(join(first, 'web.mjs'), 'utf8'))
  page.stores.set('someone-else', new Map())
  await next.activate()
  assert.equal(await (await next.send('/web.mjs')).text(), 'changed')
  assert.equal(page.names().length, 2)
  assert.ok(page.names().includes('someone-else') && !page.names().includes(kept[0]))
})

test('a failed reinstall keeps the cache that is in use', async t => {
  const { page } = await twoShells(t)
  const worker = page.worker()
  await worker.install()
  page.full = true
  await assert.rejects(page.worker().install(), /Quota/)
  page.full = page.online = false
  assert.equal((await worker.send('/')).status, 200)
})

test('a cleared cache takes back the same files, never different ones', async t => {
  const { page, second } = await twoShells(t)
  const worker = page.worker()
  await worker.install()
  page.stores.clear()
  assert.equal((await worker.send('/')).status, 200)
  page.online = false
  assert.equal((await worker.send('/')).status, 200)
  page.online = true
  page.dir = second
  await assert.rejects(worker.send('/web.mjs'), /not the file this shell was assembled with/)
})
