// Exercise the actual loopback transport without installing a simulator.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { choose } from '../tools/preview/devices.mjs'
import { openMobile } from '../tools/preview/mobile.mjs'

const token = n => String(n).repeat(16)
const manifest = {
  revision: token(0), game: token(1), vert: token(2), frag: token(3),
  lake: token(4), atlas: token(5), material: [1, 1, 1, 0],
}

test('device selection never guesses between two booted devices', () => {
  const devices = ['emulator-5500', 'emulator-5502']
  const select = (list, requested) => choose(list, 'ANDROID_SERIAL', requested, 'Android emulator')
  assert.equal(select(devices, devices[1]), devices[1])
  assert.equal(select([devices[0]]), devices[0])
  for (const attempt of [() => select([]), () => select(devices), () => select(devices, 'missing')]) {
    assert.throws(attempt, /ANDROID_SERIAL/)
  }
})

test('a mobile connection accepts the one-use ticket and stages changes before each load', async t => {
  const sent = [], lines = []
  let serverPort, disposed = 0, current
  const device = {
    async install(port) { serverPort = port; return 32123 },
    async start(ticket) {
      assert.match(ticket, /^32123 1 [0-9a-f]{64}\n$/)
      const wrong = connect(serverPort, '127.0.0.1')
      wrong.end('REND wrong\n{"type":"ready"}\n')
      await once(wrong, 'close')
      const socket = connect(serverPort, '127.0.0.1')
      t.after(() => socket.destroy())
      socket.write('REND ' + ticket.split(' ')[2] + '{"type":"ready"}\n')
      const input = createInterface({ input: socket })
      input.on('line', line => {
        const [op, id, revision] = line.split(' ')
        if (op === 'STOP') return socket.end()
        lines.push(line)
        if (op === 'LOAD') current = revision
        socket.write(JSON.stringify({ type: 'frame', id: Number(id), revision: current, hash: 1000,
          state: Array(32).fill(0), draws: 3, activated: 0, command: 0, paused: true }) + '\n')
      })
    },
    async send(path, file) {
      assert.equal(path, '/objects/' + file)
      if (file === token(7) + '.vert') throw new Error('failed to copy')
      sent.push(file)
    },
    capture: async file => file,
    async dispose() { disposed++ },
  }
  const host = await openMobile('android', device, '/objects', true)
  t.after(() => host.close())
  const first = await host.request('load', manifest)
  assert.equal(first.name, 'android')
  assert.equal(first.revision, manifest.revision)
  assert.deepEqual(sent, [token(1) + '.wasm', token(2) + '.vert', token(3) + '.frag', token(4) + '.png', token(5) + '.png'])
  await host.request('load', { ...manifest, revision: token(6), frag: token(8) })
  assert.equal(sent.length, 6)
  assert.equal(sent.at(-1), token(8) + '.frag')
  await assert.rejects(host.request('load', { ...manifest, vert: token(7) }), /failed to copy/)
  await assert.rejects(host.request('load', { ...manifest, lake: '../no' }), /Invalid mobile/)
  assert.equal(lines.length, 2)
  const shot = await host.request('call', { ticks: 1, op: 0, x: 0, y: 0, pointer: 0, expected: 3, paused: 1, capture: 1 })
  assert.equal(lines.at(-1), 'CALL 5 1 0 0 0 0 3 1 1')
  assert.equal(await host.capture(shot.id), '5.png')
  assert.throws(() => host.capture('../x'), /Invalid mobile/)
  host.close()
  assert.equal(disposed, 1)
})

test('failed launch releases the device forwarding rule', async () => {
  let disposed = false
  await assert.rejects(openMobile('android', {
    async install(port) { return port },
    async start() { throw new Error('app crashed') },
    async dispose() { disposed = true },
  }, '/objects', false), /app crashed/)
  assert.ok(disposed)
})
