// Runs verified update bundles in the installed SDL window. It speaks the desktop lines of
// docs/preview-protocol.md through a private directory and never touches the network.

import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { IDLE } from '../../tools/preview/actions.mjs'
import { openDesktop } from '../../tools/preview/targets.mjs'
import { parseMaterial } from './manifest.mjs'

const EXTENSIONS = { game: 'wasm', lake: 'png', atlas: 'png' }
const STATE_WORDS = 32
const HELD_POINTER = 5
const CANCEL = 3
const TOKEN = 16 // hex characters
const STOP_MS = 3500 // after openDesktop's own SIGTERM
const PREFIX = 'rend-ota-'
const PRIVATE = /^rend-ota-[0-9A-Za-z]{6}$/ // as mkdtemp completes the prefix
const GENERATED = /^(?:[0-9a-f]{16}\.(?:wasm|png|vert|frag)(?:\.part)?|[0-9]+\.png)$/ // the last is a capture

const isWord = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
const sameState = (a, b) => a.every((word, i) => word === b[i])
const matches = (frame, save) => frame.paused === save.paused && sameState(frame.state, save.state)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

/** Throws before anything is written or sent. */
function checkInstall(bundle, save) {
  if (!/^[0-9a-f]{16}$/.test(bundle.revision)) throw new Error('Invalid bundle revision.')
  const { sequence } = bundle.manifest
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid release sequence.')
  for (const role of [...Object.keys(EXTENSIONS), 'material']) {
    const bytes = bundle.files[role]
    if (!(bytes instanceof Uint8Array)) throw new Error(`The bundle has no ${role} bytes.`)
    if (hash(bytes) !== bundle.manifest.files[role].sha256) throw new Error(`The ${role} bytes do not match the manifest.`)
  }
  if (save === null) return
  const valid = Array.isArray(save?.state) && save.state.length === STATE_WORDS &&
    Array.from(save.state).every(isWord) && typeof save.paused === 'boolean'
  if (!valid) throw new Error('Invalid save.')
}

/** The host caches files by name, so each distinct content gets a name of its own, not a cut hash. */
function createStore(dir) {
  const names = new Map() // full SHA-256 and extension to file name
  let serial = 0
  return {
    async put(bytes, extension, digest = hash(bytes)) {
      const key = digest + '.' + extension
      if (!names.has(key)) {
        const name = (++serial).toString(16).padStart(TOKEN, '0') + '.' + extension
        const draft = join(dir, name + '.part')
        await writeFile(draft, bytes, { flag: 'wx', mode: 0o600 })
        await rename(draft, join(dir, name))
        names.set(key, name)
      }
      return names.get(key)
    },

    /** Also removes drafts and captures. A file that stays behind costs only space. */
    async sweep(keep) {
      for (const [key, name] of names) if (!keep.includes(name)) names.delete(key)
      try {
        for (const name of await readdir(dir)) {
          if (!keep.includes(name)) await rm(join(dir, name), { force: true })
        }
      } catch (error) {
        console.error('Could not remove old game files. ' + error.message)
      }
    },
  }
}

/**
 * Removes what killed shells left in `data`/windows and returns that path, for use as `temp`.
 * Call it only while holding the store lock of `data`, which proves that no other shell uses it.
 */
export async function reclaimWindows(data) {
  const parent = join(resolve(data), 'windows')
  await mkdir(parent, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  if (!(await lstat(parent)).isDirectory()) throw new Error(`${parent} must be a directory, not a file or a link.`)
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (entry.isDirectory() && PRIVATE.test(entry.name)) await reclaim(join(parent, entry.name))
  }
  return parent
}

/** Deletes only files that a window's directory can hold. Anything else stays, and so does the directory. */
async function reclaim(dir) {
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && GENERATED.test(entry.name)) await unlink(join(dir, entry.name))
    }
    await rmdir(dir)
  } catch (error) {
    console.error('Could not remove an abandoned window directory. ' + error.message)
  }
}

