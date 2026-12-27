// Signs complete builds of a game and installs them on this computer. Opt-in, for developers.
// Nothing here is part of an exported game, and nothing is served or published.
//
//   publisher/private.pem, public.key   the Ed25519 pair, made once and never replaced
//   publisher/feed/                     every signed release and its files, named by hash
//   installed/<target>/                 the record and lock of one installation
//   installed/<target>/releases/        read-only builds, each named after its signed head
//
// A release holds the whole offline page or the whole signed app. It replaces nothing until `launch`
// has run that exact copy as a real client and returned what the client presented. Trials get a copy of
// the save in throwaway storage, so a bad release cannot touch the player's own.
import { execFile, spawn } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { decodePng } from '../lib/png.mjs'
import { openHead, sameHead } from '../../platform/updates/bundles.mjs'
import { openFiles, syncDirectory } from '../../platform/updates/files.mjs'
import { MAX_HEAD, checkKeys, checkPositive, sha256, verifySigned } from '../../platform/updates/manifest.mjs'
import { checkExpiry, checkSequence, encodeRecord, highestFrom, openRecord } from '../../platform/updates/record.mjs'
import { MAX_OBJECT, MAX_STATE, checkSize, isHash } from '../../platform/updates/store.mjs'

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)))
const run = promisify(execFile)

const FORMAT = 'rend-pixels-1' // the packet installer refuses this, and this file refuses its format
const ABI = 1
const CHANNEL = 'internal'
const WEEK = 7 * 24 * 60 * 60 * 1000
const MAX_FILES = 64
const CONTRACT = ['abi', 'id', 'title', 'width', 'height', 'save', 'keys', 'bindings', 'controls', 'capabilities']
const CONTROLS = ['primary', 'secondary', 'point', 'blur', 'confirm', 'left', 'right', 'up', 'down']
const FEATURES = ['art', 'audio', 'backdrop', 'demo', 'history', 'messages', 'pad', 'save', 'touch']
const NAME = /^[a-z][a-z0-9_]{0,47}$/
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_ .+-]*$/ // no hidden files and no way out of the folder

export const TARGETS = ['macos', 'web']

/// What an installation keeps for life. A release that differs needs a new installation.
export function contractOf(project) {
  const { id, title, width, height, keys, bindings, controls = {}, save } = project
  return {
    abi: ABI, id, title, width, height, save: save ? { mac: save.mac, web: save.web } : null, keys,
    bindings: Object.fromEntries(Object.entries(bindings).sort(([a], [b]) => (a < b ? -1 : 1))),
    controls: Object.fromEntries(CONTROLS.map(name => [name, controls[name] ?? 0])),
    // A typed game keeps a bot's notes there, which no player offers.
    capabilities: FEATURES.filter(name => project[name] && !(project.typed && name === 'history')),
  }
}

// Releases

const verifyRelease = (bytes, key) => verifySigned(bytes, key, checkRelease)

function checkRelease(release) {
  if (release.format !== FORMAT) throw new Error(`release format must be ${FORMAT}`)
  checkKeys('release', release, [
    'format', 'title', 'channel', 'sequence', 'expires', 'action', 'contract', 'targets',
  ])
  const { title, channel, action, contract, targets } = release
  if (typeof title !== 'string' || !NAME.test(title)) throw new Error('release title must be the name of a game')
  if (channel !== CHANNEL) throw new Error(`release channel must be ${CHANNEL}`)
  if (action !== 'update' && action !== 'withdraw') throw new Error('release action must be "update" or "withdraw"')
  for (const name of ['sequence', 'expires']) checkPositive(`release ${name}`, release[name])
  checkKeys('release contract', contract, CONTRACT)
  const names = Object.keys(targets ?? {})
  if (!names.length || names.some(name => !TARGETS.includes(name))) {
    throw new Error(`release targets must be among ${TARGETS.join(', ')}`)
  }
  for (const name of names) checkFiles(name, targets[name])
  return release
}

