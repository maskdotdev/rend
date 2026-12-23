// Signs and records internal Wispwake updates in a private directory. Only `public/` may be
// served. The keys are local and disposable, and nothing here is a production release path.
//
//   private.pem, public.key   the Ed25519 pair, made once and never replaced
//   history/<sequence>.json   every signed head, starting at 1 without gaps
//   public/objects/<sha256>   content, written before any head that names it
//   public/head.json          the served head, always replaced last
//   lock.db, draft            the writer's lock and its unfinished file
//
// A sequence is spent once its history file exists. If the process dies before the head
// moves, the next publication takes the following sequence.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MAX_HEAD, ROLES, parseMaterial, sha256, verifyFile, verifyHead } from '../../platform/updates/manifest.mjs'

const WEEK = 7 * 24 * 60 * 60 * 1000
const KEY_BYTES = 32
const MAX_PEM = 1024
const SQLITE_BUSY = 5
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants

/** Creates the directory and its key pair, and returns the raw public key to pin in a shell. */
export async function initPublisher(directory) {
  const root = resolve(directory)
  await mkdir(dirname(root), { recursive: true })
  try {
    await mkdir(root, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error(`${root} already exists, and its keys are never replaced`, { cause: error })
  }
  await mkdir(join(root, 'history'), { mode: 0o700 })
  await mkdir(join(root, 'public', 'objects'), { recursive: true, mode: 0o700 })
  const { privateKey } = generateKeyPairSync('ed25519')
  const key = rawPublicKey(privateKey)
  await place(root, 'private.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }))
  await place(root, 'public.key', key) // Last, so its presence means that the setup finished.
  await syncDirectory(join(root, 'public'))
  await syncDirectory(dirname(root))
  return key
}

/** Signs `files`, a map of each role to its bytes, as the next update. */
export async function publish(directory, files, {
  expires = Date.now() + WEEK, capabilities = ['material', 'sprites', 'wasm'], shell = { min: 1, max: 2 },
  save = 1, protocol = 1, abi = 2,
} = {}) {
  const contents = copyFiles(files)
  const descriptors = {}
  for (const role of ROLES) {
    const bytes = contents[role]
    descriptors[role] = { sha256: await sha256(bytes), size: bytes.length }
    await verifyFile(role, descriptors[role], bytes)
  }
  parseMaterial(contents.material)
  const release = {
    format: 1, title: 'wispwake', channel: 'internal', sequence: 0, expires, action: 'update',
    shell: { min: shell.min, max: shell.max }, abi, protocol, save, capabilities, files: descriptors,
  }
  return exclusively(directory, async root => {
    const state = await load(root)
    return commit(root, state, release, async () => {
      for (const role of ROLES) {
        const name = join('public', 'objects', descriptors[role].sha256)
        if (!await holds(root, name, contents[role])) await place(root, name, contents[role])
      }
      // A writer that died after a rename may have left an object whose folder was never synced.
      await syncDirectory(join(root, 'public', 'objects'))
    })
  })
}

/** Returns clients to the content and constraints of an earlier `sequence`, under a newer one. */
export async function withdraw(directory, sequence, { expires = Date.now() + WEEK } = {}) {
  return exclusively(directory, async root => {
    const state = await load(root)
    const served = state.served?.manifest.sequence ?? 0
    const target = state.history[sequence - 1]
    if (!target || sequence >= served) {
      throw new Error(`cannot withdraw to ${sequence}, expected a signed sequence before the served head ${served}`)
    }
    for (const role of ROLES) {
      const descriptor = target.manifest.files[role]
      const name = join('public', 'objects', descriptor.sha256)
      await explain(name, async () => verifyFile(role, descriptor, await read(root, name, descriptor.size)))
    }
    return commit(root, state, { ...target.manifest, expires, action: 'withdraw' })
  })
}

/** The served head, checked against the public key, or null before the first publication. */
export async function current(directory) {
  const root = resolve(directory)
  await checkLayout(root)
  return readHead(root, await read(root, 'public.key', KEY_BYTES))
}

// The signed head is verified the way a client does before anything is written.
async function commit(root, { key, privateKey, history, served }, release, writeObjects = async () => {}) {
  const sequence = history.length + 1
  const payload = Buffer.from(JSON.stringify({ ...release, sequence }))
  const head = new Uint8Array(Buffer.from(JSON.stringify({
    payload: payload.toString('base64url'), signature: sign(null, payload, privateKey).toString('base64url'),
  })))
  const manifest = await verifyHead(head, key)
  await writeObjects()
  await place(root, join('history', `${sequence}.json`), head)
  await place(root, join('public', 'head.json'), head)
  return { manifest, head, previous: served?.manifest ?? null }
}

// Reads and verifies everything that decides the next sequence. Any damage stops the writer.
async function load(root) {
  const key = await read(root, 'public.key', KEY_BYTES)
  const privateKey = createPrivateKey(Buffer.from(await read(root, 'private.pem', MAX_PEM)))
  if (!same(rawPublicKey(privateKey), key)) throw new Error('private.pem and public.key are not a pair')

  const names = new Set(await readdir(join(root, 'history')))
  const history = []
  for (let sequence = 1; sequence <= names.size; sequence++) {
    const name = `${sequence}.json`
    if (!names.has(name)) throw new Error(`history/${name} is missing, or history holds an unexpected file`)
    history.push(await explain(`history/${name}`, async () => {
      const head = await read(root, join('history', name), MAX_HEAD)
      const manifest = await verifyHead(head, key)
      if (manifest.sequence !== sequence) throw new Error(`it holds sequence ${manifest.sequence}`)
      return { manifest, head }
    }))
  }
  const served = await readHead(root, key)
  if (served) {
    const { sequence } = served.manifest
    const recorded = history[sequence - 1]
    if (!recorded || !same(recorded.head, served.head)) {
      throw new Error(`public/head.json does not match history/${sequence}.json`)
    }
  }
  return { key, privateKey, history, served }
}

async function readHead(root, key) {
  return explain('public/head.json', async () => {
    let head
    try {
      head = await read(root, join('public', 'head.json'), MAX_HEAD)
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
    return { manifest: await verifyHead(head, key), head }
  })
}

// SQLite supplies the lock because the system releases it when its process dies. The
// database stays empty. A second writer is refused at once instead of waiting.
async function exclusively(directory, work) {
  const root = resolve(directory)
  await checkLayout(root)
  const lock = new DatabaseSync(join(root, 'lock.db'))
  try {
    try {
      lock.exec('BEGIN EXCLUSIVE')
    } catch (error) {
      if (error.errcode !== SQLITE_BUSY) throw error
      throw new Error(`${root} is being published to, try again when that finishes`, { cause: error })
    }
    return await work(root)
  } finally {
    lock.close()
  }
}

// A linked folder could move private files into the served one, or writes out of it.
async function checkLayout(root) {
  for (const name of ['', 'history', 'public', join('public', 'objects')]) {
    const path = join(root, name)
    const info = await lstat(path)
    if (!info.isDirectory()) throw new Error(`${path} is not a directory`)
  }
  const info = await lstat(join(root, 'public.key'))
  if (!info.isFile()) throw new Error(`${join(root, 'public.key')} is not a file`)
}

function copyFiles(files) {
  const unknown = Object.keys(files).find(role => !ROLES.includes(role))
  if (unknown !== undefined) throw new Error(`unknown file ${JSON.stringify(unknown)}, expected ${ROLES.join(', ')}`)
  return Object.fromEntries(ROLES.map(role => {
    if (!(files[role] instanceof Uint8Array)) throw new Error(`${role} must be a Uint8Array`)
    return [role, new Uint8Array(files[role])]
  }))
}

// Checks the open file, so it cannot be swapped in between. A pipe must not block the open.
async function read(root, name, limit) {
  const handle = await open(join(root, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`${name} is not a file`)
    if (info.size > limit) throw new Error(`${name} is ${info.size} bytes, expected at most ${limit}`)
    return new Uint8Array(await handle.readFile())
  } finally {
    await handle.close()
  }
}

// Whether a regular file already has exactly these bytes. One that is missing, linked or
// unreadable does not, so the caller replaces it, and that reports any lasting problem.
async function holds(root, name, bytes) {
  try {
    return same(await read(root, name, bytes.length), bytes)
  } catch {
    return false
  }
}

// Replaces a file whole and makes it durable. Drafts stay outside the served folder, and the
// lock leaves one writer, so a draft found here belongs to a process that died.
async function place(root, name, bytes) {
  const draft = join(root, 'draft')
  await rm(draft, { force: true })
  const handle = await open(draft, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(draft, join(root, name))
  await syncDirectory(dirname(join(root, name)))
}

async function syncDirectory(path) {
  const handle = await open(path, O_RDONLY)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function explain(name, work) {
  try {
    return await work()
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error })
  }
}

function rawPublicKey(privateKey) {
  return new Uint8Array(Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url'))
}

const same = (a, b) => Buffer.compare(a, b) === 0
