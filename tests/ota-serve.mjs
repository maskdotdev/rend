// Checks the two loopback origins of the update demo over real sockets.
// Usage: node --test --test-timeout=20000 tests/ota-serve.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { serveFeed, serveShell } from '../tools/ota/serve.mjs'
import { MAX_HEAD } from '../platform/updates/manifest.mjs'
import { MAX_OBJECT } from '../platform/updates/store.mjs'

const FEED = 'http://127.0.0.1:61923'
const HASH = 'a1'.repeat(32), OTHER = 'b2'.repeat(32)
const BINARY = Buffer.from([0, 0x61, 0x73, 0x6d, 0xff, 0xfe, 0, 10, 13])
const JS = 'text/javascript; charset=utf-8', JSON_TYPE = 'application/json; charset=utf-8'
const TEXT = 'text/plain; charset=utf-8', BYTES = 'application/octet-stream'
const SHELL = {
  'index.html': 'text/html; charset=utf-8', 'shell.css': 'text/css; charset=utf-8', 'web.mjs': JS, 'sw.js': JS,
  'config.json': JSON_TYPE, 'wisp.svg': 'image/svg+xml', 'shaders/stage.vert': TEXT, 'shaders/stage.frag': TEXT,
  'base/head.json': JSON_TYPE, ['base/objects/' + HASH]: BYTES,
  'platform/web/game.mjs': JS, 'platform/web/renderer.mjs': JS, 'platform/web/host.mjs': JS,
  'platform/web/input.mjs': JS, 'platform/updates/manifest.mjs': JS, 'platform/updates/web-store.mjs': JS,
}

// Every folder has a secret beside it and another inside that no server may name.
function folder(t, names) {
  const home = mkdtempSync(join(tmpdir(), 'rend-ota-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'public')
  const put = (name, contents = name) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), contents)
  }
  for (const name of names) put(name)
  put('private.pem', 'secret')
  put('../secret', 'secret')
  return { home, dir, put }
}

async function start(t, serve, dir, options) {
  const server = await serve(dir, options)
  t.after(() => server.close())
  return server
}

async function feed(t) {
  const files = folder(t, ['head.json', 'objects/' + HASH])
  return { ...files, ...await start(t, serveFeed, files.dir) }
}

async function shell(t) {
  const files = folder(t, Object.keys(SHELL))
  return { ...files, ...await start(t, serveShell, files.dir, { feed: FEED }) }
}

// Unlike fetch, this sends the path and the Host header exactly as given.
async function ask(url, path, { method = 'GET', headers } = {}) {
  const { hostname, port } = new URL(url)
  const req = request({ hostname, port, path, method, headers, agent: false }).end()
  const [res] = await once(req, 'response')
  const parts = []
  for await (const part of res) parts.push(part)
  return { status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }
}

async function raw(url, text) {
  const socket = connect(new URL(url).port, '127.0.0.1')
  const parts = []
  socket.on('data', part => parts.push(part))
  socket.write(text)
  await once(socket, 'close')
  return Buffer.concat(parts).toString()
}

async function missing(url, paths) {
  for (const path of paths) {
    const { status, body } = await ask(url, path)
    assert.equal(status, 404, path)
    assert.equal(body.toString(), 'Not found.\n', path)
  }
}

test('the feed publishes only its head and objects, to any origin and no cache', async t => {
  const { url, put } = await feed(t)
  put('objects/' + HASH, BINARY)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  for (const [path, type, body] of [
    ['/head.json', JSON_TYPE, Buffer.from('head.json')], ['/objects/' + HASH, BYTES, BINARY],
  ]) {
    const got = await ask(url, path, { headers: { Origin: 'http://127.0.0.1:1' } })
    assert.equal(got.status, 200)
    assert.deepEqual(got.body, body)
    assert.equal(got.headers['content-type'], type)
    assert.equal(got.headers['content-length'], String(body.length))
    assert.equal(got.headers['cache-control'], 'no-store')
    assert.equal(got.headers['x-content-type-options'], 'nosniff')
    assert.equal(got.headers['access-control-allow-origin'], '*')
    assert.equal(got.headers['access-control-allow-credentials'], undefined)
    assert.equal(got.headers['cross-origin-resource-policy'], 'cross-origin')
  }
  const absent = await ask(url, '/objects/' + OTHER)
  assert.equal(absent.status, 404)
  assert.equal(absent.headers['access-control-allow-origin'], '*') // The updater can read the status.
  await missing(url, [
    '/', '/index.html', '/private.pem', '/config.json', '/objects', '/objects/', `/objects/${HASH}/`,
    `/objects/${HASH}.wasm`, `/objects/${HASH.toUpperCase()}`, `/objects/${HASH.slice(1)}`, '/head.json?x', '/HEAD.json',
  ])
})