function checkFiles(target, files) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) {
    throw new Error(`${target} must have 1 to ${MAX_FILES} files`)
  }
  const seen = new Set()
  for (const file of files) {
    checkKeys(`${target} file`, file, ['path', 'size', 'sha256', 'executable'])
    const { path, size, sha256: hash, executable } = file
    if (typeof path !== 'string' || !path.split('/').every(part => SEGMENT.test(part))) {
      throw new Error(`${target} has an unsafe path ${JSON.stringify(path)}`)
    }
    if (seen.has(path.toLowerCase())) throw new Error(`${target} has two files at ${path}`)
    seen.add(path.toLowerCase()) // a Mac folder ignores case
    checkPositive(`${path} size`, size)
    checkSize(path, size, MAX_OBJECT)
    if (!isHash(hash) || typeof executable !== 'boolean') throw new Error(`${path} has an invalid description`)
  }
  const entry = entryOf(files)
  const whole = target === 'web' ? files.length === 1 && files[0].path === entry && entry.endsWith('.html')
    : entry.endsWith('.app') && files.every(({ path }) => path.startsWith(entry + '/'))
  if (!whole) throw new Error(`${target} must be one ${target === 'web' ? 'HTML file' : 'app bundle'}`)
}

const entryOf = files => files[0].path.split('/')[0]

async function checkBytes({ path, size, sha256: hash }, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== size) throw new Error(`${path} is missing or has the wrong size`)
  if (await sha256(bytes) !== hash) throw new Error(`${path} does not match its hash`)
  return bytes
}

/// Reads one page or app folder. Links and special files are refused.
async function collect(path, name = basename(path)) {
  const info = await lstat(path)
  if (info.isDirectory()) {
    const found = []
    for (const child of (await readdir(path)).sort()) found.push(...await collect(join(path, child), `${name}/${child}`))
    return found
  }
  if (!info.isFile()) throw new Error(`${name} is not a regular file`)
  checkSize(name, info.size, MAX_OBJECT)
  const bytes = new Uint8Array(await readFile(path))
  const file = { path: name, size: bytes.length, sha256: await sha256(bytes), executable: (info.mode & 0o100) !== 0 }
  return [{ file, bytes }]
}

/// Reads one regular file of a signed size and checks it, without reading more than that size.
async function readCopy(path, file) {
  const info = await lstat(path)
  if (!info.isFile() || info.size !== file.size) throw new Error(`${file.path} is not the signed file`)
  const bytes = new Uint8Array(file.size)
  const handle = await open(path)
  try {
    for (let at = 0; at < file.size;) {
      const { bytesRead } = await handle.read(bytes, at, file.size - at, at)
      if (!bytesRead) throw new Error(`${file.path} ended early`)
      at += bytesRead
    }
  } finally {
    await handle.close()
  }
  return checkBytes(file, bytes)
}

/// The app's own signature must hold and name an updater build of the same game. macOS keys preferences on
/// that id, so an exported app is refused and its player's save stays out of reach.
async function checkApp(path, { id }) {
  if (process.platform !== 'darwin') throw new Error('Mac apps can only be checked on a Mac')
  await run('/usr/bin/codesign', ['--verify', '--strict', '--deep', path])
  const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=2', path])
  const found = /^Identifier=(.*)$/m.exec(stderr)?.[1]
  if (found !== id + '.updates') throw new Error(`the app is signed as ${found}, expected ${id}.updates`)
  if (!/^Format=app bundle with Mach-O thin \(arm64\)$/m.test(stderr)) throw new Error('the app is not built for arm64')
}

// Publisher

