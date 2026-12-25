// Decides whether an update can be trusted, and whether this shell can run it.
// Shared by the browser, the native supervisor and the publisher. No I/O and no clock.
//
// verifyHead proves who published a manifest and that it is well formed. Expiry and
// sequence belong to the installer, compatibility to checkTarget.

const KiB = 1024
const MiB = 1024 * KiB

export const MAX_HEAD = 16 * KiB
export const ROLES = ['game', 'lake', 'atlas', 'material']

const FORMAT = 1
const KEY_BYTES = 32
const SIGNATURE_BYTES = 64
const LIMITS = { game: 8 * MiB, lake: 16 * MiB, atlas: 4 * MiB, material: 4 * KiB }
const BASE_CAPABILITIES = ['material', 'sprites', 'wasm'] // the four files always need these
const MAX_CAPABILITIES = 32
const TOKEN = /^[a-z][a-z0-9-]{0,31}$/
const HASH = /^[0-9a-f]{64}$/

const WASM_START = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]
const PNG_MIN_BYTES = 45
const MAX_SIDE = 4096
const [ATLAS_WIDTH, ATLAS_HEIGHT] = [1024, 512]
// The same ranges as tools/preview/build.mjs.
const MATERIAL_RANGES = { water: [0, 4], glow: [0, 4], exposure: [0.2, 2], hue: [-3.142, 3.142] }

export async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

/// Returns the manifest signed by `key`.
export const verifyHead = (bytes, key) => verifySigned(bytes, key, checkManifest)

/// Returns the signed payload once `check` accepts it. Nothing in it is read before the signature holds.
export async function verifySigned(bytes, key, check) {
  checkBytes('head', bytes, MAX_HEAD)
  if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) {
    throw new Error(`public key must be ${KEY_BYTES} raw bytes`)
  }
  const text = decodeText('head', bytes)
  const { payload, signature } = parseObject('head', text)
  if (typeof payload !== 'string' || typeof signature !== 'string') {
    throw new Error('head must have a payload and a signature')
  }
  if (JSON.stringify({ payload, signature }) !== text) throw new Error('head is not canonical JSON')
  const signed = decodeBase64url('head payload', payload)
  const proof = decodeBase64url('head signature', signature)
  if (proof.length !== SIGNATURE_BYTES) throw new Error(`head signature must be ${SIGNATURE_BYTES} bytes`)

  if (!await verifySignature(key, proof, signed)) throw new Error('head signature does not match the public key')

  const json = decodeText('manifest', signed)
  const manifest = check(parseObject('manifest', json))
  // Also refuses duplicate keys, where two parsers could disagree.
  if (JSON.stringify(manifest) !== json) throw new Error('manifest is not canonical JSON')
  return manifest
}

/// Returns the manifest if it is well formed, even if it needs a different shell.
export function checkManifest(manifest) {
  if (!isObject(manifest)) throw new Error('manifest must be an object')
  // Another format may have other keys, so name the real reason first.
  if (manifest.format !== FORMAT) throw new Error(`manifest format must be ${FORMAT}`)
  checkKeys('manifest', manifest, [
    'format', 'title', 'channel', 'sequence', 'expires', 'action', 'shell', 'abi', 'protocol', 'save',
    'capabilities', 'files',
  ])
  for (const name of ['title', 'channel']) {
    if (!isToken(manifest[name])) throw new Error(`manifest ${name} must be a short lower-case name`)
  }
  for (const name of ['sequence', 'expires', 'abi', 'protocol', 'save']) {
    checkPositive(`manifest ${name}`, manifest[name])
  }
  if (manifest.action !== 'update' && manifest.action !== 'withdraw') {
    throw new Error('manifest action must be "update" or "withdraw"')
  }

  const { shell, capabilities, files } = manifest
  checkKeys('manifest shell', shell, ['min', 'max'])
  checkPositive('manifest shell min', shell.min)
  checkPositive('manifest shell max', shell.max)
  if (shell.min > shell.max) throw new Error('manifest shell min is above max')

  checkCapabilities(capabilities)
  checkKeys('manifest files', files, ROLES)
  for (const role of ROLES) checkDescriptor(role, files[role])
  return manifest
}

/// Throws unless a shell with this profile can run the update.
export function checkTarget(manifest, profile) {
  checkManifest(manifest)
  for (const name of ['title', 'channel', 'abi', 'protocol', 'save']) {
    if (manifest[name] !== profile[name]) {
      throw new Error(`update is for ${name} ${manifest[name]}, this shell has ${profile[name]}`)
    }
  }
  const { min, max } = manifest.shell
  if (!Number.isSafeInteger(profile.shell) || profile.shell < min || profile.shell > max) {
    throw new Error(`update needs shell ${min} to ${max}, this is shell ${profile.shell}`)
  }
  const needed = new Set([...BASE_CAPABILITIES, ...manifest.capabilities])
  const missing = [...needed].filter(name => !profile.capabilities.includes(name))
  if (missing.length) throw new Error(`update needs ${missing.join(', ')}, which this shell does not have`)
  const undeclared = BASE_CAPABILITIES.filter(name => !manifest.capabilities.includes(name))
  if (undeclared.length) throw new Error(`update does not declare ${undeclared.join(', ')}, which its files need`)
}

