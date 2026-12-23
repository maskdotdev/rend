// Checks project setup, offers, rollback, damage, overlapping commands and cleanup.
// Signing and reports are real. The compiler, the host build and the shell folders are small
// stand-ins in a temporary checkout, because those need tools that a unit test should not run.
// Usage: node --test --test-timeout=60000 tests/ota-project.mjs (Node 22.16 or later)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const DAY = 86_400_000
const ORIGIN = /^http:\/\/127\.0\.0\.1:[1-9]\d*$/

function png(width, height, shade) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0])
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  const rows = Buffer.alloc((width * 4 + 1) * height, shade)
  for (let y = 0; y < height; y++) rows[y * (width * 4 + 1)] = 0
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// Reads its results from art/, waits while the checkout has a file named hold, and fails on fail-cook.
const COOK = `
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
export async function cook(root, cache, example) {
  await appendFile(join(root, 'cooks'), example + ' ' + cache + '\\n')
  while (existsSync(join(root, 'hold'))) await sleep(5)
  if (existsSync(join(root, 'fail-cook'))) throw new Error('Could not cook ' + example)
  await mkdir(join(cache, 'objects', '.wasm'), { recursive: true })
  await writeFile(join(cache, 'objects', '.wasm', 'where'), cache)
  await writeFile(join(cache, 'objects', 'abc.wasm'), 'object')
  const art = async name => new Uint8Array(await readFile(join(root, 'art', name)))
  const changed = example !== 'source'
  return {
    files: {
      game: Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 3, 1, 0x6e, changed && example !== 'aurora' ? 2 : 1),
      lake: await art(changed ? 'aurora.png' : 'lake.png'), atlas: await art('atlas.png'),
      material: new TextEncoder().encode(JSON.stringify({ water: 1, glow: changed ? 2 : 1, exposure: 1, hue: 0 })),
    },
    shaders: { vert: await art('stage.vert'), frag: await art('stage.frag') },
    capabilities: ['material', 'sprites', 'wasm', ...(example === 'lights' ? ['lights'] : [])].sort(),
  }
}
`
// Writes what the project reads back, and records its other arguments.
const INSTALL = `
import { existsSync } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sha256 } from '../../platform/updates/manifest.mjs'
export async function assemble({ root, dir, base, key, shaders, feed, interval, host }) {
  if (existsSync(join(root, 'fail-install'))) throw new Error('No room for the shells')
  await mkdir(dir)
  const config = { key: Buffer.from(key).toString('hex'), feed, interval, baseHash: await sha256(base.head) }
  for (const shell of ['native', 'web']) {
    await mkdir(join(dir, shell, 'shaders'), { recursive: true })
    await writeFile(join(dir, shell, 'config.json'), JSON.stringify(config))
    for (const type of ['vert', 'frag']) await writeFile(join(dir, shell, 'shaders', 'stage.' + type), shaders[type])
  }
  await copyFile(host, join(dir, 'native', 'host'))
  await writeFile(join(root, 'installed.json'), JSON.stringify({ root, base: base.manifest, files: Object.keys(base.files) }))
}
`
const HOST = `#!/bin/sh
if [ -e "$(dirname "$0")/../fail-host" ]; then echo 'Install cmake to build the OTA host.' >&2; exit 1; fi
printf host > "$1"
printf '%s\\n' "$1"
`

async function checkout(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rend-project-')))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'checkout')
  const put = (name, data) => {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), data)
  }
  put('tools/ota/cook.mjs', COOK)
  put('tools/ota/install.mjs', INSTALL)
  put('tools/build-ota-host', HOST)
  chmodSync(join(root, 'tools/build-ota-host'), 0o755)
  mkdirSync(join(root, 'platform/updates'), { recursive: true })
  for (const name of [
    'platform/updates/manifest.mjs', 'tools/ota/project.mjs', 'tools/ota/publisher.mjs', 'tools/ota/routes.mjs',
  ]) copyFileSync(join(REPO, name), join(root, name))
  put('art/lake.png', png(8, 8, 1))
  put('art/aurora.png', png(8, 8, 2))
  put('art/atlas.png', png(1024, 512, 3))
  put('art/stage.vert', 'vert')
  put('art/stage.frag', 'frag')
  const cooks = () => existsSync(join(root, 'cooks')) ? readFileSync(join(root, 'cooks'), 'utf8').trim().split('\n') : []
  const module = pathToFileURL(join(root, 'tools/ota/project.mjs')).href
  return { parent, root, put, cooks, module, dir: join(parent, 'demo'), ...await import(module) }
}