/// Makes the key pair and returns the raw public key to pin in an installation.
export async function create(dir) {
  dir = resolve(dir)
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 }).catch(cause => {
    throw cause.code === 'EEXIST' ? new Error(`${dir} already exists, and its keys are never replaced`, { cause }) : cause
  })
  const { privateKey } = generateKeyPairSync('ed25519')
  const key = rawPublicKey(privateKey)
  const keep = { flag: 'wx', mode: 0o600, flush: true }
  await writeFile(join(dir, 'private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), keep)
  await writeFile(join(dir, 'public.key'), key, keep)
  await syncDirectory(dir)
  await syncDirectory(dirname(dir))
  return key
}

export const readKey = async dir => new Uint8Array(await readFile(join(dir, 'public.key')))

const rawPublicKey = privateKey =>
  new Uint8Array(Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url'))

/// Signs finished builds as the next release. `outputs` maps targets to an HTML file or an app.
export async function sign(dir, project, outputs, { expires = Date.now() + WEEK } = {}) {
  const contract = contractOf(project)
  const targets = {}
  const objects = new Map()
  for (const target of TARGETS) {
    if (!outputs[target]) continue
    if (target === 'macos') await checkApp(outputs[target], contract)
    const found = await collect(resolve(outputs[target]))
    targets[target] = found.map(({ file }) => file)
    for (const { file, bytes } of found) objects.set(file.sha256, bytes)
  }
  return append(dir, project.name, async () => ({ release: { expires, action: 'update', contract, targets }, objects }))
}

/// Signs the files of an earlier release again under a new sequence. Clients never go back to the
/// releases in between, even to recover.
export async function withdraw(dir, name, sequence, { expires = Date.now() + WEEK } = {}) {
  return append(dir, name, async ({ length, at, store }) => {
    if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence >= length) {
      throw new Error(`cannot roll back to ${sequence}, expected a sequence before ${length}`)
    }
    const { contract, targets } = (await at(sequence)).manifest
    for (const file of Object.values(targets).flat()) await checkBytes(file, await store.get(file.sha256))
    return { release: { expires, action: 'withdraw', contract, targets } }
  })
}

async function append(dir, title, make) {
  const key = await readKey(dir)
  const privateKey = createPrivateKey(await readFile(join(dir, 'private.pem')))
  if (Buffer.compare(rawPublicKey(privateKey), key)) throw new Error('private.pem and public.key are not a pair')
  const store = await openFiles(join(dir, 'feed'))
  try {
    const { releases } = await store.read() ?? { releases: [] }
    const at = async sequence => {
      const build = await openHead(await store.get(releases[sequence - 1]), key, verifyRelease)
      if (build.sequence !== sequence || build.manifest.title !== title) {
        throw new Error(`the feed holds ${build.manifest.title} ${build.sequence}, expected ${title} ${sequence}`)
      }
      return build
    }
    if (releases.length) await at(releases.length) // damage stops the writer before it spends a sequence
    const { release, objects = [] } = await make({ length: releases.length, at, store })
    const { expires, action, contract, targets } = release
    const payload = Buffer.from(JSON.stringify({
      format: FORMAT, title, channel: CHANNEL, sequence: releases.length + 1, expires, action, contract, targets,
    }))
    const head = new Uint8Array(Buffer.from(JSON.stringify({
      payload: payload.toString('base64url'), signature: signBytes(null, payload, privateKey).toString('base64url'),
    })))
    const build = await openHead(head, key, verifyRelease) // the way a client will
    for (const [hash, bytes] of objects) await store.put(hash, bytes)
    await store.put(build.digest, head)
    await store.commit({ releases: [...releases, build.digest] })
    return build
  } finally {
    await store.close()
  }
}

/// Reads the local feed without its lock, because files are replaced whole and clients verify them.
/// `httpSource` in platform/updates/fetch.mjs has the same two methods.
export function feedSource(dir) {
  const read = async (name, limit) => {
    const file = await open(join(dir, 'feed', name))
    try {
      checkSize(name, (await file.stat()).size, limit)
      return new Uint8Array(await file.readFile())
    } finally {
      await file.close()
    }
  }
  return {
    async head() {
      const { releases } = JSON.parse(new TextDecoder().decode(await read('state.json', MAX_STATE)))
      const latest = releases?.at(-1)
      if (!isHash(latest)) throw new Error('the feed is damaged')
      return read(latest, MAX_HEAD)
    },
    object: (hash, size) => read(hash, size),
  }
}

// Installation

/// Opens one installation and locks it. `contract` comes from the project and applies until the first
/// release is installed. After that the installed release decides.
///
/// `launch({ target, path, revision, sequence, contract, save })` must run the client at `path` in
/// throwaway storage that holds `save`, and return `{ path, presented, save }`. `presented` is the
/// SHA-256 of pixels the running client put on its own surface, and `save` is what it stores then. It must
/// throw if the client fails or shows nothing. An error with `unseen` set means that this computer had no
/// visible screen, which is not held against the release. Building again, or simulating the module, proves nothing.
/// `launch` must not call back into the installation.
export async function openInstallation({ dir, key, name, target, contract, now = Date.now }) {
  if (!TARGETS.includes(target)) throw new Error(`unknown target ${target}`)
  dir = resolve(dir)
  const store = await openFiles(dir)
  const releases = join(dir, 'releases')
  let state = null
  let dirty = false // even an identical save must retry a failed commit
  let last = Promise.resolve()

  // Overlapping calls take turns, so a save waits for a trial and then goes to whichever game won.
  const serial = work => (...args) => {
    const result = last.then(() => work(...args))
    last = result.catch(() => {})
    return result
  }
  /// Memory moves first. A failed write may still have reached the disk, and the next one must not
  /// lower the highest sequence again.
  const persist = async next => {
    state = next
    dirty = true
    await store.commit(encodeRecord(next))
    dirty = false
  }
  const folder = ({ revision }) => join(releases, revision)
  const status = () => ({
    sequence: state?.active.build.sequence ?? null, highWater: state?.highest.sequence ?? null,
    revision: state?.active.build.revision ?? null, save: state?.active.save ?? null,
  })
  const result = (outcome, details) => ({ outcome, ...status(), ...details })

  /// Keeps what the record can return to, and whatever old client still runs until the next update.
  async function tidy() {
    const keep = state ? [state.active, state.previous].filter(Boolean).map(({ build }) => build.revision) : []
    for (const child of await readdir(releases)) {
      if (!keep.includes(child)) await rm(join(releases, child), { recursive: true, force: true })
    }
  }

  function checkContract({ manifest }) {
    if (manifest.title !== name) throw new Error(`the release is for ${manifest.title}, this is ${name}`)
    const expected = state?.active.build.manifest.contract ?? contract
    const text = value => JSON.stringify(value)
    const changed = CONTRACT.filter(field => text(manifest.contract[field]) !== text(expected[field]))
    if (changed.length) throw new Error(`the release changes ${changed.join(', ')}, which needs a new installation`)
    if (!manifest.targets[target]) throw new Error(`the release has no ${target} build`)
  }

  /// Returns the path to run once the page or app holds exactly the signed files.
  async function verify(build) {
    const files = build.manifest.targets[target]
    const entry = entryOf(files)
    const path = join(folder(build), entry)
    const found = (await collect(path)).map(({ file }) => file)
    if (JSON.stringify(found) !== JSON.stringify(files)) throw new Error(`release ${build.sequence} is damaged on disk`)
    if (target === 'macos') await checkApp(path, build.manifest.contract)
    return path
  }

  /// Returns a reader that copies files this installation already holds and downloads the rest. A copy must
  /// pass the same check as a download, so one that was damaged on disk is downloaded again.
  function reader(source) {
    const held = new Map()
    for (const { build } of [state?.previous, state?.active].filter(Boolean)) {
      for (const file of build.manifest.targets[target]) held.set(file.sha256, join(folder(build), file.path))
    }
    return async file => {
      const path = held.get(file.sha256)
      const copy = path && await readCopy(path, file).catch(() => null)
      return copy || checkBytes(file, await source.object(file.sha256, file.size))
    }
  }

  async function stage(build, source) {
    if (await verify(build).catch(() => null)) return
    const read = reader(source)
    await rm(folder(build), { recursive: true, force: true })
    const draft = await mkdtemp(join(releases, '.draft-'))
    try {
      const folders = new Set([draft])
      for (const file of build.manifest.targets[target]) {
        const bytes = await read(file)
        const path = join(draft, file.path)
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        await writeFile(path, bytes, { flag: 'wx', mode: file.executable ? 0o555 : 0o444, flush: true })
        for (let at = dirname(path); at !== draft; at = dirname(at)) folders.add(at)
      }
      for (const path of folders) await syncDirectory(path)
      await rename(draft, folder(build))
      await syncDirectory(releases)
    } finally {
      await rm(draft, { recursive: true, force: true })
    }
    await verify(build)
  }

  /// Runs a client from the installed copy, which must still be intact afterwards.
  async function present({ build, save }, launch) {
    const { sequence, revision, manifest } = build
    const path = await verify(build)
    const receipt = await launch({ target, path, revision, sequence, contract: manifest.contract, save })
    if (receipt?.path !== path) throw new Error('the receipt is not from the installed client')
    if (!isHash(receipt.presented)) throw new Error('the client did not confirm a presented frame')
    if (save !== null && receipt.save !== save) throw new Error('the client changed the save it was given')
    await verify(build)
    return { path, presented: receipt.presented }
  }

  /// Runs the installed game, or the one before it. No feed is needed.
  async function start(launch) {
    if (!state) throw new Error(`${name} is not installed yet`)
    const { highest, active, previous } = state
    const problems = []
    for (const build of [active.build, previous?.build].filter(Boolean)) {
      let receipt
      try {
        receipt = await present({ build, save: active.save }, launch)
      } catch (error) {
        if (error.unseen) throw error
        problems.push(`release ${build.sequence} did not start: ${error.message}`)
        continue
      }
      if (build === active.build) return result('started', receipt)
      await persist({ highest, active: { build, save: active.save }, previous: null })
      return result('recovered', { ...receipt, reason: problems.join('; ') })
    }
    throw new Error(problems.join('; '))
  }

  async function activate({ source, launch }) {
    const head = await source.head()
    const next = state && sameHead(head, state.active.build) ? state.active.build : await openHead(head, key, verifyRelease)
    checkContract(next)
    if (state) {
      checkSequence(next, state.highest)
      if (next.digest === state.active.build.digest) return result('current')
      if (next.digest === state.highest.digest && state.highest.status === 'failed') {
        return result('blocked', { reason: `release ${next.sequence} already failed on this device` })
      }
    }
    checkExpiry(next, now())
    if (state) await persist({ ...state, highest: highestFrom(next) })
    await tidy()
    await stage(next, source)
    checkExpiry(next, now())

    // The trial is on record first, so a crash comes back to the old release and never tries again.
    const old = state
    const record = async after => {
      try {
        await persist(after)
      } catch (error) {
        state = old
        if (old) await persist(old).catch(() => {}) // the failed write may have reached the disk
        throw error
      }
    }
    if (old) await record({ ...old, highest: highestFrom(next, 'trial') })
    const active = { build: next, save: old?.active.save ?? null }
    let receipt
    try {
      receipt = await present(active, launch)
    } catch (error) {
      if (!old) throw error // nothing was installed, so nothing is remembered
      await persist({ ...old, highest: highestFrom(next, error.unseen ? 'seen' : 'failed') })
      if (error.unseen) throw error
      return result('rolled-back', { reason: error.message })
    }
    const withdrawn = next.manifest.action === 'withdraw'
    await record({ highest: highestFrom(next), active, previous: withdrawn ? null : old?.active ?? null })
    return result(!old ? 'installed' : withdrawn ? 'withdrawn' : 'updated', receipt)
  }

  /// Keeps the player's latest profile, read from the running client.
  async function save(value) {
    if (!state) throw new Error(`${name} is not installed yet`)
    if (checkProfile(value) === state.active.save && !dirty) return
    await persist({ ...state, active: { ...state.active, save: value } })
  }

  try {
    await mkdir(releases, { recursive: true, mode: 0o700 })
    const stored = await store.read()
    if (stored) {
      const profile = { title: name, channel: CHANNEL }
      state = await openRecord(stored, key, profile, { verify: verifyRelease, readSave: checkProfile })
      if (state.highest.status === 'trial') await persist({ ...state, highest: highestFrom(state.highest, 'failed') })
    }
    await tidy()
  } catch (error) {
    await store.close()
    throw error
  }
  return { start: serial(start), activate: serial(activate), save: serial(save), status, close: () => last.then(store.close) }
}

/// A profile is the single word that `rend_profile` returns, or null before the first save.
function checkProfile(value) {
  if (value !== null && !(Number.isInteger(value) && value >= 0 && value <= 0xffffffff)) {
    throw new Error('the save must be one unsigned word')
  }
  return value
}

// Web client

/// Playwright is a developer's tool, found where the live tests look for it.
export async function openBrowser(name = 'chromium', options = {}) {
  let playwright
  try {
    const require = createRequire(import.meta.url)
    playwright = require(require.resolve('playwright', { paths: [join(root, '.rend/qa'), root] }))
  } catch (cause) {
    throw new Error(`Web activation runs a real browser. Install one with:
  npm install --prefix .rend/qa playwright
  .rend/qa/node_modules/.bin/playwright install ${name}`, { cause })
  }
  return playwright[name].launch(options)
}

/// Opens the installed page itself, offline, in a fresh browser profile that holds `save`. Its receipt
/// covers the canvas after half a second of drawing. The game needs no test hook for this.
export async function openPage(browser, { path, contract, save }, { patience = 15_000 } = {}) {
  const { width, height } = contract
  const slot = contract.save?.web
  const url = pathToFileURL(path).href
  const context = await browser.newContext({ viewport: { width, height } })
  const problems = []
  const check = () => { if (problems.length) throw new Error(problems.join('; ')) }
  try {
    await context.route(address => address.protocol !== 'file:', route => {
      problems.push(`the game asked for ${route.request().url()}`)
      return route.abort()
    })
    if (slot && save !== null) {
      await context.addInitScript(([slot, save]) => {
        if (localStorage.getItem(slot) === null) localStorage.setItem(slot, save)
      }, [slot, String(save)])
    }
    const page = await context.newPage()
    page.on('pageerror', error => problems.push(error.message))
    page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
    page.on('crash', () => problems.push('the page crashed'))
    await page.goto(url)
    let presented = null
    for (const end = Date.now() + patience; !presented; await sleep(50)) {
      check()
      if (Date.now() > end) throw new Error(`the game drew nothing within ${patience / 1000} seconds`)
      presented = await shownCanvas(page, 1)
    }
    presented = await shownCanvas(page, 30)
    check()
    if (!presented) throw new Error('the game stopped drawing')
    if (presented.width !== width || presented.height !== height) {
      throw new Error(`the game draws ${presented.width}x${presented.height}, expected ${width}x${height}`)
    }

    /// Also works after the player closes the window, through another page on the same storage. Once the
    /// whole browser has quit, the last save read stands.
    let last = save
    const readSave = async () => {
      if (!slot) return null
      const read = from => from.evaluate(slot => localStorage.getItem(slot), slot)
      let text
      try {
        text = await read(page).catch(async error => {
          if (!page.isClosed()) throw error
          const other = await context.newPage()
          await other.goto(url)
          return read(other)
        })
      } catch (error) {
        if (browser.isConnected()) throw error
        return last
      }
      if (text !== null && !/^\d{1,10}$/.test(text)) throw new Error('the stored save is not a profile')
      return last = checkProfile(text === null ? null : Number(text))
    }
    const hash = await sha256(Buffer.from(presented.pixels, 'base64'))
    return {
      readSave, close: () => context.close(), closed: () => page.isClosed() || !browser.isConnected(),
      receipt: { path: fileURLToPath(page.url()), presented: hash, save: await readSave() },
    }
  } catch (error) {
    await context.close()
    throw error
  }
}

/// A WebGL drawing buffer may be cleared as soon as the compositor takes the picture.
/// If the copy was flat, check what the browser actually shows. Never count an overlay,
/// a letterbox, or an error message as a picture, and never change a game's context options.
async function shownCanvas(page, frames) {
  const image = await page.evaluate(readCanvas, frames)
  if (!image || image.pixels) return image
  const { width, height, data } = decodePng(await page.screenshot())
  if (width !== image.width || height !== image.height || !await page.evaluate(alone)) return null
  const words = new Uint32Array(data.buffer, data.byteOffset, width * height)
  if (words.every(word => word === words[0])) return null
  return { width, height, pixels: data.toString('base64') }
}

function alone() {
  const canvas = document.querySelector('#app > canvas#game')
  if (!canvas) return false
  const rect = canvas.getBoundingClientRect()
  return rect.x === 0 && rect.y === 0 && rect.width === innerWidth && rect.height === innerHeight &&
    ![...document.body.querySelectorAll('*')].some(el => !el.contains(canvas) && el.getClientRects().length)
}

/// Runs in the page. Copies the canvas after some frames. Only the game can choose its context.
async function readCanvas(frames) {
  while (frames--) await new Promise(requestAnimationFrame)
  const canvas = document.querySelector('canvas')
  if (!canvas?.width || !canvas.height) return null
  const { width, height } = canvas
  const copy = new OffscreenCanvas(width, height).getContext('2d')
  copy.drawImage(canvas, 0, 0)
  const { data } = copy.getImageData(0, 0, width, height)
  const words = new Uint32Array(data.buffer)
  if (words.every(word => word === words[0])) return canvas.id === 'game' ? { width, height } : null
  let binary = ''
  for (let i = 0; i < data.length; i += 32768) binary += String.fromCharCode(...data.subarray(i, i + 32768))
  return { width, height, pixels: btoa(binary) }
}

/// A trial on the web. The page closes with its storage once it has presented.
export const trial = (browser, options) => async release => {
  const client = await openPage(browser, release, options)
  await client.close()
  return client.receipt
}

// Mac client

const UNSEEN = 75 // the exit status in platform/native/macos/pixel_trial.h

/// Runs the installed app itself, with its save in a private file instead of preferences. The app quits
/// after its receipt unless `keep` leaves it open for the player.
export async function openApp({ path, contract, save }, { keep = false, patience = 30_000 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rend-trial-'))
  const file = join(dir, 'receipt.json')
  const env = { ...process.env, REND_TRIAL_FILE: file }
  delete env.REND_TRIAL_SAVE
  delete env.REND_TRIAL_KEEP
  if (save !== null) env.REND_TRIAL_SAVE = String(save)
  if (keep) env.REND_TRIAL_KEEP = '1'
  const child = spawn(join(path, 'Contents/MacOS', contract.title), [], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let ended = null
  let log = ''
  child.stderr.setEncoding('utf8').on('data', text => { log = (log + text).slice(-16384) })
  const end = new Promise(done => {
    child.once('error', error => done(ended = { why: error.message }))
    child.once('close', (code, signal) => done(ended ??= { code, why: `the app ended with ${signal ?? `status ${code}`}` }))
  })
  const close = async () => {
    if (!ended) child.kill('SIGKILL') // every save is already in the file
    await end
    await rm(dir, { recursive: true, force: true })
  }
  const read = async () => JSON.parse(await readFile(file, 'utf8'))
  try {
    for (const limit = Date.now() + patience; keep ? !existsSync(file) : ended?.code !== 0; await sleep(50)) {
      if (ended) {
        const why = /^trial: (.*)$/m.exec(log)?.[1] ?? ended.why
        throw Object.assign(new Error(why), ended.code === UNSEEN && { unseen: true })
      }
      if (Date.now() > limit) throw new Error(`the app confirmed nothing within ${patience / 1000} seconds`)
    }
    const seen = await read()
    const same = await realpath(seen.path) === await realpath(path)
    return {
      close, closed: () => ended !== null, readSave: async () => checkProfile((await read()).save),
      receipt: { path: same ? path : seen.path, presented: seen.presented, save: checkProfile(seen.save) },
    }
  } catch (error) {
    await close()
    throw error
  }
}

/// A trial on the Mac, in a small window that takes no focus.
export async function trialApp(release) {
  const client = await openApp(release)
  await client.close()
  return client.receipt
}

/// Keeps a game open and follows its feed until the player closes it. `open` starts a client for the
/// player and `launch` runs a trial. The old client keeps running through every trial, and only a
/// confirmed release takes its place and its save.
export async function play(installation, { source, open, launch, note = () => {} }) {
  let client = null
  let problem = null
  const show = async release => {
    client = await open(release)
    return client.receipt
  }
  const keep = async () => installation.save(await client.readSave())
  note(await installation.start(show))
  try {
    while (!client.closed()) {
      await keep()
      try {
        const result = await installation.activate({ source, launch })
        if (!['current', 'blocked'].includes(result.outcome)) note(result)
        if (['updated', 'withdrawn'].includes(result.outcome)) {
          await keep()
          await client.close()
          note(await installation.start(show))
        }
        problem = null
      } catch (error) {
        if (error.message !== problem) note({ outcome: 'refused', reason: problem = error.message })
      }
      await sleep(500)
    }
    await keep()
  } finally {
    await client.close()
  }
}

// Commands

const HELP = `Usage  ./rend ota game COMMAND GAME [options]

Try signed updates of a game on this computer. Exported games never contain
any of this, and nothing here can publish to players or stores.

  create GAME        make a private key and an empty feed
  sign GAME          build this checkout and sign it as the next release
  activate GAME      try the latest release in a real client, then switch to it
  play GAME          open the installed game and follow the feed
  rollback GAME N    sign the files of release N again under a new sequence
  status GAME        show the installed and offered releases

  --targets LIST     what to sign, web (default), macos or web,macos
  --target NAME      the installation to use, web (default) or macos
  --browser NAME     chromium (default) or webkit, for web
  --dir DIR          project folder (default .rend/updates/GAME in this checkout)
  --json             print JSON, one object per line
  -h, --help         show this help

Each target is installed on its own, with a save that starts empty and never touches
the exported game's. A Mac trial needs an unlocked screen and opens a small window
for about a second. Mac releases are updater builds for this computer. Use
./rend export for a game to share.
`

class UsageError extends Error {}

const COMMANDS = {
  create: [], sign: ['targets'], activate: ['target', 'browser'], play: ['target', 'browser'], rollback: [], status: ['target'],
}

function parse(args) {
  let parsed
  try {
    const text = { type: 'string' }
    parsed = parseArgs({ args, allowPositionals: true, options: {
      targets: text, target: text, browser: text, dir: text, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (error) {
    throw new UsageError(error.message)
  }
  const { values, positionals: [command, name, ...rest] } = parsed
  if (values.help || command === 'help') return { help: true }
  if (!Object.hasOwn(COMMANDS, command ?? '')) throw new UsageError(`Choose a command from ${Object.keys(COMMANDS).join(', ')}`)
  const extra = Object.keys(values).find(option => !['dir', 'json', ...COMMANDS[command]].includes(option))
  if (extra) throw new UsageError(`${command} does not accept --${extra}`)
  if (!NAME.test(name ?? '')) throw new UsageError(`${command} needs the name of a game under examples/`)
  if (command === 'rollback' ? rest.length !== 1 || !/^[1-9]\d{0,14}$/.test(rest[0]) : rest.length) {
    throw new UsageError(command === 'rollback' ? 'rollback needs one sequence' : `Unexpected '${rest[0]}'`)
  }
  const targets = (values.targets ?? 'web').split(',')
  if (targets.some(target => !TARGETS.includes(target))) throw new UsageError(`Choose --targets from ${TARGETS.join(', ')}`)
  const { target = 'web', browser = 'chromium', dir, json = false } = values
  if (!TARGETS.includes(target)) throw new UsageError(`Choose --target from ${TARGETS.join(', ')}`)
  if (!['chromium', 'webkit'].includes(browser)) throw new UsageError('Choose --browser chromium or webkit')
  if (values.browser && target !== 'web') throw new UsageError('--browser is only for --target web')
  return { command, name, sequence: Number(rest[0]), targets, target, browser, json, dir: resolve(dir || join(root, '.rend/updates', name)) }
}

async function execute({ command, name, sequence, targets, target, browser: engine, dir }, print) {
  const publisher = join(dir, 'publisher')
  process.chdir(root) // projects are read relative to the checkout
  const { readGame } = await import('../export/project.mjs')
  const project = readGame(name)
  const contract = contractOf(project)
  const offer = ({ sequence, digest, manifest }) =>
    ({ sequence, action: manifest.action, targets: Object.keys(manifest.targets), expires: manifest.expires, digest })
  if (command === 'create') {
    await create(publisher)
    return print({ outcome: 'created', publisher })
  }
  if (!existsSync(join(publisher, 'public.key'))) throw new Error(`Start with ./rend ota game create ${name}`)
  if (command === 'sign') {
    const build = await import('./build.mjs')
    const outputs = {}
    if (targets.includes('web')) outputs.web = await build.web(project)
    if (targets.includes('macos')) outputs.macos = await build.native(project, { updates: true })
    return print({ outcome: 'signed', ...offer(await sign(publisher, project, outputs)) })
  }
  if (command === 'rollback') return print({ outcome: 'signed', ...offer(await withdraw(publisher, name, sequence)) })

  const key = await readKey(publisher)
  const source = feedSource(publisher)
  const installed = join(dir, 'installed', target)
  const connect = () => openInstallation({ dir: installed, key, name, target, contract })
  if (command === 'status') {
    const offered = existsSync(join(publisher, 'feed/state.json')) ? offer(await openHead(await source.head(), key, verifyRelease)) : null
    if (!existsSync(installed)) return print({ outcome: 'not installed', offered })
    const installation = await connect()
    const current = installation.status()
    await installation.close()
    return print({ outcome: current.sequence ? 'installed' : 'not installed', installed: current, offered })
  }
  const browsers = []
  try {
    let launch = trialApp
    let open = release => openApp(release, { keep: true })
    if (target === 'web') { // The browser comes first, because a missing one is no fault of the release.
      browsers.push(await openBrowser(engine))
      launch = trial(browsers[0])
      if (command === 'play') browsers.push(await openBrowser(engine, { headless: false }))
      open = release => openPage(browsers[1], release)
    }
    const installation = await connect()
    try {
      if (command === 'play') await play(installation, { source, open, launch, note: print })
      else {
        const result = await installation.activate({ source, launch })
        print(result)
        if (['rolled-back', 'blocked'].includes(result.outcome)) process.exitCode = 1
      }
    } finally {
      await installation.close()
    }
  } finally {
    await Promise.all(browsers.map(browser => browser.close()))
  }
}

export async function main(args) {
  const json = args.includes('--json')
  const print = value => {
    if (json) return process.stdout.write(JSON.stringify({ ok: true, ...value }) + '\n')
    const { outcome, ...rest } = value
    process.stdout.write([outcome, ...Object.entries(rest).filter(([, value]) => value !== null)
      .map(([name, value]) => `  ${name.padEnd(10)}  ${typeof value === 'object' ? JSON.stringify(value) : value}`)].join('\n') + '\n')
  }
  try {
    const options = parse(args)
    if (options.help) return process.stdout.write(HELP)
    await execute(options, print)
  } catch (error) {
    process.exitCode = error instanceof UsageError ? 2 : 1
    if (json) return process.stdout.write(JSON.stringify({ ok: false, error: error.message }) + '\n')
    process.stderr.write(`rend: ${error.message}\n${error instanceof UsageError ? 'Run ./rend ota game help for usage.\n' : ''}`)
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2))