/// Returns the same bytes once their size, hash and content all fit the role.
export async function verifyFile(role, descriptor, bytes) {
  if (!ROLES.includes(role)) throw new Error('unknown file role')
  checkDescriptor(role, descriptor)
  const { size, sha256: expected } = descriptor
  checkBytes(role, bytes, LIMITS[role])
  if (bytes.length !== size) throw new Error(`${role} is ${bytes.length} bytes, expected ${size}`)
  if (await sha256(bytes) !== expected) throw new Error(`${role} does not match its hash`)

  if (role === 'game') checkModule(bytes)
  else if (role === 'material') parseMaterial(bytes)
  else checkImage(role, bytes)
  return bytes
}

export function parseMaterial(bytes) {
  checkBytes('material', bytes, LIMITS.material)
  const material = parseObject('material', decodeText('material', bytes))
  checkKeys('material', material, Object.keys(MATERIAL_RANGES))
  for (const [name, [low, high]] of Object.entries(MATERIAL_RANGES)) {
    const value = material[name]
    if (typeof value !== 'number' || !(value >= low && value <= high)) {
      throw new Error(`material ${name} must be a number from ${low} to ${high}`)
    }
  }
  const { water, glow, exposure, hue } = material
  return { water, glow, exposure, hue }
}

async function verifySignature(key, signature, signed) {
  let imported
  try {
    imported = await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify'])
  } catch (cause) {
    throw new Error('could not use the Ed25519 public key on this platform', { cause })
  }
  return crypto.subtle.verify({ name: 'Ed25519' }, imported, signature, signed)
}

function checkCapabilities(list) {
  if (!Array.isArray(list) || list.length > MAX_CAPABILITIES) {
    throw new Error(`manifest capabilities must be a list of at most ${MAX_CAPABILITIES}`)
  }
  for (let i = 0; i < list.length; i++) {
    if (!isToken(list[i])) throw new Error('manifest capabilities must be short lower-case names')
    if (i > 0 && list[i - 1] >= list[i]) throw new Error('manifest capabilities must be sorted and unique')
  }
}

function checkDescriptor(role, descriptor) {
  checkKeys(`${role} descriptor`, descriptor, ['sha256', 'size'])
  const { sha256: hash, size } = descriptor
  if (typeof hash !== 'string' || !HASH.test(hash)) {
    throw new Error(`${role} sha256 must be 64 lower-case hex digits`)
  }
  if (!Number.isSafeInteger(size) || size < 1 || size > LIMITS[role]) {
    throw new Error(`${role} size must be from 1 to ${LIMITS[role]} bytes`)
  }
}

function checkModule(bytes) {
  if (!matches(bytes, 0, WASM_START)) throw new Error('game is not a WebAssembly 1 module')
}

// The end chunk shows the image is complete. The size is known before anything decodes it.
function checkImage(role, bytes) {
  const complete = bytes.length >= PNG_MIN_BYTES && matches(bytes, 0, PNG_START) &&
    matches(bytes, bytes.length - PNG_END.length, PNG_END)
  if (!complete) throw new Error(`${role} is not a complete PNG`)
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = header.getUint32(16)
  const height = header.getUint32(20)
  if (role === 'atlas') {
    if (width !== ATLAS_WIDTH || height !== ATLAS_HEIGHT) {
      throw new Error(`atlas is ${width}x${height}, expected ${ATLAS_WIDTH}x${ATLAS_HEIGHT}`)
    }
  } else if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) {
    throw new Error(`${role} is ${width}x${height}, expected 1x1 to ${MAX_SIDE}x${MAX_SIDE}`)
  }
}

function checkBytes(what, bytes, limit) {
  if (!(bytes instanceof Uint8Array)) throw new Error(`${what} must be a Uint8Array`)
  if (bytes.length < 1 || bytes.length > limit) {
    throw new Error(`${what} is ${bytes.length} bytes, expected 1 to ${limit}`)
  }
}

export function checkKeys(what, value, names) {
  if (!isObject(value)) throw new Error(`${what} must be an object`)
  const missing = names.find(name => !Object.hasOwn(value, name))
  if (missing !== undefined) throw new Error(`${what} is missing ${missing}`)
  const unknown = Object.keys(value).find(name => !names.includes(name))
  if (unknown !== undefined) throw new Error(`${what} has unknown key ${JSON.stringify(unknown)}`)
}

export function checkPositive(what, value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${what} must be a positive safe integer`)
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isToken = value => typeof value === 'string' && TOKEN.test(value)
const matches = (bytes, at, expected) => expected.every((byte, i) => bytes[at + i] === byte)

function parseObject(what, text) {
  let value
  try {
    value = JSON.parse(text)
  } catch (cause) {
    throw new Error(`${what} is not valid JSON`, { cause })
  }
  if (!isObject(value)) throw new Error(`${what} must be an object`)
  return value
}

// A byte order mark is kept, so JSON parsing refuses it.
function decodeText(what, bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (cause) {
    throw new Error(`${what} is not valid UTF-8`, { cause })
  }
}

// atob forgives padding, spaces and stray low bits, so only the exact encoding of the result passes.
function decodeBase64url(what, text) {
  let binary
  try {
    binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  } catch (cause) {
    throw new Error(`${what} is not base64url`, { cause })
  }
  const canonical = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  if (canonical !== text) throw new Error(`${what} is not canonical base64url`)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}
