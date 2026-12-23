// Saves a recorded live session as one `<image>.rendcase`, and replays it later without a session,
// a build, the sources or the image. The checksums detect damage, not forgery. A case names no
// paths, and its module runs only in a worker. The layout is separate from evidence version 1.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, open, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'

const SUFFIX = '.rendcase'
const FORMAT = 'rend-live-case'
const VERSION = 1
const KiB = 1024
const MiB = 1024 * KiB
const MODULE_LIMIT = 8 * MiB
const IMAGE_LIMIT = 64 * MiB
const REPORT_LIMIT = 256 * KiB
const CASE_LIMIT = 16 * MiB // a full module in base64, the longest tape and the report

const U32 = 0xffffffff
const SCHEMA = 3
const STATE_WORDS = 32
const MAX_STEPS = 2048
const MAX_IDLE = 7200
const MAX_CALLS = 16
const MAX_TICKS = 72_000
const CALL_LIMITS = { ticks: 8, op: 10, x: U32, y: U32, pointer: U32, paused: 1 }
const MAX_RUNS = 100_000
const [KEY_A, KEY_Z] = [65, 90]

const LIMIT_MS = 10_000
const LIMIT_MS_PER_RUN = 100
const MAX_LIMIT_MS = 600_000

// The order and extensions that build.mjs uses. All but the game are named by their content.
const ASSETS = { vert: '.vert', frag: '.frag', lake: '.png', atlas: '.png' }
const NAMES = ['game', ...Object.keys(ASSETS)]

if (!isMainThread) {
  const { runCase } = await import('./case-runner.mjs')
  parentPort.postMessage(runCase(...workerData))
}

const sha256 = data => createHash('sha256').update(data).digest('hex')

// Must match `digest` in build.mjs.
function buildName(...parts) {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(`${Buffer.byteLength(part)}:`).update(part)
  return hash.digest('hex').slice(0, 16)
}

// Checks the open file, so it cannot be swapped in between. A pipe must not block the open.
async function read(file, limit) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(basename(file) + ' is not a file')
    if (info.size === 0 || info.size > limit) {
      throw new Error(`${basename(file)} is ${info.size} bytes, expected 1 to ${limit}`)
    }
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

/** Writes a new case next to `image` and returns its path. It does not replay the tape. */
export async function saveCase({ dir, manifest, image, tape, report = null }) {
  const revision = checkManifest(manifest)
  const steps = checkTape(tape)
  const kinds = Object.keys(ASSETS)
  const [pixels, module, ...contents] = await Promise.all([
    read(image, IMAGE_LIMIT),
    read(join(dir, revision.game + '.wasm'), MODULE_LIMIT),
    ...kinds.map(kind => read(join(dir, revision[kind] + ASSETS[kind]), IMAGE_LIMIT)),
  ])
  const assets = {}
  kinds.forEach((kind, i) => {
    if (buildName(contents[i]) !== revision[kind]) throw new Error(`the ${kind} asset does not match its name`)
    assets[kind] = { sha256: sha256(contents[i]) }
  })
  if (Buffer.byteLength(JSON.stringify(report)) > REPORT_LIMIT) throw new Error(`the report is over ${REPORT_LIMIT} bytes`)

  const body = {
    format: FORMAT, version: VERSION, manifest: revision, assets,
    image: { sha256: sha256(pixels) },
    module: { sha256: sha256(module), base64: module.toString('base64') },
    tape: steps, report,
  }
  const text = JSON.stringify({ ...body, checksum: sha256(JSON.stringify(body)) }) + '\n'
  if (Buffer.byteLength(text) > CASE_LIMIT) throw new Error(`the case is over ${CASE_LIMIT} bytes`)
  const file = resolve(image) + SUFFIX
  await publish(file, text)
  return file
}

// A link appears complete and never replaces an earlier case.
async function publish(file, text) {
  const draft = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(draft, text, { flag: 'wx', mode: 0o600 })
    await link(draft, file)
  } finally {
    await unlink(draft).catch(() => {})
  }
}

