// Downloads the signed head and its objects from a read-only feed, in Node and in browsers.
// Everything returned is still untrusted. The caller verifies signatures and hashes.

import { MAX_HEAD } from './manifest.mjs'

const MAX_OBJECT = 16 * 1024 * 1024
const MAX_TIMEOUT = 0x7fffffff // a longer timer fires at once
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const REDIRECTS = [301, 302, 303, 307, 308]
const HASH = /^[0-9a-f]{64}$/

/// `timeout` covers each whole download in milliseconds. `fetcher` must honor its abort signal.
export function httpSource(url, { timeout = 10000, fetcher = globalThis.fetch } = {}) {
  const base = parseBase(url)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) throw new Error('invalid update timeout')
  if (typeof fetcher !== 'function') throw new Error('invalid update fetcher')

  /// The timer and the caller's `signal` also end a fetcher that never settles.
  async function get(name, path, limit, exact, signal) {
    signal?.throwIfAborted()
    const controller = new AbortController()
    const stop = Promise.withResolvers()
    const cancel = () => stop.reject(signal.reason)
    const timer = setTimeout(() => stop.reject(new Error(`${name} timed out after ${timeout} ms`)), timeout)
    signal?.addEventListener('abort', cancel)
    try {
      return await Promise.race([download(name, new URL(path, base).href, limit, exact, controller.signal), stop.promise])
    } catch (error) {
      controller.abort() // closes the connection, whatever was still on its way
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }

  async function download(name, href, limit, exact, signal) {
    let response
    try {
      // The head changes in place and objects are unverified, so the HTTP cache keeps neither.
      // A service worker still sees these requests. A manual redirect is refused below by name.
      response = await fetcher(href, {
        cache: 'no-store', credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', signal,
      })
    } catch (error) {
      throw new Error(`${name} could not be fetched: ${reason(error)}`, { cause: error })
    }
    checkResponse(name, response, limit, exact)
    return readBody(name, response.body, limit, exact)
  }

  /// Aborting the optional `signal` closes the connection and rejects with the signal's reason.
  return {
    head: ({ signal } = {}) => get('head.json', 'head.json', MAX_HEAD, false, signal),

    /// `size` comes from the signed manifest. Any other length is refused.
    async object(hash, size, { signal } = {}) {
      if (typeof hash !== 'string' || !HASH.test(hash)) throw new Error('invalid object hash')
      if (!Number.isInteger(size) || size < 1 || size > MAX_OBJECT) throw new Error('invalid object size')
      return get(`object ${hash.slice(0, 12)}`, `objects/${hash}`, size, true, signal)
    },
  }
}

function parseBase(url) {
  if (typeof url !== 'string' || !URL.canParse(url)) throw new Error('update source must be an absolute URL')
  const base = new URL(url)
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && LOOPBACK.includes(base.hostname))) {
    throw new Error('update source must use HTTPS, or HTTP on loopback')
  }
  if (base.username || base.password) throw new Error('update source must not contain credentials')
  if (/[?#]/.test(url)) throw new Error('update source must not contain a query or fragment')
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  return base
}

function checkResponse(name, { type, redirected, status, headers }, limit, exact) {
  // Browsers hide the status of a redirect.
  if (redirected || type === 'opaqueredirect' || REDIRECTS.includes(status)) throw new Error(`${name} was redirected`)
  if (status !== 200) throw new Error(`${name} failed with HTTP ${status}`)
  // Browsers may hide this header across origins. The limits below also apply to decoded bytes.
  const encoding = headers.get('content-encoding')
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new Error(`${name} has unsupported content encoding ${encoding}`)
  }
  const declared = headers.get('content-length')
  if (declared === null) return
  if (exact && Number(declared) !== limit) throw new Error(`${name} declares ${declared} bytes, expected ${limit}`)
  if (!(Number(declared) <= limit)) throw new Error(`${name} declares ${declared} bytes, over the limit of ${limit}`)
}

async function readBody(name, body, limit, exact) {
  const bytes = new Uint8Array(limit)
  let size = 0
  const reader = body?.getReader() // an empty response may have no body
  while (reader) {
    let chunk
    try {
      chunk = await reader.read()
    } catch (error) {
      throw new Error(`${name} was interrupted after ${size} bytes: ${reason(error)}`, { cause: error })
    }
    if (chunk.done) break
    if (chunk.value.length > limit - size) throw new Error(`${name} is larger than ${limit} bytes`)
    bytes.set(chunk.value, size)
    size += chunk.value.length
  }
  if (!size) throw new Error(`${name} is empty`)
  if (exact && size !== limit) throw new Error(`${name} ended after ${size} of ${limit} bytes`)
  return size === limit ? bytes : bytes.slice(0, size)
}

/// Node puts the useful part, such as ECONNREFUSED, in the cause.
const reason = error => error?.cause?.code ?? error?.message ?? String(error)
