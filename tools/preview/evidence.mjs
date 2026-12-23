// Saves a verified frame with the module that drew it, and replays it later without a
// session, a build or the sources. The checksums detect damage, not forgery.
import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { replay } from './replay.mjs'

const VERSION = 1
const MiB = 1024 * 1024
const MODULE_LIMIT = 8 * MiB
const IMAGE_LIMIT = 64 * MiB
const RECORDING_LIMIT = 12 * MiB // a full module in base64, and the receipts
const PROOF = ['ok', 'revision', 'tick', 'hash', 'draws', 'width', 'height'] // schema 1 has no stage size

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// Checking the kind first keeps a pipe or a device from blocking the read.
async function read(file, limit) {
  const info = await stat(file)
  if (!info.isFile()) throw new Error(basename(file) + ' is not a file.')
  if (info.size === 0 || info.size > limit) {
    throw new Error(`${basename(file)} is ${info.size} bytes, expected 1 to ${limit}.`)
  }
  return readFile(file)
}

/** Writes `<image>.json`. It and the image are all that a replay needs. */
export async function saveEvidence(image, wasm, recorded) {
  const [pixels, module] = await Promise.all([read(image, IMAGE_LIMIT), read(wasm, MODULE_LIMIT)])
  const recording = {
    version: VERSION, ...recorded,
    screenshot: { sha256: sha256(pixels) },
    module: { sha256: sha256(module), base64: module.toString('base64') },
  }
  await writeFile(image + '.json', JSON.stringify(recording) + '\n', { flag: 'wx' })
}

/**
 * Accepts either file of a pair. Only the given path locates the other one.
 * `verify` gets the checked module and its receipts, and returns the proof.
 */
export async function replayEvidence(path, verify = replay) {
  const image = resolve(path.replace(/\.json$/, ''))
  try {
    return await check(image, verify)
  } catch (error) {
    // A recording can come from anywhere, so its text must not control a terminal.
    const message = String(error.message).replace(/\p{C}/gu, '?').slice(0, 1000)
    throw new Error(`Could not replay ${image}: ${message}`, { cause: error })
  }
}

async function check(image, verify) {
  const recording = JSON.parse(await read(image + '.json', RECORDING_LIMIT))
  if (recording?.version !== VERSION) {
    throw new Error(`the recording is not version ${VERSION}. Save a new one with ./rend live verify`)
  }
  const { before, call, after, manifest, proof, screenshot, module } = recording
  if (sha256(await read(image, IMAGE_LIMIT)) !== screenshot?.sha256) {
    throw new Error('the screenshot does not match its checksum')
  }
  if (typeof module?.base64 !== 'string') throw new Error('the recording has no module')
  const bytes = Buffer.from(module.base64, 'base64')
  if (bytes.length === 0 || bytes.length > MODULE_LIMIT) {
    throw new Error(`the module is ${bytes.length} bytes, expected 1 to ${MODULE_LIMIT}`)
  }
  if (sha256(bytes) !== module.sha256) throw new Error('the module does not match its checksum')
  if (!/^[a-z0-9-]{1,32}$/.test(after?.name)) throw new Error('the recording has a bad target name')

  const result = await verify(bytes, { before, call, after })
  for (const field of PROOF) {
    if (proof?.[field] !== result[field]) throw new Error(`the stored proof has a different ${field}, replay ${result[field]}`)
  }
  if (manifest?.revision !== result.revision) throw new Error('the manifest has a different revision')
  const { name, state, paused, revision, hash, draws, activated, command } = after
  return { name, state, paused, revision, hash, draws, activated, command, file: image, screenshot, proof: result }
}
