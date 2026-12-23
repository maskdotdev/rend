// Runs the real lab, supervisor and servers with a stand-in native game. No window or browser opens.
// project.mjs is a stand-in too, so these tests do not depend on how a project is set up.
// Usage: node --test --test-timeout=60000 tests/ota-lab.mjs (Node 22.16 or later)
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const project = `import { readFile } from 'node:fs/promises'
  export const origins = async dir => JSON.parse(await readFile(dir + '/origins.json', 'utf8'))`
registerHooks({
  resolve: (name, context, next) => name === './project.mjs'
    ? { url: `data:text/javascript,${encodeURIComponent(project)}`, shortCircuit: true } : next(name, context),
})
const { start, status, stop } = await import('../tools/ota/lab.mjs')

// Stands in for the system's browser commands. It records each tab in the project folder.
const bin = mkdtempSync(join(tmpdir(), 'rend-lab-bin-'))
for (const name of ['open', 'xdg-open']) {
  writeFileSync(join(bin, name), '#!/bin/sh\n[ ! -e no-browser ] || exit 1\necho "$1" >> tabs\n')
  chmodSync(join(bin, name), 0o755)
}
process.env.PATH = bin + delimiter + process.env.PATH
after(() => rmSync(bin, { recursive: true, force: true }))

// The game's data folder holds its orders: how to boot, and when to report or close.
const NATIVE = `
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const mode = existsSync(join(dir, 'mode')) ? readFileSync(join(dir, 'mode'), 'utf8') : ''
const report = receipt => process.stdout.write(JSON.stringify(receipt) + '\\n')
const ordered = name => existsSync(join(dir, name)) && (rmSync(join(dir, name)), true)
process.stdout.on('error', () => {})
process.once('disconnect', () => {
  appendFileSync(join(dir, 'disconnected'), 'done')
  process.exit(0)
})
if (mode === 'stubborn') process.on('SIGTERM', () => {})
appendFileSync(join(dir, 'launches'), 'launch\\n')
if (mode === 'broken') {
  console.error('no display')
  process.exit(3)
}
console.log('not a receipt')
report({ progress: 1 })
if (mode !== 'silent') report({ sequence: 1, outcome: 'booted', frame: 7 })
setInterval(() => {
  if (ordered('update')) report({ sequence: 2, outcome: 'updated' })
  if (ordered('close')) process.exit(0)
}, 10)
`

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

async function lab(t, mode = '') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rend-lab-')))
  for (const name of ['publisher/public', 'installed/web', 'installed/native', 'data']) {
    mkdirSync(join(dir, name), { recursive: true })
  }
  const [feed, url] = [await freePort(), await freePort()].map(port => `http://127.0.0.1:${port}`)
  const write = (name, value) => writeFileSync(join(dir, name), value)
  write('origins.json', JSON.stringify({ feed, url }))
  write('publisher/public/head.json', '"feed"')
  write('installed/web/index.html', 'page')
  write('installed/native/native.mjs', NATIVE)
  write('data/mode', mode)
  t.after(async () => {
    await stop(dir)
    rmSync(dir, { recursive: true, force: true })
  })
  const lines = name => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').slice(0, -1) : []
  return { dir, feed, url, write, launches: () => lines('data/launches').length, tabs: () => lines('tabs') }
}

// Starts the supervisor as this test's own child, so the test can signal it safely.
async function ownSupervisor({ dir, feed, url }) {
  mkdirSync(join(dir, 'lab'), { mode: 0o700 })
  const file = fileURLToPath(new URL('../tools/ota/supervisor.mjs', import.meta.url))
  const log = openSync(join(dir, 'lab', 'lab.log'), 'a', 0o600)
  const child = spawn(process.execPath, [file, dir, feed, url], { cwd: dir, stdio: ['ignore', 'ignore', log, 'ipc'] })
  assert.deepEqual((await once(child, 'message'))[0], { ready: true })
  return child
}

async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return
    await sleep(10)
  }
  assert.fail(`never happened: ${check}`)
}

const boot = { sequence: 1, outcome: 'booted', frame: 7 }
const socketPath = dir => JSON.parse(readFileSync(join(dir, 'lab', 'control.json'), 'utf8')).path
const get = async address => (await fetch(address)).text()
const isDown = address => assert.rejects(fetch(address), error => error.cause.code === 'ECONNREFUSED')

test('starts once, reports the latest receipt and stops completely', async t => {
  const { dir, feed, url, write, launches, tabs } = await lab(t)
  const off = { running: false, feed, url, native: null }
  assert.deepEqual(await status(dir), off)
  assert.deepEqual(await stop(dir), off)

  const on = { running: true, feed, url, native: boot }
  assert.deepEqual(await start(dir), on)
  assert.deepEqual(await start(dir), on)
  assert.equal(launches(), 1)
  assert.deepEqual(tabs(), [url])
  assert.equal(await get(feed + '/head.json'), '"feed"')
  assert.equal(await get(url), 'page')
  for (const origin of [feed, url]) assert.equal((await fetch(origin, { method: 'POST' })).status, 405)

  write('data/update', '')
  await until(async () => (await status(dir)).native.sequence === 2)
  assert.deepEqual((await status(dir)).native, { sequence: 2, outcome: 'updated' })

  const folder = dirname(socketPath(dir))
  assert.equal(statSync(folder).mode & 0o777, 0o700)
  assert.equal(statSync(join(dir, 'lab')).mode & 0o777, 0o700)
  assert.deepEqual(await stop(dir), off)
  assert.deepEqual(await status(dir), off)
  assert.equal(existsSync(folder), false)
  await isDown(feed)
  await isDown(url)
})

