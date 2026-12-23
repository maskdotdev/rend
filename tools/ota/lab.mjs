// Starts, inspects and stops the update lab of one project. supervisor.mjs does the work in the
// background, and only its private socket can control it. The two web origins have no commands.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { origins } from './project.mjs'
import { claim } from './supervisor.mjs'

const supervisor = fileURLToPath(new URL('./supervisor.mjs', import.meta.url))
const HANDOVER_MS = 15_000 // Time for another start or stop to finish.
const LIMITS = { start: 90_000, status: 5000, stop: 30_000 } // Longer than the supervisor's own.

/**
 * Serves both origins and runs the native game, starting only what is missing. Resolves with the
 * status after the game's first receipt. `warning` is set if the browser did not open.
 */
export async function start(dir, { open = true } = {}) {
  const root = await realpath(dir)
  const { feed, url } = await origins(root)
  const deadline = Date.now() + HANDOVER_MS
  while (Date.now() < deadline) {
    const reply = await ask(root, { command: 'start', open })
    if (reply) return reply
    if (!await launch(root, feed, url)) await sleep(50)
  }
  throw await unreachable(root)
}

/** Resolves with { running, feed, url, native }. `native` is its latest receipt while it is open. */
export async function status(dir) {
  return request(dir, 'status')
}

/** Closes the native game and both origins. Does nothing if they are not running. */
export async function stop(dir) {
  return request(dir, 'stop')
}

async function request(dir, command) {
  const root = await realpath(dir)
  const reply = await ask(root, { command })
  if (reply) return reply
  if (await controlPath(root)) {
    // A crash leaves this file behind. The lock tells whether its supervisor is still alive.
    const release = claim(root)
    if (!release) throw await unreachable(root)
    release()
  }
  return { running: false, ...await origins(root), native: null }
}

// Resolves with the reply, or null if no supervisor is there to give one.
async function ask(root, message) {
  const path = await controlPath(root)
  if (!path) return null
  const socket = connect(path)
  const limit = LIMITS[message.command]
  const timer = setTimeout(() => socket.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })), limit)
  try {
    socket.write(JSON.stringify(message) + '\n')
    const reply = await text(socket)
    if (!reply) return null
    const { error, ...result } = JSON.parse(reply)
    if (error) throw new Error(error)
    return result
  } catch (error) {
    if (error.code === 'ETIMEDOUT') throw await unreachable(root, `did not answer within ${limit / 1000} seconds`)
    if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code)) return null
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function controlPath(root) {
  try {
    return JSON.parse(await readFile(join(root, 'lab', 'control.json'), 'utf8')).path
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

// Resolves with false if another supervisor is starting or stopping.
async function launch(root, feed, url) {
  mkdirSync(join(root, 'lab'), { recursive: true, mode: 0o700 })
  const path = join(root, 'lab', 'lab.log')
  const log = openSync(path, 'a', 0o600)
  let child
  try {
    child = spawn(process.execPath, [supervisor, root, feed, url], {
      cwd: root, detached: true, stdio: ['ignore', 'ignore', log, 'ipc'],
    })
  } finally {
    closeSync(log)
  }
  // A child that dies disconnects too, but only after anything it sent has arrived.
  const [message] = await Promise.race([once(child, 'message'), once(child, 'disconnect')])
  if (child.connected) child.disconnect()
  child.unref()
  if (message?.busy) return false
  if (message?.ready) return true
  throw new Error(message?.error ?? `The lab's supervisor could not start. See ${path}.`)
}

// Names no process, because a guess could end someone else's.
async function unreachable(root, problem = 'is running but cannot be reached') {
  const { feed } = await origins(root)
  return new Error(`The lab in ${root} ${problem}. To find its process, run ` +
    `lsof -nP -iTCP:${new URL(feed).port} -sTCP:LISTEN, check that it is this lab, then end it.`)
}