const drop = (root, name) => rmSync(join(root, name))
const readJSON = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'))
const history = dir => readdirSync(join(dir, 'publisher', 'history')).sort()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function until(check) {
  for (const end = Date.now() + 10_000; !check();) {
    assert.ok(Date.now() < end, 'timed out')
    await sleep(5)
  }
}

test('setup installs a signed base once and later calls load it', async t => {
  const { parent, root, dir, cooks, prepare, origins, inspect } = await checkout(t)
  const before = Date.now()
  const first = await prepare(root, dir)
  assert.deepEqual(Object.keys(first), ['url', 'feed'])
  assert.match(first.url, ORIGIN)
  assert.match(first.feed, ORIGIN)
  assert.notEqual(first.url, first.feed)
  assert.deepEqual(readJSON(dir, 'origins.json'), first)
  assert.deepEqual(readdirSync(parent).sort(), ['checkout', 'demo'])
  assert.deepEqual(readdirSync(dir).sort(), ['cache', 'data', 'installed', 'origins.json', 'publisher'])
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, 'data')).mode & 0o777, 0o700)
  assert.equal(readFileSync(join(dir, 'installed', 'native', 'host'), 'utf8'), 'host')

  const installed = readJSON(root, 'installed.json')
  assert.equal(installed.root, root)
  assert.deepEqual(installed.files.sort(), ['atlas', 'game', 'lake', 'material'])
  assert.ok(installed.base.expires >= before + 30 * DAY && installed.base.expires <= Date.now() + 30 * DAY)
  const config = readJSON(dir, 'installed', 'web', 'config.json')
  assert.equal(config.feed, first.feed)
  assert.equal(config.interval, 2000)
  assert.equal(config.key, readFileSync(join(dir, 'publisher', 'public.key')).toString('hex'))
  assert.equal(config.baseHash, hash(readFileSync(join(dir, 'publisher', 'history', '1.json'))))

  // The finished objects stay. The compiler workspace that saw the temporary path does not.
  assert.deepEqual(readdirSync(join(dir, 'cache', 'objects')), ['abc.wasm'])

  const pem = readFileSync(join(dir, 'publisher', 'private.pem'))
  assert.deepEqual(await prepare(root, dir), first)
  assert.deepEqual(await prepare(root, dir + '/'), first)
  assert.deepEqual(await origins(dir), first)
  assert.equal(cooks().length, 1)
  assert.deepEqual(readFileSync(join(dir, 'publisher', 'private.pem')), pem)

  const { manifest, previous, report } = await inspect(dir)
  assert.deepEqual(manifest, installed.base)
  assert.equal(previous, null)
  assert.equal(report.kind, 'logic')
})

