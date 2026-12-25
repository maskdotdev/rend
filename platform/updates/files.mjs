// Keeps installed updates in one private directory: state.json, one file per
// object named by its hash, and an empty lock file.
import { constants } from 'node:fs'
import { mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { STATE, checkSize, createStore, isHash } from './store.mjs'

const SQLITE_BUSY = 5
const TEMPORARY = '.tmp'
// Never follow a planted link or wait on a pipe.
const READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

export async function openFiles(path) {
  if (typeof path !== 'string' || !path) throw new TypeError('The update store needs a directory path.')
  const dir = resolve(path)
  const created = await mkdir(dir, { recursive: true, mode: 0o700 })
  const unlock = lock(dir)
  try {
    if (created) {
      for (let at = dir; at.length >= created.length; at = dirname(at)) await syncDirectory(dirname(at))
    }
    // Only a crash leaves these behind. The lock proves nobody is writing them.
    for (const name of await readdir(dir)) {
      if (isTemporary(name)) await unlink(join(dir, name))
    }
  } catch (error) {
    unlock()
    throw error
  }

  return createStore({
    async load(name, limit) {
      let file
      try { file = await open(join(dir, name), READ) }
      catch (error) {
        if (error.code === 'ENOENT') return null
        throw error
      }
      try { return await readAll(file, limit) }
      finally { await file.close() }
    },
    // A crash leaves either the old file or the new one, never a mixture.
    async save(name, bytes) {
      const temporary = join(dir, name + TEMPORARY)
      try {
        await writeSynced(temporary, bytes)
        await rename(temporary, join(dir, name))
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        throw error
      }
      await syncDirectory(dir)
    },
    async prune(isStale) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isFile() && isStale(entry.name)) await unlink(join(dir, entry.name))
      }
      await syncDirectory(dir)
    },
    close: unlock,
  })
}

// SQLite holds an operating system lock until close, and the system drops it if
// the process dies. Nothing is ever written. Do not open this file by other
// means: closing any descriptor for it would release the lock in this process.
function lock(dir) {
  const file = join(dir, 'lock')
  let database
  try {
    database = new DatabaseSync(file)
    // The default journal would be a second file, left behind by a crash.
    database.exec('PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE')
  } catch (cause) {
    database?.close()
    if ((cause.errcode & 255) === SQLITE_BUSY) {
      throw new Error(`The update store ${dir} is already open.`, { cause })
    }
    throw new Error(`Could not lock ${file}. ${cause.message}`, { cause })
  }
  return () => database.close()
}

function isTemporary(name) {
  if (!name.endsWith(TEMPORARY)) return false
  const target = name.slice(0, -TEMPORARY.length)
  return target === STATE || isHash(target)
}

async function readAll(file, limit) {
  const info = await file.stat()
  if (!info.isFile()) throw new Error('It is not a regular file.')
  checkSize('The file', info.size, limit)
  const bytes = new Uint8Array(info.size)
  for (let at = 0; at < bytes.length;) {
    const { bytesRead } = await file.read(bytes, at, bytes.length - at, at)
    if (!bytesRead) throw new Error('The file shrank while it was being read.')
    at += bytesRead
  }
  return bytes
}

async function writeSynced(path, bytes) {
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally { await file.close() }
}

// Makes a new, renamed or removed name survive power loss.
export async function syncDirectory(path) {
  const directory = await open(path, 'r')
  try { await directory.sync() }
  finally { await directory.close() }
}