test('the shell serves each installed file with its type and nothing else', async t => {
  const { url, put } = await shell(t)
  for (const [name, type] of Object.entries(SHELL)) {
    const { status, headers, body } = await ask(url, '/' + name)
    assert.equal(status, 200, name)
    assert.equal(body.toString(), name)
    assert.equal(headers['content-type'], type, name)
    assert.equal(headers['cache-control'], 'no-store', name)
    assert.equal(headers['access-control-allow-origin'], undefined, name)
    assert.equal(headers['cross-origin-resource-policy'], 'same-origin', name)
  }
  for (const path of ['/', '/?paused=1', '/index.html?paused=1']) {
    assert.equal((await ask(url, path)).body.toString(), 'index.html', path)
  }
  const others = [
    'native.mjs', 'head.json', 'objects/' + HASH, 'platform/web/app.mjs', 'platform/updates/README.md',
    'platform/updates/deep/a.mjs', 'platform/updates/Upper.mjs', 'shaders/other.frag', '.env',
  ]
  for (const name of others) put(name)
  await missing(url, [
    ...others.map(name => '/' + name), '/private.pem', '/base', '/platform/updates/', '/web.mjs?v=1', '/favicon.ico',
  ])
})

test('the shell policy names the exact feed and allows Wasm but not eval', async t => {
  const { url } = await shell(t)
  for (const path of ['/', '/sw.js']) { // A service worker follows the policy of its own script.
    const policy = (await ask(url, path)).headers['content-security-policy']
    assert.deepEqual(policy.split('; '), [
      "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self'",
      "img-src 'self' blob:", `connect-src 'self' blob: ${FEED}`,
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ])
  }
})

test('a shell needs an exact loopback feed origin', async t => {
  const { dir } = folder(t, [])
  for (const feed of [
    undefined, '', '*', FEED + '/', FEED + '/head.json', FEED + '; script-src *', FEED + ' *', FEED + '\n',
    'https://127.0.0.1:61923', 'http://127.0.0.1', 'http://127.0.0.1:99999', 'http://127.0.0.1.example.com:1',
    'http://example.com:61923',
  ]) await assert.rejects(serveShell(dir, { feed }), /^Error: The feed must be an origin like/, String(feed))
})

test('paths cannot leave the folder', async t => {
  const escapes = [
    '/../secret', '/objects/../../secret', '/%2e%2e/secret', '/..%2fsecret', '/objects/..%2f..%2fsecret',
    '/..\\secret', '//secret', '/./head.json', '/%68ead.json', '/head.json%00', '/base/../private.pem',
    '/platform/updates/../../private.pem', '/platform/updates/..%2f..%2fprivate.mjs', 'http://127.0.0.1/head.json', '*',
  ]
  await missing((await feed(t)).url, escapes)
  await missing((await shell(t)).url, escapes)
})

test('links, folders and pipes are not files, even with allowed names', async t => {
  const { url, home, dir } = await feed(t)
  const file = join(dir, 'objects', OTHER)
  const plant = [
    () => symlinkSync(join(home, 'secret'), file),
    () => symlinkSync(HASH, file), // Links inside the folder are refused as well.
    () => mkdirSync(file),
  ]
  if (process.platform !== 'win32') plant.push(() => execFileSync('mkfifo', [file]))
  for (const make of plant) {
    make()
    await missing(url, ['/objects/' + OTHER])
    rmSync(file, { recursive: true })
  }
  // A linked parent folder holds a real file with an allowed name.
  assert.equal((await ask(url, '/objects/' + HASH)).status, 200)
  renameSync(join(dir, 'objects'), join(home, 'outside'))
  symlinkSync(join(home, 'outside'), join(dir, 'objects'))
  await missing(url, ['/objects/' + HASH])
})

test('the served folder itself may be reached through a link', async t => {
  const { home, dir } = folder(t, ['head.json'])
  symlinkSync(dir, join(home, 'current'))
  const { url } = await start(t, serveFeed, join(home, 'current'))
  assert.equal((await ask(url, '/head.json')).status, 200)
})

