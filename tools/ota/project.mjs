// Sets up one internal update demo and offers packages on its feed. Everything lives in a
// private directory, and nothing here reaches a real release channel.
//
//   origins.json              the two loopback origins, chosen once
//   publisher/                keys, history and the served feed, owned by publisher.mjs
//   installed/{native,web}/   the shells with their bundled base, which is always sequence 1
//   data/                     what the native shell installs
//   cache/                    compiled objects, with one writer at a time
//   lock.db                   that writer's lock
//
// The project is built beside its final path and renamed into place, so it is complete or absent.
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { sha256, verifyHead } from '../../platform/updates/manifest.mjs'
import { cook } from './cook.mjs'
import { assemble } from './install.mjs'
import { current, initPublisher, publish, withdraw } from './publisher.mjs'
import { changeReport } from './routes.mjs'

const HOST = '127.0.0.1'
const BASE_LIFE = 30 * 24 * 60 * 60 * 1000
const INTERVAL = 2000
const MAX_INTERVAL = 2 ** 31 - 1 // the longest timer
const SQLITE_BUSY = 5
const run = promisify(execFile)

/**
 * Creates the project if `dir` is missing, or loads the one that is there. A port of 0 picks a
 * free one. Later calls keep the first choices, and refuse options that ask for others.
 */
export async function prepare(root, dir, { interval, feedPort = 0, port = 0 } = {}) {
  checkNode()
  root = absolute('root', root)
  dir = absolute('dir', dir)
  checkOptions({ interval, feedPort, port })
  if (!await exists(dir)) await create(root, dir, { interval: interval ?? INTERVAL, feedPort, port })

  const project = await load(dir)
  const { url, feed } = project.origins
  if (port && url !== origin(port)) throw new Error(`${dir} already has its shell at ${url}, not port ${port}`)
  if (feedPort && feed !== origin(feedPort)) throw new Error(`${dir} already has its feed at ${feed}, not port ${feedPort}`)
  if (interval !== undefined && interval !== project.interval) {
    throw new Error(`${dir} already checks every ${project.interval} ms, not ${interval}`)
  }
  return project.origins
}

/** The exact origins of an existing project, as { url, feed }. */
export async function origins(dir) {
  return (await load(absolute('dir', dir))).origins
}

/** Cooks one example from the checkout and publishes it, even if no current shell can run it. */
export async function offer(root, dir, example = 'source') {
  checkNode()
  root = absolute('root', root)
  dir = absolute('dir', dir)
  await load(dir)
  return exclusively(dir, async () => {
    const { files, shaders, capabilities } = await cook(root, join(dir, 'cache'), example)
    // Both shells got the same shaders, and an update cannot carry new ones.
    for (const type of ['vert', 'frag']) {
      const installed = await readFile(join(dir, 'installed', 'web', 'shaders', `stage.${type}`))
      if (!installed.equals(shaders[type])) {
        throw new Error(`stage.${type} differs from the installed shells, and shaders cannot be updated over the air`)
      }
    }
    return result(await publish(join(dir, 'publisher'), files, { capabilities }))
  })
}

/** Signs a withdrawal that returns clients to the release at `sequence`. */
export async function rollback(dir, sequence) {
  checkNode()
  dir = absolute('dir', dir)
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('sequence must be a positive whole number')
  await load(dir)
  return result(await withdraw(join(dir, 'publisher'), sequence))
}

/** Describes the served head against the release signed before it. */
export async function inspect(dir) {
  dir = absolute('dir', dir)
  const { key, served } = await load(dir)
  const { sequence } = served.manifest
  const recorded = await readRelease(dir, sequence, key)
  if (Buffer.compare(recorded.head, served.head)) {
    throw new Error(`publisher/public/head.json does not match history/${sequence}.json`)
  }
  const previous = sequence > 1 ? (await readRelease(dir, sequence - 1, key)).manifest : null
  return result({ manifest: served.manifest, previous })
}

const result = ({ manifest, previous }) => ({ manifest, previous, report: changeReport(previous, manifest) })