test('loading needs neither the ports nor a build', async t => {
  const { root, dir, put, prepare } = await checkout(t)
  const first = await prepare(root, dir)
  put('fail-cook', '')
  put('fail-host', '')
  const server = createServer().listen(Number(new URL(first.url).port), '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  assert.deepEqual(await prepare(root, dir), first)
})

test('requested ports and interval are kept, and later requests for others are refused', async t => {
  const { root, dir, parent, cooks, prepare } = await checkout(t)
  const servers = [createServer(), createServer()]
  for (const server of servers) await once(server.listen(0, '127.0.0.1'), 'listening')
  const [port, feedPort] = servers.map(server => server.address().port)

  await assert.rejects(prepare(root, dir, { port }), new RegExp(`Could not use port ${port} on 127\\.0\\.0\\.1`))
  await assert.rejects(prepare(root, dir, { port, feedPort: port }), /port and feedPort must differ/)
  assert.deepEqual(cooks(), []) // A taken port is found before the slow work.
  assert.deepEqual(readdirSync(parent), ['checkout'])
  for (const server of servers) await new Promise(done => server.close(done))

  const options = { port, feedPort, interval: 500 }
  const expected = { url: `http://127.0.0.1:${port}`, feed: `http://127.0.0.1:${feedPort}` }
  assert.deepEqual(await prepare(root, dir, options), expected)
  assert.deepEqual(await prepare(root, dir, options), expected)
  assert.deepEqual(await prepare(root, dir), expected)
  assert.equal(readJSON(dir, 'installed', 'native', 'config.json').interval, 500)
  await assert.rejects(prepare(root, dir, { port: feedPort }), /already has its shell at .*, not port/)
  await assert.rejects(prepare(root, dir, { feedPort: port }), /already has its feed at .*, not port/)
  await assert.rejects(prepare(root, dir, { interval: 2000 }), /already checks every 500 ms, not 2000/)
})

test('invalid arguments create nothing', async t => {
  const { root, dir, parent, prepare, origins, offer, rollback, inspect } = await checkout(t)
  await assert.rejects(prepare('checkout', dir), /root must be an absolute path/)
  await assert.rejects(prepare(root, 'demo'), /dir must be an absolute path/)
  for (const port of [80, 65536, -1, 1.5, '4000']) {
    await assert.rejects(prepare(root, dir, { port }), /port must be 0 or from 1024 to 65535/)
  }
  for (const interval of [0, 1.5, '2000', 2 ** 31]) {
    await assert.rejects(prepare(root, dir, { interval }), /interval must be from 1 to/)
  }
  for (const call of [() => origins(dir), () => offer(root, dir), () => rollback(dir, 1), () => inspect(dir)]) {
    await assert.rejects(call(), /demo is not an update project/)
  }
  assert.deepEqual(readdirSync(parent), ['checkout'])
})

test('an old Node is refused by name', async t => {
  const { root, dir, prepare } = await checkout(t)
  const versions = Object.getOwnPropertyDescriptor(process, 'versions')
  t.after(() => Object.defineProperty(process, 'versions', versions))
  Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, node: '22.15.1' } })
  await assert.rejects(prepare(root, dir), /needs Node 22\.16 or later, this is 22\.15\.1/)
  assert.equal(existsSync(dir), false)
})

test('a failed setup leaves nothing, and the next one succeeds', async t => {
  const { root, dir, parent, put, prepare } = await checkout(t)
  for (const [name, message] of [
    ['fail-cook', /Could not cook source/],
    ['fail-host', /Could not build the native host: .*Install cmake/s],
    ['fail-install', /No room for the shells/],
  ]) {
    put(name, '')
    await assert.rejects(prepare(root, dir), message)
    assert.deepEqual(readdirSync(parent), ['checkout'], name)
    drop(root, name)
  }
  await prepare(root, dir)
})

test('setup never touches a directory it did not make', async t => {
  const { root, dir, parent, put, cooks, prepare } = await checkout(t)
  mkdirSync(dir)
  await assert.rejects(prepare(root, dir), /is not an update project/)
  writeFileSync(join(dir, 'notes'), 'mine')
  await assert.rejects(prepare(root, dir), /is not an update project/)
  assert.deepEqual(cooks(), [])
  rmSync(dir, { recursive: true })

  // Here the directory appears during the build.
  put('hold', '')
  const job = assert.rejects(prepare(root, dir), /is not an update project/)
  await until(() => cooks().length === 1)
  mkdirSync(dir)
  writeFileSync(join(dir, 'notes'), 'mine')
  drop(root, 'hold')
  await job
  assert.deepEqual(readdirSync(parent).sort(), ['checkout', 'demo'])
  assert.deepEqual(readdirSync(dir), ['notes'])
  assert.equal(readFileSync(join(dir, 'notes'), 'utf8'), 'mine')
})

