// The app connects to a one-use loopback port. Artifacts and captures travel
// through its private simulator storage, so normal input never carries images.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Target, desktopLine } from './targets.mjs'

function artifacts(message) {
  const { game, vert, frag, lake, atlas } = message
  const names = [game + '.wasm', vert + '.vert', frag + '.frag', lake + '.png', atlas + '.png']
  if (!names.every(n => /^[a-f0-9]{16}\.(wasm|vert|frag|png)$/.test(n))) throw new Error('Invalid mobile artifact name.')
  return names
}

function attach(name, device, dir, socket) {
  const sent = new Set()
  async function send(message) {
    if (message.type === 'load') {
      await Promise.all(artifacts(message).map(async file => {
        if (sent.has(file)) return
        await device.send(join(dir, file), file)
        sent.add(file)
      }))
    }
    if (!target.closed) socket.write(desktopLine(message) + '\n')
  }

  const target = new Target(name, message => {
    send(message).catch(error => target.receive({ type: 'rejected', id: message.id, error: error.message }))
  }, () => {
    socket.end('STOP\n')
    device.dispose().catch(e => console.error(e.message))
  })
  target.capture = id => {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid mobile capture ID.')
    return device.capture(id + '.png')
  }
  return target
}

export async function openMobile(name, device, dir, paused) {
  const token = randomBytes(32).toString('hex')
  const server = createServer()
  const sockets = new Set()
  let target, timer
  try {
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
