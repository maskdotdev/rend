// The contract shared by the native and web update stores: argument checks, size
// limits, JSON encoding and call order. Content is untrusted. The store never
// checks that bytes match their hash, so callers verify what they get back.
//
// A driver supplies load(name, limit), save(name, bytes), prune(isStale) and
// close(). Calls reach it one at a time, in the order the caller made them.
export const MAX_STATE = 64 * 1024
export const MAX_OBJECT = 16 * 1024 * 1024
export const STATE = 'state.json'

const HASH = /^[0-9a-f]{64}$/
export const isHash = name => typeof name === 'string' && HASH.test(name)

export function createStore(driver) {
  let last = Promise.resolve()
  let closed

  function run(goal, work) {
    if (closed) throw new Error('The update store is closed.')
    const result = last.then(work).catch(cause => {
      throw new Error(`Could not ${goal}. ${cause.message}`, { cause })
    })
    last = result.catch(() => {})
    return result
  }

  // Arguments are checked and copied before the first await. The caller may
  // change them as soon as the call returns.
  return {
    async read() {
      return run('read the update state', async () => {
        const bytes = await driver.load(STATE, MAX_STATE)
        return bytes && decode(bytes)
      })
    },
    async commit(doc) {
      const bytes = encode(doc)
      await run('save the update state', () => driver.save(STATE, bytes))
    },
    async get(hash) {
      checkHash(hash)
      return run('read object ' + hash, () => driver.load(hash, MAX_OBJECT))
    },
    async put(hash, bytes) {
      checkHash(hash)
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Object bytes must be a Uint8Array.')
      checkSize('Object ' + hash, bytes.length, MAX_OBJECT)
      const copy = new Uint8Array(bytes)
      await run('save object ' + hash, () => driver.save(hash, copy))
    },
    async prune(keep) {
      if (!(keep instanceof Set)) throw new TypeError('Prune needs a Set of hashes to keep.')
      const kept = new Set(keep)
      kept.forEach(checkHash)
      await run('remove unused objects', () => driver.prune(name => isHash(name) && !kept.has(name)))
    },
    // Finishes earlier calls first. Closing twice is harmless.
    async close() {
      return closed ??= last.then(() => driver.close())
    },
  }
}

export function checkSize(label, size, limit) {
  if (size > limit) throw new RangeError(`${label} has ${size} bytes. The limit is ${limit}.`)
}

function checkHash(hash) {
  if (!isHash(hash)) throw new TypeError('An object hash must be 64 lowercase hex digits.')
}

function encode(doc) {
  if (!isRecord(doc)) throw new TypeError('The update state must be a plain object.')
  // stringify reports cycles, so the walk below always ends.
  const bytes = new TextEncoder().encode(JSON.stringify(doc))
  if (!isJson(doc)) throw new TypeError('The update state can only hold JSON values.')
  checkSize('The update state', bytes.length, MAX_STATE)
  return bytes
}

function decode(bytes) {
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  if (!isRecord(doc)) throw new TypeError('The saved value is not an object.')
  return doc
}

function isRecord(value) {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  // Array.from turns holes into undefined, which is then refused.
  if (Array.isArray(value)) return Array.from(value).every(isJson)
  return isRecord(value) && Object.values(value).every(isJson)
}
