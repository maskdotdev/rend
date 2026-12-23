// The app connects to a one-use loopback port. Artifacts and captures travel
// through its private simulator storage, so normal input never carries images.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { artifactNames } from './devices.mjs'
import { Target, desktopLine } from './targets.mjs'

// Stale artifacts are removed together, so most reloads need no extra adb call.
const STALE_LIMIT = 16
// Transfers a closed session left running. They must not touch the next session's files.
const unfinished = new WeakMap()

function artifacts(message) {
  const { game, vert, frag, lake, atlas } = message
  return artifactNames([game + '.wasm', vert + '.vert', frag + '.frag', lake + '.png', atlas + '.png'])
}

function attach(name, device, dir, socket) {
  const staged = new Map() // Running and successful copies by name.
  const settled = new Set() // Names no copy is writing. A failed copy may have left part of a file.
  let previous = [], current = [] // The last two sets requested. A rollback returns to the previous one.
  let newest, removing = null

  function stage(file) {
    if (staged.has(file)) return staged.get(file)
    settled.delete(file)
    const copy = (async () => {
      await removing
      try {
        await device.send(join(dir, file), file)
      } catch (error) {
        staged.delete(file)
        throw error
      } finally {
        settled.add(file)
      }
    })()
    staged.set(file, copy)
    return copy
  }

  // Runs once a load is on screen. The app answers in order, so it is not reading any older set.
  function prune() {
    if (removing || target.closed) return
    const stale = [...settled].filter(file => !previous.includes(file) && !current.includes(file))
    if (stale.length < STALE_LIMIT) return
    for (const file of stale) staged.delete(file)
    removing = device.remove(stale).then(() => {
      for (const file of stale) settled.delete(file)
    }, error => {
      console.error(`${name} could not remove old preview files. ${error.message}`) // A later load retries.
    }).finally(() => { removing = null })
  }

  async function send(message) {
    if (message.type === 'load') {
      newest = message.id
      const files = artifacts(message)
      if (files.join() !== current.join()) [previous, current] = [current, files]
      await Promise.all(files.map(stage))
      if (message.id !== newest) return // It timed out and a later load took over.
    }
    if (!target.closed) socket.write(desktopLine(message) + '\n')
  }

  class MobileTarget extends Target {
    async request(type, body) {
      const frame = await super.request(type, body)
      if (type === 'load') prune()
      return frame
    }

    capture(id) {
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid mobile capture ID.')
      return device.capture(id + '.png')
    }
  }

  const target = new MobileTarget(name, message => {
    send(message).catch(error => target.receive({ type: 'rejected', id: message.id, error: error.message }))
  }, () => {
    socket.end('STOP\n')
    socket.unref()
    const release = device.dispose().catch(e => console.error(e.message))
    unfinished.set(device, Promise.allSettled([...staged.values(), removing, release]))
  })
  return target
}

export async function openMobile(name, device, dir, paused) {
  const token = randomBytes(32).toString('hex')
  const server = createServer()
  const sockets = new Set()
  let target, timer
  try {
    await unfinished.get(device)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = await device.install(server.address().port)
    const ready = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for the ${name} preview to start.`)), 30000)
      server.on('connection', socket => {
        sockets.add(socket)
        socket.setNoDelay()
        const lines = createInterface({ input: socket })
        const failed = () => {
          if (!sockets.delete(socket)) return
          if (client) {
            client.close('app closed')
            reject(new Error(`The ${name} app closed during startup.`))
          }
        }
        let client, started = false
        socket.on('close', failed)
        socket.on('error', failed)
        lines.on('error', failed)
        lines.on('line', line => {
          if (!client) {
            if (target || line !== 'REND ' + token) return socket.destroy()
            target = client = attach(name, device, dir, socket)
            return
          }
          try {
            const message = JSON.parse(line)
            if (message.type === 'ready') {
              started = true
              resolve(socket)
            } else if (started) client.receive(message)
          } catch {
            console.error(`${name} sent invalid preview output`)
          }
        })
      })
    })
    const [, accepted] = await Promise.all([device.start(`${port} ${paused ? 1 : 0} ${token}\n`), ready])
    for (const socket of sockets) if (socket !== accepted) socket.destroy()
    return target
  } catch (error) {
    for (const socket of sockets) socket.destroy()
    if (target) target.close()
    else await device.dispose().catch(() => {})
    throw error
  } finally {
    clearTimeout(timer)
    server.close()
  }
}