/** Starts the window. `opened` settles once it is ready, `exited` gives the reason it ended. */
function startWindow(binary, dir, onExit) {
  const app = { child: null, target: null, reason: null, expected: false, stuck: false, playable: false }
  const opening = openDesktop(binary, dir, true, { onSpawn(child) { app.child = child } })
  app.exited = new Promise(done => {
    if (!app.child?.pid) return done()
    app.child.once('exit', (code, signal) => {
      app.reason = code === 0 ? 'The game window closed.' : `The game window stopped (${signal ?? 'exit ' + code}).`
      if (!app.expected) onExit(app.reason, code === 0)
      done()
    })
  })
  app.opened = opening.then(target => { app.target = target })
  return app
}

/** SDL turns SIGTERM into an event that a stuck game never reads, so SIGKILL has the last word. */
async function ended(app) {
  const timer = setTimeout(() => app.child?.kill('SIGKILL'), STOP_MS)
  await app.exited
  clearTimeout(timer)
}

/**
 * Opens the window. `binary` is the installed executable, `vert` and `frag` are its own shaders,
 * and `temp` may name the parent of the private directory.
 *
 * `onInput(frame)` reports device input. `onClose(reason)` reports that the player closed the window
 * or that it crashed in play. A crash between hold and release fails the current or next request
 * instead, and install() then opens a new window.
 */