test('only the exact host is answered', async t => {
  for (const { url } of [await feed(t), await shell(t)]) {
    const { port } = new URL(url)
    for (const Host of ['example.com', `example.com:${port}`, `localhost:${port}`, '127.0.0.1', `127.0.0.1:${port}.`]) {
      const { status, body } = await ask(url, '/head.json', { headers: { Host } })
      assert.equal(status, 403, Host)
      assert.equal(body.toString(), 'Host refused.\n')
    }
    assert.match(await raw(url, 'GET /head.json HTTP/1.1\r\n\r\n'), /^HTTP\/1\.1 400 /)
    assert.match(await raw(url, 'GET /head.json HTTP/1.0\r\n\r\n'), /^HTTP\/1\.1 403 /)
  }
})

test('HEAD matches GET without a body and every other method is refused', async t => {
  const { url } = await feed(t)
  const head = await ask(url, '/head.json', { method: 'HEAD' })
  const got = await ask(url, '/head.json')
  delete head.headers.date
  delete got.headers.date
  assert.equal(head.status, 200)
  assert.equal(head.body.length, 0)
  assert.deepEqual(head.headers, got.headers)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']) {
    const { status, headers } = await ask(url, '/head.json', { method })
    assert.equal(status, 405, method)
    assert.equal(headers.allow, 'GET, HEAD')
  }
  assert.equal((await ask(url, '/head.json')).body.toString(), 'head.json')
})

test('both origins refuse oversized files before reading the body', async t => {
  for (const open of [feed, shell]) {
    const { url, put } = await open(t)
    const base = open === shell ? 'base/' : ''
    for (const [name, limit] of [['head.json', MAX_HEAD], ['objects/' + HASH, MAX_OBJECT]]) {
      put(base + name, Buffer.alloc(limit + 1))
      for (const method of ['GET', 'HEAD']) {
        const { status, body } = await ask(url, '/' + base + name, { method })
        assert.equal(status, 500)
        assert.ok(body.length < 100)
      }
    }
  }
})

test('a large object arrives whole and a replaced head appears at once', async t => {
  const { url, dir, put } = await feed(t)
  const large = Buffer.alloc(8 << 20, BINARY)
  put('objects/' + OTHER, large)
  const { body, headers } = await ask(url, '/objects/' + OTHER)
  assert.equal(headers['content-length'], String(large.length))
  assert.ok(body.equals(large))
  assert.equal(await (await fetch(url + '/head.json')).text(), 'head.json')
  put('next', 'a longer second head')
  renameSync(join(dir, 'next'), join(dir, 'head.json'))
  assert.equal(await (await fetch(url + '/head.json')).text(), 'a longer second head')
})

test('an unreadable file is a server error that names no path', {
  skip: process.platform === 'win32' || process.getuid() === 0,
}, async t => {
  const { url, dir } = await feed(t)
  const log = t.mock.method(console, 'error', () => {})
  chmodSync(join(dir, 'head.json'), 0)
  const { status, body } = await ask(url, '/head.json')
  assert.equal(status, 500)
  assert.equal(body.toString(), 'Could not read the file (EACCES).\n')
  assert.equal(log.mock.callCount(), 1)
})

test('close cuts a stalled download, can repeat, and frees the port', async t => {
  const { url, dir, put, close } = await feed(t)
  put('objects/' + OTHER, Buffer.alloc(MAX_OBJECT))
  const { host, port } = new URL(url)
  const stalled = connect(port, '127.0.0.1')
  const silent = connect(port, '127.0.0.1')
  for (const socket of [stalled, silent]) socket.on('error', () => {}) // A reset is a valid way to end.
  await once(silent, 'connect')
  stalled.write(`GET /objects/${OTHER} HTTP/1.1\r\nHost: ${host}\r\n\r\n`)
  await once(stalled, 'readable') // The response started and nobody reads the rest.
  const gone = [stalled, silent].map(socket => new Promise(resolve => socket.on('close', resolve)))
  await Promise.all([close(), close()])
  for (const socket of [stalled, silent]) socket.resume()
  await Promise.all(gone)
  assert.ok(stalled.bytesRead < MAX_OBJECT)
  await assert.rejects(ask(url, '/head.json'), { code: 'ECONNREFUSED' })
  const again = await start(t, serveFeed, dir, { port: Number(port) })
  assert.equal(again.url, url)
  assert.equal((await ask(url, '/head.json')).status, 200)
})

test('startup problems are precise', async t => {
  const { url, dir, home } = await feed(t)
  const port = Number(new URL(url).port)
  await assert.rejects(serveFeed(dir, { port }), { message: `Port ${port} is already in use on 127.0.0.1.` })
  await assert.rejects(serveFeed(join(home, 'absent')), { code: 'ENOENT' })
})
