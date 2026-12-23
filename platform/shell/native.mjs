// Plays the installed game in its own window and keeps it up to date. tools/ota/install.mjs copies this
// file to the root of the installed folder, so its imports start there.
// Usage: node native.mjs [DATA_DIR]. Prints one JSON line per result.

import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openFiles } from './platform/updates/files.mjs'
import { nativeHost, reclaimWindows } from './platform/updates/native.mjs'
import { launch, parseSettings } from './platform/updates/settings.mjs'

const installed = name => new URL(name, import.meta.url)
const read = name => readFile(installed(name))

/// Resolves with the session once the game is on screen. `interval` 0 checks for updates only on
/// `session.update()`. If the window goes away, `onClose(reason)` runs after the store is closed.
export async function play({ data, paused = false, interval, onResult, onError, onClose, onFatal, transition } = {}) {
  const [config, vert, frag] = await Promise.all([
    read('config.json').then(parseSettings), read('shaders/stage.vert'), read('shaders/stage.frag'),
  ])
  const folder = data ?? userData(config.key)
  return launch({
    config, interval, onResult, onError, onClose, onFatal, transition,
    base: { head: () => read('base/head.json'), object: hash => read('base/objects/' + hash) },
    openStore: () => openFiles(folder),
    // The store is open by now, so its lock keeps every other shell out of this folder.
    openHost: async handlers => nativeHost({
      binary: fileURLToPath(installed('host')), temp: await reclaimWindows(folder), vert, frag, paused, ...handlers,
    }),
  })
}

/// Outside the installed folder, so replacing that keeps the save. One folder per publisher, as on the web.
function userData(key) {
  const parent = process.platform === 'darwin' ? 'Library/Application Support' : '.local/state'
  return join(homedir(), parent, 'Rend', key)
}

/// Polls mostly repeat the last result, which is worth one line.
function printer() {
  let last
  return ({ outcome, sequence, highWater, revision, downloaded, bytes, reason }) => {
    const line = JSON.stringify({ outcome, sequence, highWater, revision, downloaded, bytes, reason })
    if (line !== last) console.log(line)
    last = line
  }
}

const complain = error => console.error('wispwake: ' + error.message)

async function main([data, ...extra]) {
  if (data?.startsWith('-') || extra.length) throw new Error('usage: node native.mjs [DATA_DIR]')
  const ended = Promise.withResolvers()
  const report = printer()
  let session
  session = await play({
    data, onResult: report, onClose: ended.resolve, onFatal: ended.reject,
    onError(error) {
      complain(error)
      if (session) report({ ...session.status(), outcome: 'error', reason: error.message })
    },
  })
  // Before this, a signal may simply end the process. The store survives that and the window follows.
  const stop = () => session.close().then(ended.resolve, ended.reject)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop)
  // A standalone install has no parent channel. A lab must give up its save lock when its
  // supervisor is killed, even when the disconnect happened during startup.
  if (process.send) {
    if (process.connected) process.once('disconnect', stop)
    else stop()
  }
  await ended.promise
}

// Node resolves links for import.meta.url but not for argv.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(() => process.exit(), error => {
    complain(error)
    process.exit(1)
  })
}