/**
 * Runs a case in a worker and returns the result of `runCase`, plus what was checked as `case`.
 * `retryModule` or `change` makes it a retry. `runs` repeats an exact replay as a benchmark.
 */
export async function replayCase(path, options = {}) {
  const file = resolve(path)
  try {
    return await replay(file, options)
  } catch (error) {
    // A case can come from anywhere, so its text must not control a terminal.
    const message = String(error?.message ?? error).replace(/\p{C}/gu, '?').slice(0, 1000)
    throw new Error(`Could not replay ${file}: ${message}`, { cause: error })
  }
}

async function replay(file, options) {
  if (!file.endsWith(SUFFIX)) throw new Error(`expected a ${SUFFIX} file`)
  const { manifest, image, module, tape } = parseCase(await read(file, CASE_LIMIT))
  const run = checkOptions(options, tape.steps.length)
  const imageStatus = await checkImage(file.slice(0, -SUFFIX.length), image)
  const bytes = options.retryModule === undefined ? module : await read(options.retryModule, MODULE_LIMIT)

  const limit = Math.min(LIMIT_MS + (run.runs ?? 0) * LIMIT_MS_PER_RUN, MAX_LIMIT_MS)
  const result = await inWorker([bytes, tape, run], limit)
  const mode = run.retry ? 'retry' : 'replay'
  if (result?.mode !== mode) throw new Error(`the runner did not return a ${mode} result`)
  // A retry can pass on another module, so name both the recorded one and the one that ran.
  return {
    ...result,
    case: { file, revision: manifest.revision, image: imageStatus, recordedModule: sha256(module),
      ranModule: sha256(bytes), requests: recordedRequests(tape) },
  }
}

// Index the original requests by the step an agent can change. A request may
// stay pending through hundreds of frames, and a case may open halfway through one.
function recordedRequests({ initial, steps }) {
  const names = ['none', 'throw', 'attack', 'pickup', 'reconnect', 'reset']
  const requests = []
  let serial = initial.state[21]
  for (const [step, { after: { state }, calls }] of steps.entries()) {
    const pending = state[8]
    if (state[21] > serial && pending) {
      requests.push({ step, tick: state[1], serial: state[21], command: names[pending] ?? 'unknown',
        target: state[9], editable: calls.filter(call => call[1] !== 8).length === 1 })
    }
    serial = state[21]
  }
  return requests
}

// Parses and checks everything a replay uses, before any recorded code runs.
function parseCase(text) {
  const { checksum, ...body } = JSON.parse(text) ?? {}
  if (body.format !== FORMAT || body.version !== VERSION) throw new Error(`the file is not a ${FORMAT} version ${VERSION}`)
  if (sha256(JSON.stringify(body)) !== checksum) throw new Error('the case does not match its checksum')
  if (typeof body.module?.base64 !== 'string') throw new Error('the case has no module')
  const module = Buffer.from(body.module.base64, 'base64')
  if (module.length === 0 || module.length > MODULE_LIMIT) {
    throw new Error(`the module is ${module.length} bytes, expected 1 to ${MODULE_LIMIT}`)
  }
  if (sha256(module) !== body.module.sha256) throw new Error('the module does not match its checksum')
  return { manifest: checkManifest(body.manifest), image: body.image, module, tape: checkTape(body.tape) }
}

// The replay does not need the pixels, but it must not vouch for different ones.
async function checkImage(file, recorded) {
  let pixels
  try {
    pixels = await read(file, IMAGE_LIMIT)
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing'
    throw error
  }
  if (sha256(pixels) !== recorded?.sha256) {
    throw new Error('the image next to the case does not match its checksum. Move it away to replay only the inputs')
  }
  return 'verified'
}

function checkOptions({ retryModule, change, runs, ...others }, steps) {
  const [unknown] = Object.keys(others)
  if (unknown !== undefined) throw new Error(`unknown option ${unknown}`)
  if (retryModule !== undefined && !(typeof retryModule === 'string' && isAbsolute(retryModule))) {
    throw new Error('retryModule must be an absolute path')
  }
  const retry = retryModule !== undefined || change !== undefined
  if (runs !== undefined) {
    if (retry) throw new Error('runs needs an exact replay, not a retry')
    return { runs: whole('runs', runs, 1, MAX_RUNS) }
  }
  if (!retry) return {}
  if (change === undefined) return { retry }
  const step = whole('change.step', change?.step, 0, steps - 1)
  const key = [13, 27, 49, 50].includes(change.key) ? change.key : whole('change.key', change.key, KEY_A, KEY_Z)
  return { retry, change: { step, key } }
}

