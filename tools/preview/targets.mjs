import { IDLE } from './actions.mjs'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve as resolvePath } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

const DESKTOP_START_MS = 60_000
const PRESENT_MS = 15_000

// Each host receives one request at a time. Spontaneous input uses id 0 and
// can never acknowledge a pending reload or an agent's step.
export class Target {
  #pending
  #sequence = 0
  #lastSerial = 0
  #closed = false

  constructor(name, send, dispose) {
    this.name = name
    this.send = send
    this.dispose = dispose
    this.latest = null
    this.key = randomBytes(16).toString('hex')
  }

  get closed() { return this.#closed }

  receive(message) {
    if (this.#closed) return
    const pending = this.#pending
    const solicited = pending && !pending.done && pending.id === message.id
    if (message.id !== 0 && !solicited) return
    // Browser input replies can arrive out of order. Only a load may change
    // the active revision, and only the first matching reply settles it.
    if (message.id === 0 && message.revision !== this.latest?.revision) return
    if (solicited) pending.done = true
    if (message.type === 'frame' && validReceipt(message)) {
      const { state, revision, paused, hash, draws, activated, command } = message
      if (solicited && pending.revision && revision !== pending.revision) {
        pending.reject(new Error('The presented revision did not match the requested build.'))
        return
      }
      const frame = { type: 'frame', name: this.name, state, revision, paused, hash, draws, activated, command }
      // A browser posts receipts over independent HTTP connections. An older
      // press must never supersede its release, even on the same paused tick.
      if (message.serial === undefined || (Number.isSafeInteger(message.serial) && message.serial > this.#lastSerial)) {
        const gap = message.serial !== undefined && this.#lastSerial && message.serial !== this.#lastSerial + 1
        if (message.serial !== undefined) this.#lastSerial = message.serial
        this.latest = frame
        if (this.onFrame) {
          const inputs = message.inputs ?? (message.input && [message.input])
          // If the browser lost a receipt, start at this known checkpoint.
          // The final state alone cannot tell us how it was reached.
          this.onFrame(frame, !gap && solicited ? pending.call : null, gap || solicited ? null : inputs)
        }
      }
      if (solicited) {
        pending.resolve({ ...frame, id: message.id, png: message.png })
      }
    } else if (solicited) {
      pending.reject(new Error(String(message.error || 'Invalid frame receipt').slice(0, 2048)))
    }
  }

  async request(type, body) {
    if (this.#closed) throw new Error(this.name + ' disconnected.')
    if (this.#pending) throw new Error(this.name + ' is busy.')
    const id = ++this.#sequence
    let timer
    try {
      return await new Promise((resolve, reject) => {
        this.#pending = { id, resolve, reject, revision: body.revision ?? this.latest?.revision,
                          call: type === 'call' ? body : type === 'hold' ? IDLE : null }
        // Starting the native game also loads a new dynamic library for the first time.
        const firstLoad = this.name === 'native' && type === 'load' && !this.latest
        timer = setTimeout(() => {
          this.#pending.done = true
          reject(new Error(this.name + ' took too long to present.'))
        }, firstLoad ? DESKTOP_START_MS : PRESENT_MS)
        this.send({ type, id, ...body })
      })
    } finally {
      clearTimeout(timer)
      this.#pending = null
    }
  }

  close(reason = 'Preview closed') {
    if (this.#closed) return
    this.#closed = true
    this.onClose?.()
    this.#pending?.reject(new Error(this.name + ' — ' + reason))
    this.dispose()
  }
}

function validReceipt(frame) {
  const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff
  return /^[0-9a-f]{16}$/.test(frame.revision) &&
    typeof frame.paused === 'boolean' && Array.isArray(frame.state) &&
    frame.state.length === 32 && frame.state.every(uint) &&
    uint(frame.hash) && uint(frame.activated) && uint(frame.command) &&
    uint(frame.draws) && frame.draws >= 1 && frame.draws <= 1024
}

export function desktopLine(msg) {
  if (msg.type === 'load') {
    return ['LOAD', msg.id, msg.revision, msg.game, msg.vert, msg.frag, msg.lake, msg.atlas, ...msg.material].join(' ')
  }
  // Only platform/updates/native.mjs sends a sequence, and only its host accepts one.
  if (msg.type === 'hold') return ['HOLD', msg.id, Number(msg.held)].concat(msg.sequence ?? []).join(' ')
  if (msg.type === 'restore') {
    return ['RESTORE', msg.id, msg.revision, Number(msg.paused), ...msg.state].join(' ')
  }
  const { id, ticks, op, x, y, pointer, expected, paused, capture } = msg
  return ['CALL', id, ticks, op, x, y, pointer, expected, paused, capture].join(' ')
}

// Relative paths start at the checkout. A bare runner name is found on PATH.
export async function windowsCommand(root) {
  const { REND_WINDOWS_HOST, REND_WINDOWS_RUNNER: runner } = process.env
  const host = resolvePath(root, REND_WINDOWS_HOST || '.rend/windows/RendPreview.exe')
  const info = await stat(host).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!info?.isFile()) {
    throw new Error('No Windows preview app at ' + host + '. Run ./tools/build-windows or set REND_WINDOWS_HOST.')
  }
  if (!runner) return { binary: host, args: [] }
  return { binary: runner.includes('/') ? resolvePath(root, runner) : runner, args: [host] }
}

export async function openDesktop(binary, dir, paused, { name = 'native', args = [], onSpawn } = {}) {
  const windows = name === 'windows'
  const label = windows ? 'Windows' : 'Native'
  const env = { ...process.env, REND_START_PAUSED: paused ? '1' : '0' }
  // WSL only passes the variables listed here to a Windows program.
  if (windows) env.WSLENV = [env.WSLENV, 'REND_START_PAUSED'].filter(Boolean).join(':')
  const child = spawn(binary, args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'inherit'] })
  onSpawn?.(child)
  const lines = createInterface({ input: child.stdout })
  const target = new Target(name, message => {
    child.stdin.write(desktopLine(message) + '\n')
  }, () => {
    if (child.stdin.writable) child.stdin.end('STOP\n')
    if (child.exitCode === null && child.signalCode == null) {
      const fallback = setTimeout(() => child.kill('SIGTERM'), 2500).unref()
      child.once('exit', () => clearTimeout(fallback))
    }
  })
  const exited = once(child, 'exit').then(([code, signal]) => {
    target.close('window closed')
    return label + ' window closed (' + (signal || code) + '). Check the preview log.'
  })
  child.stdin.on('error', error => target.close(error.message))
  let timer
  try {
    const result = await Promise.race([new Promise(resolve => {
      lines.on('line', line => {
        try {
          const message = JSON.parse(line)
          if (message.type === 'ready') resolve(null)
          else target.receive(message)
        } catch (error) {
          console.error(label + ' preview output', error.message)
        }
      })
      // A first launch of a new binary can take longer than a frame request.
      // Wine may also need to create its prefix. A process exit still fails at once.
      timer = setTimeout(() => resolve(label + ' window did not report ready within ' + DESKTOP_START_MS / 1000 + ' seconds.'), DESKTOP_START_MS)
    }), exited])
    if (result) throw new Error(result)
    return target
  } catch (error) {
    target.close(error.message)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function openBrowser(response) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive', 'X-Accel-Buffering': 'no',
  })
  const send = message => response.write('data: ' + JSON.stringify(message) + '\n\n')
  const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 12000)
  const target = new Target('web', message => {
    if (message.type === 'load') {
      const url = (hash, extension) => '/art/' + hash + '.' + extension
      send({ ...message, game: url(message.game, 'wasm'), atlas: url(message.atlas, 'png'),
        lake: url(message.lake, 'png'), vert: url(message.vert, 'vert'), frag: url(message.frag, 'frag') })
    } else send(message)
  }, () => {
    clearInterval(heartbeat)
    response.end()
  })
  response.on('close', () => target.close('tab closed'))
  send({ type: 'hello', key: target.key })
  return target
}