test('overlapping setups agree on one project', async t => {
  const { root, dir, parent, put, cooks, prepare } = await checkout(t)
  put('hold', '')
  const jobs = [prepare(root, dir), prepare(root, dir)]
  await until(() => cooks().length === 2)
  drop(root, 'hold')
  const [a, b] = await Promise.all(jobs)
  assert.deepEqual(a, b)
  assert.deepEqual(readdirSync(parent).sort(), ['checkout', 'demo'])
  assert.deepEqual(history(dir), ['1.json'])
})

test('offers publish each example with its report', async t => {
  const { root, dir, cooks, prepare, offer, inspect } = await checkout(t)
  await prepare(root, dir)
  const base = (await inspect(dir)).manifest

  const aurora = await offer(root, dir, 'aurora')
  assert.deepEqual(Object.keys(aurora), ['manifest', 'previous', 'report'])
  assert.deepEqual(aurora.previous, base)
  assert.equal(aurora.manifest.sequence, 2)
  assert.deepEqual(aurora.report.changes, ['lake', 'material'])
  assert.equal(aurora.report.kind, 'assets')
  assert.deepEqual(JSON.parse(JSON.stringify(aurora)), aurora)
  assert.deepEqual(await inspect(dir), aurora)
  assert.equal(cooks().at(-1), `aurora ${join(dir, 'cache')}`)

  const bonus = await offer(root, dir, 'bonus')
  assert.equal(bonus.report.kind, 'logic')
  assert.deepEqual(bonus.previous, aurora.manifest)

  const lights = await offer(root, dir, 'lights')
  assert.deepEqual(lights.manifest.capabilities, ['lights', 'material', 'sprites', 'wasm'])
  assert.ok(lights.report.shells.every(({ route }) => route === 'shell-update'))
  assert.ok(lights.report.targets.every(({ route }) => route === 'shell-update'))

  const source = await offer(root, dir)
  assert.deepEqual(source.manifest.files, base.files)
  assert.deepEqual(await inspect(dir), source)
})

test('a rollback signs the earlier release again', async t => {
  const { root, dir, prepare, offer, rollback, inspect } = await checkout(t)
  await prepare(root, dir)
  const base = (await inspect(dir)).manifest
  const bonus = await offer(root, dir, 'bonus')
  for (const sequence of ['1', 0, 1.5, undefined]) {
    await assert.rejects(rollback(dir, sequence), /sequence must be a positive whole number/)
  }
  for (const sequence of [2, 3]) await assert.rejects(rollback(dir, sequence), /cannot withdraw to/)
  assert.deepEqual(history(dir), ['1.json', '2.json'])

  const back = await rollback(dir, 1)
  assert.deepEqual(back.manifest, { ...base, sequence: 3, action: 'withdraw', expires: back.manifest.expires })
  assert.deepEqual(back.previous, bonus.manifest)
  assert.match(back.report.shells[0].reason, /^This withdrawal changes game logic/)
  assert.deepEqual(await inspect(dir), back)
})

test('changed shaders and failed cooks publish nothing', async t => {
  const { root, dir, put, prepare, offer, inspect } = await checkout(t)
  await prepare(root, dir)
  const before = await inspect(dir)
  put('art/stage.frag', 'other')
  await assert.rejects(offer(root, dir, 'aurora'), /stage\.frag differs from the installed shells/)
  put('art/stage.frag', 'frag')
  put('fail-cook', '')
  await assert.rejects(offer(root, dir, 'aurora'), /Could not cook aurora/)
  drop(root, 'fail-cook')
  assert.deepEqual(await inspect(dir), before)
  assert.deepEqual(history(dir), ['1.json'])
  assert.equal((await offer(root, dir, 'aurora')).manifest.sequence, 2) // The lock was released.
})