// Copies the fields build.mjs writes. A matching revision ties the module name to these assets.
function checkManifest(manifest) {
  const names = NAMES.map(name => {
    const hash = manifest?.[name]
    if (typeof hash !== 'string' || !/^[0-9a-f]{16}$/.test(hash)) throw new Error(`the manifest has a bad ${name} name`)
    return hash
  })
  const { revision, material } = manifest
  if (!Array.isArray(material) || !material.every(Number.isFinite)) throw new Error('the manifest has a bad material')
  if (buildName('revision', ...names, JSON.stringify(material)) !== revision) {
    throw new Error('the manifest does not match its revision')
  }
  return { revision, ...Object.fromEntries(NAMES.map((name, i) => [name, names[i]])), material }
}

// Copies the contract's fields and drops the rest, so a receipt cannot leak anything else.
function checkTape(tape) {
  const initial = checkFrame('initial', tape?.initial)
  let ticks = 0
  const steps = list('steps', tape.steps, MAX_STEPS).map((step, i) => {
    const at = `steps[${i}]`
    const idle = whole(at + '.idle', step?.idle, 0, MAX_IDLE)
    const calls = list(at + '.calls', step.calls, MAX_CALLS).map((call, j) => checkCall(`${at}.calls[${j}]`, call))
    ticks += calls.reduce((sum, call) => sum + call[0], idle)
    return { idle, calls, after: checkFrame(at + '.after', step.after) }
  })
  if (ticks > MAX_TICKS) throw new Error(`the tape has ${ticks} ticks, the limit is ${MAX_TICKS}`)
  if (tape.expect === null || typeof tape.expect !== 'object') throw new Error('expect must be an object')
  const expect = {}
  for (const name of ['bag', 'ground']) {
    if (tape.expect[name] !== undefined) expect[name] = whole('expect.' + name, tape.expect[name])
  }
  return { initial, steps, expect }
}

function checkCall(what, call) {
  const fields = Object.entries(CALL_LIMITS)
  if (list(what, call, fields.length).length !== fields.length) throw new Error(`${what} must have ${fields.length} words`)
  return fields.map(([name, limit], i) => whole(`${what} ${name}`, call[i], 0, limit))
}

function checkFrame(what, frame) {
  const state = list(what + '.state', frame?.state, STATE_WORDS).map((word, i) => whole(`${what}.state[${i}]`, word))
  if (state.length !== STATE_WORDS) throw new Error(`${what}.state must have ${STATE_WORDS} words`)
  if (state[0] !== SCHEMA) throw new Error(`${what} has state schema ${state[0]}, expected ${SCHEMA}`)
  if (typeof frame.paused !== 'boolean') throw new Error(`${what}.paused must be a boolean`)
  const [hash, draws, command, activated] = ['hash', 'draws', 'command', 'activated']
    .map(name => whole(`${what}.${name}`, frame[name]))
  return { state, paused: frame.paused, hash, draws, command, activated }
}

// Array.from turns holes into undefined, which `map` would skip.
function list(what, value, limit) {
  if (!Array.isArray(value) || value.length < 1 || value.length > limit) {
    throw new Error(`${what} must be a list of 1 to ${limit}`)
  }
  return Array.from(value)
}

function whole(what, value, low = 0, high = U32) {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw new Error(`${what} must be a whole number from ${low} to ${high}`)
  }
  return value
}

// A module that never returns must not hang the caller. The worker gets no environment.
function inWorker(job, limit) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: job, execArgv: [], env: {} })
    const timer = setTimeout(() => {
      reject(new Error(`the game did not finish in ${limit / 1000} seconds`))
      worker.terminate()
    }, limit)
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`the replay worker exited without a result (${code})`))
    })
  })
}