export async function nativeHost({ binary, temp = tmpdir(), vert, frag, paused = false, onInput, onClose }) {
  if (typeof binary !== 'string' || !isAbsolute(binary)) throw new Error('The game executable needs an absolute path.')
  if (!(vert instanceof Uint8Array && frag instanceof Uint8Array)) throw new Error('The built-in shaders are missing.')
  const dir = await mkdtemp(join(resolve(temp), PREFIX))
  const erase = () => rmSync(dir, { recursive: true, force: true })
  process.once('exit', erase)

  const store = createStore(dir)
  const shaders = []
  let app = null
  let quit = null // the reason, once the player has closed the window
  let closing = null
  let held = true // from the start of an update until release() succeeds
  let active = [] // files of the loaded revision
  let sequence // its signed release number, which the title shows once the game is let go
  let released = [] // files of the last released revision, kept for a rollback
  let queue = Promise.resolve()

  function enqueue(job) {
    const result = queue.then(job)
    queue = result.catch(() => {})
    return result
  }

  const sweep = () => store.sweep([...shaders, ...active, ...released])

  function checkOpen() {
    if (closing) throw new Error('The game host is closed.')
    if (quit) throw new Error(quit)
  }

  async function launch() {
    checkOpen()
    const next = app = startWindow(binary, dir, (reason, byPlayer) => {
      if (byPlayer) quit = reason
      if (byPlayer || !held) onClose?.(reason)
    })
    try {
      await next.opened
    } catch (error) {
      await ended(next)
      checkOpen()
      throw new Error('Could not open the game window. ' + error.message, { cause: error })
    }
    next.target.onFrame = (frame, _call, inputs) => {
      // Null marks a reply. Input before the first restore belongs to no save.
      if (inputs !== null && next.playable) onInput?.(frame)
    }
  }

  async function request(type, body) {
    checkOpen()
    const { target, reason } = app
    if (reason || !target) throw new Error(reason ?? 'The game window is not open.')
    try {
      const frame = await target.request(type, body)
      app.stuck = false
      return frame
    } catch (error) {
      if (target.closed) {
        await ended(app)
        checkOpen()
        throw new Error(app.reason, { cause: error })
      }
      // Asking a stuck game again would only repeat the wait.
      app.stuck = /took too long/.test(error.message)
      throw error
    }
  }

  async function restore(revision, save) {
    const frame = await request('restore', { revision, state: save.state, paused: save.paused })
    if (!matches(frame, save)) throw new Error('The game did not restore the exact save.')
    return frame
  }

  const letGo = () => request('hold', { held: false, sequence })

  /** A load carries the running state over, so that must be the save already, or nothing at all. */
  async function prepare(save) {
    const { target, reason, stuck } = app
    if (target && !target.closed && !stuck && !target.latest) return
    if (save && !reason && !stuck) {
      try {
        const frame = await request('hold', { held: true })
        if (!matches(frame, save)) await restore(frame.revision, save)
        return
      } catch {
        checkOpen()
      }
    }
    // The old process hangs, has crashed or cannot get back to the save.
    app.expected = true
    app.child?.kill('SIGKILL')
    await app.exited
    await launch()
  }

  async function install(bundle, save) {
    checkOpen()
    checkInstall(bundle, save)
    const { files, revision } = bundle
    const { water, glow, exposure, hue } = parseMaterial(files.material)
    try {
      const names = {}
      for (const [role, extension] of Object.entries(EXTENSIONS)) {
        names[role] = await store.put(files[role], extension, bundle.manifest.files[role].sha256)
      }
      // LOAD preserves the hold and checks every word of the checkpoint. In the common case
      // that frame is already the first proof. The updater still asks for an independent render.
      const carry = held && save && app.playable && !app.reason && !app.stuck &&
        !app.target.closed && matches(app.target.latest, save)
      held = true
      if (!carry) await prepare(save)
      const [game, lake, atlas, vertex, fragment] = [names.game, names.lake, names.atlas, ...shaders]
        .map(name => name.slice(0, TOKEN))
      const loaded = await request('load', {
        revision, game, lake, atlas, vert: vertex, frag: fragment, material: [water, glow, exposure, hue],
      })
      active = Object.values(names)
      sequence = bundle.manifest.sequence
      if (carry) {
        if (!matches(loaded, save)) throw new Error('The game did not restore the exact save.')
        return loaded
      }
      // The first load has no barrier. Restoring its own frame drops any input from before the hold.
      await request('hold', { held: true })
      const frame = await restore(revision, save ?? { state: loaded.state, paused })
      app.playable = true
      return frame
    } finally {
      await sweep()
    }
  }

  async function hold() {
    const already = held
    try {
      let frame = await request('hold', { held: true })
      // The barrier ignores the finger that would end this press, and no save may contain one.
      const pointer = frame.state[HELD_POINTER]
      if (pointer) frame = await request('call', { ...IDLE, op: CANCEL, pointer })
      held = true
      return frame
    } catch (error) {
      if (!already) await letGo().catch(() => {}) // Never leave a game frozen.
      throw error
    }
  }

  async function release() {
    const frame = await letGo()
    held = false
    released = active
    await sweep()
    return frame
  }

  async function call(message) {
    // Only these fields, as whole numbers, so a request cannot add a line or change its own id.
    const body = {}
    for (const field of Object.keys(IDLE)) {
      if (!isWord(message[field])) throw new Error(`Invalid ${field}.`)
      body[field] = message[field]
    }
    if (!body.capture) return request('call', body)
    try {
      const frame = await request('call', body)
      const png = await readFile(join(dir, frame.id + '.png'))
      return { ...frame, png: 'data:image/png;base64,' + png.toString('base64') }
    } finally {
      await sweep()
    }
  }

  function close() {
    closing ??= (async () => {
      if (app) {
        app.expected = true
        if (app.target && !app.stuck) app.target.close('closed')
        else app.child?.kill('SIGKILL')
        await ended(app)
      }
      await queue
      await rm(dir, { recursive: true, force: true })
      process.off('exit', erase)
    })()
    return closing
  }

  try {
    shaders.push(await store.put(vert, 'vert'), await store.put(frag, 'frag'))
    await launch()
  } catch (error) {
    await close()
    throw error
  }
  return {
    hold: () => enqueue(hold),
    install: (bundle, save) => enqueue(() => install(bundle, save)),
    release: () => enqueue(release),
    call: message => enqueue(() => call(message)),
    close,
  }
}