async function create(root, dir, options) {
  await mkdir(dirname(dir), { recursive: true })
  const stage = await mkdtemp(join(dirname(dir), `.${basename(dir)}-`))
  try {
    await fill(root, stage, options)
    // This never replaces a directory with anything in it. If another process finished first,
    // its project stays and this one goes.
    await rename(stage, dir).catch(error => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

// The slow steps come before the keys, so an interrupted build rarely leaves any behind.
async function fill(root, stage, { interval, feedPort, port }) {
  const chosen = await chooseOrigins(port, feedPort)
  const { files, shaders, capabilities } = await cook(root, join(stage, 'cache'), 'source')
  await dropWorkspaces(join(stage, 'cache', 'objects'))
  const host = join(stage, 'host')
  await run(join(root, 'tools', 'build-ota-host'), [host], { maxBuffer: Infinity }).catch(cause => {
    throw new Error(`Could not build the native host: ${cause.message.trim()}`, { cause })
  })

  const publisher = join(stage, 'publisher')
  const key = await initPublisher(publisher)
  const { manifest, head } = await publish(publisher, files, { expires: Date.now() + BASE_LIFE, capabilities })
  await assemble({
    root, dir: join(stage, 'installed'), base: { manifest, head, files }, key, shaders, feed: chosen.feed, interval, host,
  })
  await rm(host)
  await mkdir(join(stage, 'data'), { mode: 0o700 })
  await writeFile(join(stage, 'origins.json'), JSON.stringify(chosen) + '\n')
}

// Finished objects are named by content and work anywhere. The compiler's own workspaces have
// hidden names and may remember the path they were made in.
async function dropWorkspaces(objects) {
  for (const name of await readdir(objects)) {
    if (name.startsWith('.')) await rm(join(objects, name), { recursive: true })
  }
}

// Holds both ports at once, so they are free and differ.
async function chooseOrigins(port, feedPort) {
  const held = []
  const hold = async wanted => {
    const server = createServer()
    held.push(server)
    server.listen(wanted, HOST)
    try {
      await once(server, 'listening')
    } catch (cause) {
      throw new Error(`Could not use port ${wanted} on ${HOST}: ${cause.message}`, { cause })
    }
    return origin(server.address().port)
  }
  try {
    // A requested port goes first, or the system could pick it for the other origin.
    if (feedPort) {
      const feed = await hold(feedPort)
      return { url: await hold(port), feed }
    }
    return { url: await hold(port), feed: await hold(feedPort) }
  } finally {
    await Promise.all(held.map(server => new Promise(done => server.close(done))))
  }
}

// Everything the feed and both shells must agree on. The shells check their own files at boot.
async function load(dir) {
  const origins = checkOrigins(await readJSON(dir, 'origins.json').catch(cause => {
    if (cause.code !== 'ENOENT' && cause.code !== 'ENOTDIR') throw cause
    throw new Error(`${dir} is not an update project, because it has no origins.json`, { cause })
  }))
  const key = new Uint8Array(await readFile(join(dir, 'publisher', 'public.key')))
  const expected = {
    key: Buffer.from(key).toString('hex'),
    feed: origins.feed,
    baseHash: await sha256((await readRelease(dir, 1, key)).head),
  }
  for (const shell of ['native', 'web']) {
    const name = join('installed', shell, 'config.json')
    const config = await readJSON(dir, name)
    expected.interval ??= config?.interval // The first shell says, and the other must agree.
    for (const [field, value] of Object.entries(expected)) {
      if (config?.[field] === value) continue
      throw new Error(`${name}: ${field} is ${JSON.stringify(config?.[field])}, expected ${JSON.stringify(value)}`)
    }
  }
  const served = await current(join(dir, 'publisher'))
  if (!served) throw new Error('publisher/public/head.json is missing')
  return { origins, key, served, interval: expected.interval }
}

function checkOrigins(value) {
  const { url, feed } = value ?? {}
  const valid = text => typeof text === 'string' && /^http:\/\/127\.0\.0\.1:[1-9]\d*$/.test(text) &&
    URL.canParse(text) && new URL(text).origin === text
  if (!valid(url) || !valid(feed) || url === feed || Object.keys(value).length !== 2) {
    throw new Error(`origins.json must hold two different origins like ${origin(61923)}, as url and feed`)
  }
  return { url, feed }
}

async function readRelease(dir, sequence, key) {
  const name = `history/${sequence}.json`
  const head = new Uint8Array(await readFile(join(dir, 'publisher', name)))
  let manifest
  try {
    manifest = await verifyHead(head, key)
  } catch (cause) {
    throw new Error(`${name}: ${cause.message}`, { cause })
  }
  if (manifest.sequence !== sequence) throw new Error(`${name} holds sequence ${manifest.sequence}`)
  return { manifest, head }
}

async function readJSON(dir, name) {
  const text = await readFile(join(dir, name), 'utf8')
  try {
    return JSON.parse(text)
  } catch (cause) {
    throw new Error(`${name} is not valid JSON`, { cause })
  }
}

// The compiler workspace in the cache has one writer. The system drops this lock if its process
// dies. A second writer is refused at once, because waiting for SQLite would block this process.
async function exclusively(dir, work) {
  const lock = new DatabaseSync(join(dir, 'lock.db'))
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch (cause) {
      if (cause.errcode !== SQLITE_BUSY) throw cause
      throw new Error(`${dir} is preparing another offer, try again when that finishes`, { cause })
    }
    return await work()
  } finally {
    lock.close()
  }
}

function checkNode() {
  const { node } = process.versions
  const [major, minor] = node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 16)) throw new Error(`The update demo needs Node 22.16 or later, this is ${node}`)
}

function checkOptions({ interval, feedPort, port }) {
  if (interval !== undefined && !(Number.isSafeInteger(interval) && interval >= 1 && interval <= MAX_INTERVAL)) {
    throw new Error(`interval must be from 1 to ${MAX_INTERVAL} ms`)
  }
  for (const [name, value] of Object.entries({ feedPort, port })) {
    if (value !== 0 && !(Number.isSafeInteger(value) && value >= 1024 && value <= 65535)) {
      throw new Error(`${name} must be 0 or from 1024 to 65535`)
    }
  }
  if (port && port === feedPort) throw new Error('port and feedPort must differ')
}

function absolute(name, path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${name} must be an absolute path`)
  return resolve(path)
}

async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

const origin = port => `http://${HOST}:${port}`
