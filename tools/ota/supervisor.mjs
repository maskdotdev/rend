// Runs one update lab in the background: both read-only origins and the native game. lab.mjs starts
// it and is its only client. Control is one JSON line each way over a socket in a private folder.
//
//   lab/lock.db        held by the living supervisor, and released by the system if it dies
//   lab/control.json   where its socket is, replaced by the next supervisor if this one crashed
//   lab/lab.log        problems reported by the supervisor and the native game since the last start
//
// Usage: node supervisor.mjs DIR FEED URL, with an IPC channel for the first answer.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { ftruncateSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { serveFeed, serveShell } from './serve.mjs'

const BOOT_MS = 60_000 // The first launch of a new binary can be slow.
const EXIT_MS = 5000
const OPEN_MS = 15_000
const SQLITE_BUSY = 5

/** Takes the lab's lock and returns its release, or null while a supervisor holds it. */
export function claim(dir) {
  const lock = new DatabaseSync(join(dir, 'lab', 'lock.db'))
  try {
    lock.exec('BEGIN EXCLUSIVE')
    return () => lock.close()
  } catch (error) {
    lock.close()
    if ((error.errcode & 255) === SQLITE_BUSY) return null
    throw error
  }
}

// Returns why it cannot run, or undefined once it is setting up its socket.
function supervise(dir, feed, url) {
  const release = claim(dir)
  if (!release) return { busy: true }
  ftruncateSync(process.stderr.fd) // Only the lock's owner may clear the log.

  const servers = []
  let native = null // { child, exited, receipt }
  let starts = Promise.resolve() // Overlapping starts take turns, so each sees what the last one left.
  let stopping = null
  let opened = false

  const status = () => ({ running: servers.length === 2, feed, url, native: native?.receipt ?? null })

  // Returns null when only the next supervisor can help.
  async function start(open) {
    if (stopping) return null
    const fresh = servers.length === 0
    try {
      if (fresh) {
        servers.push(await serveFeed(join(dir, 'publisher', 'public'), { port: Number(new URL(feed).port) }))
        servers.push(await serveShell(join(dir, 'installed', 'web'), { port: Number(new URL(url).port), feed }))
      }
      if (!native && !stopping) await launch()
    } catch (error) {
      if (!stopping) {
        // A failed first start leaves nothing running. Later ones must not interrupt the browser.
        if (fresh) stop()
        else error.message += ` The web game is still at ${url}.`
        throw error
      }
    }
    if (stopping) throw new Error('The lab was stopped while it was starting.')
    if (!open || opened) return status()
    opened = await openTab(url)
    return opened ? status() : { ...status(), warning: `Could not open a browser. Open ${url} yourself.` }
  }

  async function launch() {
    const child = spawn(process.execPath, [join(dir, 'installed', 'native', 'native.mjs'), join(dir, 'data')], {
      // The game gets a disconnect even if the supervisor cannot run a signal handler.
      cwd: dir, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    })
    const ready = Promise.withResolvers()
    const exited = Promise.withResolvers()
    const game = native = { child, exited: exited.promise, receipt: null }
    const ended = reason => {
      native = null
      ready.reject(new Error(`The native game ${reason} before its first receipt. See ${join(dir, 'lab', 'lab.log')}.`))
      exited.resolve()
    }
    child.once('error', error => ended(`could not start (${error.code})`))
    child.once('exit', (code, signal) => ended(`exited (${signal ?? `code ${code}`})`))
    createInterface({ input: child.stdout }).on('line', line => {
      const receipt = parseReceipt(line)
      if (!receipt) return
      game.receipt = receipt
      ready.resolve()
    })
    const timer = setTimeout(() => {
      ready.reject(new Error(`The native game sent no receipt within ${BOOT_MS / 1000} seconds.`))
    }, BOOT_MS)
    try {
      await ready.promise
    } catch (error) {
      await quit(game)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  function stop() {
    return stopping ??= (async () => {
      if (native) await quit(native)
      await starts // None can launch the game again now that `stopping` is set.
      await Promise.all(servers.splice(0).map(server => server.close()))
      control.close()
      rmSync(join(dir, 'lab', 'control.json'), { force: true })
      rmSync(folder, { recursive: true, force: true })
      release()
      // Nothing else keeps the process alive, unless a client never finishes its request.
      setTimeout(() => process.exit(), 1000).unref()
      return status()
    })()
  }

  async function answer(socket) {
    socket.on('error', () => {}) // The client gave up. Its request still completes.
    const [line] = await once(createInterface({ input: socket }), 'line')
    const { command, open } = JSON.parse(line)
    let reply
    try {
      if (command === 'start') {
        const run = starts.then(() => start(open))
        starts = run.catch(() => {})
        reply = await run
      } else if (command === 'stop') reply = await stop()
      else if (command === 'status') reply = status()
      else throw new Error(`Unknown command ${JSON.stringify(command)}.`)
    } catch (error) {
      reply = { error: error.message }
    }
    // A start that failed or came too late is answered once everything is released.
    if (command === 'start') await stopping
    if (reply) socket.end(JSON.stringify(reply))
    else socket.destroy()
  }

  // Outside the project, because macOS limits a socket's path to 104 bytes.
  const folder = mkdtempSync('/tmp/rend-ota-') // Always made with mode 0700.
  const path = join(folder, 'control')
  const control = createServer(socket => {
    answer(socket).catch(error => {
      console.error(error.message)
      socket.destroy()
    })
  })
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop)
  process.on('exit', () => native?.child.kill()) // Also covers an uncaught error here.
  control.listen(path, () => {
    const file = join(dir, 'lab', 'control.json')
    writeFileSync(file + '.tmp', JSON.stringify({ path }), { mode: 0o600 })
    renameSync(file + '.tmp', file)
    process.send({ ready: true })
  })
}

async function quit({ child, exited }) {
  child.kill()
  const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_MS)
  await exited
  clearTimeout(timer)
}

function parseReceipt(line) {
  try {
    const receipt = JSON.parse(line)
    return Number.isSafeInteger(receipt?.sequence) && typeof receipt.outcome === 'string' ? receipt : null
  } catch {
    return null
  }
}

async function openTab(url) {
  const mac = process.platform === 'darwin'
  const opener = spawn(mac ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true })
  try {
    // xdg-open may last as long as the browser. On macOS open should finish when it hands
    // off the URL. A slow or stuck handoff is not proof that the tab opened.
    const timeout = mac ? [null] : [0]
    const [code] = await Promise.race([once(opener, 'exit'), sleep(mac ? OPEN_MS : 5000, timeout, { ref: false })])
    return code === 0
  } catch {
    return false // There is no such command.
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let problem
  try {
    problem = supervise(...process.argv.slice(2))
  } catch (error) {
    problem = { error: error.message }
  }
  if (problem) process.send(problem, () => process.exit(1))
}