test('one offer cooks at a time, and a killed one frees the lock', async t => {
  const { root, dir, put, cooks, module, prepare, offer, rollback, inspect } = await checkout(t)
  await prepare(root, dir)
  await offer(root, dir, 'aurora')
  put('hold', '')
  const count = cooks().length
  const code = `import { offer } from ${JSON.stringify(module)}; await offer(...process.argv.slice(1))`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, root, dir, 'bonus'], { stdio: 'ignore' })
  const exited = once(child, 'exit')
  t.after(() => child.kill('SIGKILL'))
  await until(() => cooks().length > count)

  await assert.rejects(offer(root, dir), /is preparing another offer, try again/)
  assert.equal(cooks().length, count + 1)
  assert.equal((await inspect(dir)).manifest.sequence, 2)
  assert.equal((await rollback(dir, 1)).manifest.sequence, 3) // Going back never waits for a compiler.

  child.kill('SIGKILL')
  await exited
  drop(root, 'hold')
  assert.equal((await offer(root, dir)).manifest.sequence, 4)
})

test('damage and mismatched parts are named', async t => {
  const { root, dir, prepare, origins, offer } = await checkout(t)
  await prepare(root, dir)
  await offer(root, dir, 'aurora')
  const good = readJSON(dir, 'origins.json')
  const config = readJSON(dir, 'installed', 'web', 'config.json')
  const second = readFileSync(join(dir, 'publisher', 'history', '2.json'))
  const web = 'installed/web/config.json'
  const cases = [
    ['origins.json', '{', /origins\.json is not valid JSON/],
    ...[
      null, {}, { url: good.url }, { ...good, extra: 1 }, { ...good, feed: good.url }, { ...good, url: good.url + '/' },
      { ...good, url: 'http://localhost:5000' }, { ...good, url: 'http://127.0.0.1:99999' },
      { ...good, feed: 'https://127.0.0.1:5000' },
    ].map(value => ['origins.json', JSON.stringify(value), /must hold two different origins/]),
    ['origins.json', JSON.stringify({ ...good, feed: 'http://127.0.0.1:5000' }), /native\/config\.json: feed is/],
    [web, '', /web\/config\.json is not valid JSON/],
    [web, 'null', /web\/config\.json: key is undefined/],
    [web, JSON.stringify({ ...config, key: '00'.repeat(32) }), /web\/config\.json: key is/],
    [web, JSON.stringify({ ...config, baseHash: '00'.repeat(32) }), /web\/config\.json: baseHash is/],
    [web, JSON.stringify({ ...config, interval: 1 }), /web\/config\.json: interval is 1, expected 2000/],
    ['publisher/public.key', Buffer.alloc(32, 1), /history\/1\.json: /],
    ['publisher/history/1.json', second, /history\/1\.json holds sequence 2/],
    ['publisher/public/head.json', '{}', /public\/head\.json: /],
  ]
  for (const [name, data, message] of cases) {
    const saved = readFileSync(join(dir, name))
    writeFileSync(join(dir, name), data)
    await assert.rejects(origins(dir), message, `${name} ${data}`)
    await assert.rejects(prepare(root, dir), message, `${name} ${data}`)
    writeFileSync(join(dir, name), saved)
  }
  assert.deepEqual(await origins(dir), good)
})

test('inspect checks the served head against its history', async t => {
  const { root, dir, prepare, offer, inspect } = await checkout(t)
  await prepare(root, dir)
  await offer(root, dir, 'aurora')
  await offer(root, dir, 'bonus')
  const file = sequence => join(dir, 'publisher', 'history', `${sequence}.json`)
  const [second, third] = [2, 3].map(sequence => readFileSync(file(sequence)))
  writeFileSync(file(2), third)
  await assert.rejects(inspect(dir), /history\/2\.json holds sequence 3/)
  writeFileSync(file(2), '{}')
  await assert.rejects(inspect(dir), /history\/2\.json: head must have/)
  writeFileSync(file(2), second)
  rmSync(file(3))
  await assert.rejects(inspect(dir), /3\.json/)
  writeFileSync(file(3), third)
  assert.equal((await inspect(dir)).previous.sequence, 2)
})