test('overlapping starts share one supervisor and one game', async t => {
  const { dir, launches, tabs } = await lab(t)
  const replies = await Promise.all([true, false, true, true].map(open => start(dir, { open })))
  for (const reply of replies) assert.deepEqual(reply.native, boot)
  assert.equal(launches(), 1)
  assert.equal(tabs().length, 1)
})

test('opens a tab only when asked, and says when it could not', async t => {
  const { dir, url, write, tabs } = await lab(t)
  await start(dir, { open: false })
  assert.deepEqual(tabs(), [])
  write('no-browser', '')
  const reply = await start(dir)
  assert.equal(reply.running, true)
  assert.equal(reply.warning, `Could not open a browser. Open ${url} yourself.`)
  rmSync(join(dir, 'no-browser'))
  assert.equal((await start(dir)).warning, undefined)
  assert.deepEqual(tabs(), [url])
})

test('the web game outlives the native one, which start brings back', async t => {
  const { dir, url, write, launches, tabs } = await lab(t)
  await start(dir)
  write('data/close', '')
  await until(async () => (await status(dir)).native === null)
  assert.equal((await status(dir)).running, true)
  assert.equal(await get(url), 'page')

  write('data/mode', 'broken')
  await assert.rejects(start(dir), { message: 'The native game exited (code 3) before its first receipt. ' +
    `See ${join(dir, 'lab', 'lab.log')}. The web game is still at ${url}.` })
  assert.equal(await get(url), 'page')

  write('data/mode', '')
  assert.deepEqual((await start(dir)).native, boot)
  assert.equal(launches(), 3)
  assert.equal(tabs().length, 1)
})

test('a failed first start leaves only a private log', async t => {
  const { dir, feed, url, write } = await lab(t, 'broken')
  const log = join(dir, 'lab', 'lab.log')
  await assert.rejects(start(dir), { message: `The native game exited (code 3) before its first receipt. See ${log}.` })
  assert.match(readFileSync(log, 'utf8'), /no display/)
  assert.equal(statSync(log).mode & 0o777, 0o600)
  assert.equal((await status(dir)).running, false)
  await isDown(feed)
  await isDown(url)
  write('data/mode', '')
  assert.equal((await start(dir)).running, true)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /no display/)
})

test('refuses a port that something else uses, and leaves that alone', async t => {
  const { dir, feed, url, launches } = await lab(t)
  const { port } = new URL(url)
  const other = createServer().listen(port, '127.0.0.1')
  t.after(() => other.close())
  await once(other, 'listening')
  await assert.rejects(start(dir), { message: `Port ${port} is already in use on 127.0.0.1.` })
  assert.equal(other.listening, true)
  assert.equal(launches(), 0)
  await isDown(feed)
})

test('stop interrupts a game that has not reported yet', async t => {
  const { dir, launches } = await lab(t, 'silent')
  const refused = assert.rejects(start(dir), { message: 'The lab was stopped while it was starting.' })
  await until(() => launches() === 1)
  assert.equal((await status(dir)).native, null)
  assert.equal((await stop(dir)).running, false)
  await refused
})

test('ends a game that ignores SIGTERM, and a start meanwhile waits for the next lab', async t => {
  const { dir, write, launches } = await lab(t, 'stubborn')
  await start(dir, { open: false })
  const previous = socketPath(dir)
  write('data/mode', '')
  const stopped = stop(dir)
  await sleep(200)
  const next = await start(dir, { open: false })
  assert.equal((await stopped).running, false)
  assert.deepEqual(next.native, boot)
  assert.notEqual(socketPath(dir), previous)
  assert.equal(launches(), 2)
})

test('recovers from a supervisor that was killed', async t => {
  const lost = await lab(t)
  const { dir } = lost
  const supervisor = await ownSupervisor(lost)
  await start(dir, { open: false })
  const path = socketPath(dir)
  t.after(() => rmSync(dirname(path), { recursive: true, force: true }))
  supervisor.kill('SIGKILL')
  await once(supervisor, 'exit')
  assert.equal(existsSync(path), true)
  assert.equal((await status(dir)).running, false)
  assert.equal((await stop(dir)).running, false)
  await until(() => existsSync(join(dir, 'data', 'disconnected')))
  assert.deepEqual((await start(dir, { open: false })).native, boot)
})

test('says how to find a living supervisor that lost its socket', async t => {
  const lost = await lab(t)
  const { dir, feed, url } = lost
  const supervisor = await ownSupervisor(lost)
  await start(dir, { open: false })
  rmSync(dirname(socketPath(dir)), { recursive: true })
  const message = `The lab in ${dir} is running but cannot be reached. To find its process, run lsof -nP ` +
    `-iTCP:${new URL(feed).port} -sTCP:LISTEN, check that it is this lab, then end it.`
  await assert.rejects(status(dir), { message })
  await assert.rejects(stop(dir), { message })
  assert.equal(await get(url), 'page')
  supervisor.kill() // Ending it by hand is still a clean stop.
  assert.deepEqual(await once(supervisor, 'exit'), [0, null])
  assert.equal((await status(dir)).running, false)
  await isDown(url)
})
