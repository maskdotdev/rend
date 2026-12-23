// What the native and web shells share: the settings they were installed with, and a start that leaves
// nothing open when it fails.

import { httpSource } from './fetch.mjs'
import { sha256 } from './manifest.mjs'
import { session as createSession } from './session.mjs'

const HASH = /^[0-9a-f]{64}$/ // the raw public key has the same 32 bytes as a hash

/// Reads config.json. Its feed, interval and profile are checked by the modules that use them.
export function parseSettings(bytes) {
  let config
  try {
    config = JSON.parse(new TextDecoder().decode(bytes))
  } catch (cause) {
    throw new Error('config.json is not valid JSON', { cause })
  }
  for (const name of ['key', 'baseHash']) {
    if (typeof config?.[name] !== 'string' || !HASH.test(config[name])) {
      throw new Error(`config.json ${name} must be 64 lower-case hex digits`)
    }
  }
  return config
}

/// Resolves with the running session. It owns the store and the host from here on, so closing it
/// closes both. A native window may take time to open.
/// The caller's `onClose(reason)` runs after everything is closed. So does `onFatal(error)`, when an
/// update leaves no game running. Without it, `onError` gets that error.
export async function launch({
  config, base, openStore, openHost, transition, interval = config.interval,
  onResult, onError = () => {}, onFatal, onClose = () => {},
}) {
  const key = Uint8Array.from(config.key.match(/../g), pair => parseInt(pair, 16))
  const source = httpSource(config.feed)
  const store = await openStore()
  let session, host
  try {
    host = await openHost({
      onInput: frame => session?.input(frame),
      onClose: reason => session?.close().catch(onError).then(() => onClose(reason)),
    })
    session = createSession({
      store, host, key, profile: config.profile, base: pinned(base, config.baseHash), source,
      transition, interval, onResult, onError, onFatal,
    })
    await session.start()
    return session
  } catch (error) {
    if (session) await session.close().catch(() => {})
    else {
      await host?.close().catch(() => {})
      await store.close().catch(() => {})
    }
    throw error
  }
}

/// The bundled game must be the one this shell was built with, even if another has a valid signature.
function pinned(base, hash) {
  return {
    async head() {
      const bytes = await base.head()
      if (await sha256(bytes) !== hash) throw new Error('the bundled game is not the one this shell was installed with')
      return bytes
    },
    object: (name, size) => base.object(name, size),
  }
}
