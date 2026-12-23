// Exercise the actual loopback transport without installing a simulator.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { choose } from '../tools/preview/devices.mjs'
import { openMobile } from '../tools/preview/mobile.mjs'

const project = fileURLToPath(new URL('..', import.meta.url))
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

const hex = n => n.toString(16).padStart(16, '0')
const edit = n => ({ ...manifest, revision: hex(n), game: hex(n) })
const wasm = n => hex(n) + '.wasm'
const turn = () => new Promise(resolve => setImmediate(resolve))
const pause = () => new Promise(resolve => setTimeout(resolve, 30))

// A device that keeps file names in memory, with an app that needs the whole revision on every load.
function phone(t) {
  const files = new Set(), loads = [], removals = []
  let port
  return {
    files, loads, removals,
    async install(value) { port = value; return value },
    async start(ticket) {
      files.clear()
      const socket = connect(port, '127.0.0.1')
      t.after(() => socket.destroy())
      socket.write('REND ' + ticket.split(' ')[2] + '{"type":"ready"}\n')
      createInterface({ input: socket }).on('line', line => {
        const [op, id, revision, game, vert, frag, lake, atlas] = line.split(' ')
        if (op === 'STOP') return socket.end()
        loads.push(revision)
        const missing = [game + '.wasm', vert + '.vert', frag + '.frag', lake + '.png', atlas + '.png']
          .filter(file => !files.has(file))
        const reply = missing.length ? { type: 'rejected', error: 'missing ' + missing } :
          { type: 'frame', revision, hash: 1, state: Array(32).fill(0), draws: 1, activated: 0, command: 0, paused: true }
        socket.write(JSON.stringify({ ...reply, id: Number(id) }) + '\n')
      })
    },
    async send(_, file) { files.add(file) },
    async remove(names) {
      removals.push(names)
      for (const name of names) files.delete(name)
    },
    async dispose() {},
  }
}

async function play(t, device) {
  const host = await openMobile('android', device, '/objects', true)
  t.after(() => host.close())
  return host
}

test('a long session removes old modules in batches and keeps the rollback revision', async t => {
  const device = phone(t)
  const host = await play(t, device)
  for (let n = 1; n <= 200; n++) {
    await host.request('load', edit(n))
    await turn()
    assert.ok(device.files.has(wasm(n)) && (n === 1 || device.files.has(wasm(n - 1))))
    assert.ok(device.files.size <= 4 + 2 + 16, `${device.files.size} files after ${n} edits`)
  }
  assert.equal(device.removals.length, 12)
  assert.ok(device.removals.flat().every(name => name.endsWith('.wasm')), 'shared shaders and images stay')

  // Each of these edits fails on another host. The accepted revision is never copied again.
  const copied = []
  const { send } = device
  device.send = async (path, file) => { copied.push(file); return send(path, file) }
  for (let n = 201; n <= 240; n++) {
    await host.request('load', edit(n))
    await host.request('load', edit(200))
    await turn()
    assert.ok(device.files.has(wasm(200)))
    assert.ok(device.files.size <= 4 + 2 + 16)
  }
  assert.equal(copied.length, 40)

  await host.request('load', edit(1))
  assert.equal(copied.at(-1), wasm(1), 'an evicted revision is staged again')
})

test('partial copies and failed removals are cleaned up later', async t => {
  const device = phone(t)
  const { send, remove } = device
  const host = await play(t, device)
  await host.request('load', edit(1))
  device.send = async (path, file) => { await send(path, file); throw new Error('disk full') }
  for (let n = 100; n < 118; n++) await assert.rejects(host.request('load', edit(n)), /disk full/)
  assert.equal(device.removals.length, 0, 'nothing is removed until a load is on screen')
  assert.equal(device.loads.length, 1)

  device.send = send
  device.remove = async () => { throw new Error('device offline') }
  const complaint = t.mock.method(console, 'error', () => {})
  await host.request('load', edit(1))
  await turn()
  assert.match(complaint.mock.calls[0].arguments[0], /device offline/)
  assert.ok(device.files.has(wasm(100)))

  device.remove = remove
  await host.request('load', edit(2))
  await turn()
  assert.equal(device.removals.length, 1)
  assert.deepEqual([...device.files].filter(file => file.endsWith('.wasm')).sort(), [wasm(1), wasm(2)])
})

test('a load waits for a removal, and a new session waits for an old copy', async t => {
  const device = phone(t)
  const { remove, send, start } = device
  let host = await play(t, device)
  const removal = Promise.withResolvers()
  device.remove = async names => { await removal.promise; return remove(names) }
  for (let n = 1; n <= 18; n++) await host.request('load', edit(n))
  let loaded = false
  const load = host.request('load', edit(1)).then(() => { loaded = true })
  await pause()
  assert.equal(loaded, false)
  removal.resolve()
  await load
  assert.ok(device.files.has(wasm(1)))

  const copy = Promise.withResolvers()
  device.send = async (path, file) => { await copy.promise; return send(path, file) }
  const lost = assert.rejects(host.request('load', edit(50)), /Preview closed/)
  await turn()
  host.close()
  await lost
  let started = false
  device.start = ticket => { started = true; return start(ticket) }
  const reopened = play(t, device)
  await pause()
  assert.equal(started, false)
  copy.resolve()
  host = await reopened
  await host.request('load', edit(51))
  assert.equal(device.files.size, 5, 'nothing from the closed session arrives after the sweep')
})

test('a load that timed out while copying cannot replace its rollback', async t => {
  const device = phone(t)
  const { send } = device
  const host = await play(t, device)
  await host.request('load', edit(1))
  const copy = Promise.withResolvers()
  device.send = async (path, file) => { await copy.promise; return send(path, file) }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = assert.rejects(host.request('load', edit(2)), /too long/)
  await turn()
  t.mock.timers.tick(15000)
  await slow
  t.mock.timers.reset()
  await host.request('load', edit(1))
  copy.resolve()
  await turn()
  await host.request('load', edit(3))
  assert.deepEqual(device.loads, [1, 1, 3].map(hex))
})

test('both transports sweep and remove only preview artifacts', async t => {
  await mkdir(join(project, '.rend'), { recursive: true })
  const root = await mkdtemp(join(project, '.rend/preview-mobile-test-'))
  const saved = { ...process.env }
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
    await rm(root, { recursive: true, force: true })
  })
  const script = async (name, body) => {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '#!/bin/sh\n' + body, { mode: 0o755 })
  }
  // These stand-ins run the real shell lines in a directory that plays the app's storage.
  await script('tools/build-mobile', 'exit 0\n')
  await script('bin/run-as', 'shift\ncd "$REND_FAKE/android" && exec "$@"\n')
  await script('sdk/platform-tools/adb', `
if [ "$1" = -s ]; then shift 2; fi
echo "$1" >> "$REND_FAKE/adb.log"
case "$1 $2" in
  'devices ') printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;;
  'reverse tcp:0') echo 40000 ;;
  'shell -T') shift 2; exec sh -c "$*" ;;
esac
`)
  await script('bin/xcrun', `
case "$2" in
  list) echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-0":[{"udid":"phone"}]}}' ;;
  get_app_container) echo "$REND_FAKE/ios" ;;
esac
`)
  for (const key of ['ANDROID_SDK_ROOT', 'ANDROID_SERIAL', 'REND_IOS_UDID']) delete process.env[key]
  Object.assign(process.env, {
    REND_FAKE: root, ANDROID_HOME: join(root, 'sdk'), PATH: join(root, 'bin') + ':' + process.env.PATH,
    LC_ALL: 'C', // Keep the host shell's ranges to code points, whatever the developer's locale.
  })
  // The query loads a separate copy of the module, which reads the SDK path only once.
  const { prepareDevices } = await import('../tools/preview/devices.mjs?fake')
  const devices = await prepareDevices(root, ['ios', 'android'])

  const a = 'a'.repeat(16), short = 'a'.repeat(15)
  const others = ['5.png', 'notes.txt', a + '.txt', a + '.png.bak', 'a' + a + '.wasm', short + '.wasm',
    'g' + short + '.vert', 'B'.repeat(16) + '.png']
  const folders = { ios: join(root, 'ios/Documents/rend-preview'), android: join(root, 'android/files/rend-preview') }
  await writeFile(join(root, 'module'), 'module')
  for (const [name, device] of devices) {
    const folder = folders[name]
    const list = async () => (await readdir(folder)).sort()
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '..', a + '.wasm'), 'outside')
    for (const file of [...others, a + '.wasm', a + '.vert', a + '.frag', a + '.png']) {
      await writeFile(join(folder, file), 'old')
    }
    await device.install(1234)
    await device.start('ticket\n')
    assert.deepEqual(await list(), [...others, 'connect'].sort(), name)
    assert.equal(await readFile(join(folder, 'connect'), 'utf8'), 'ticket\n')

    await device.send(join(root, 'module'), wasm(1))
    await device.send(join(root, 'module'), wasm(2))
    await device.remove([wasm(1), wasm(3)])
    const kept = [...others, 'connect', wasm(2)].sort()
    assert.deepEqual(await list(), kept, name)
    for (const bad of ['connect', '5.png', '../' + a + '.wasm', wasm(2) + '\n', wasm(2) + ';echo', 'B'.repeat(16) + '.png']) {
      await assert.rejects(device.remove([wasm(2), bad]), /Invalid mobile artifact/)
    }
    assert.deepEqual(await list(), kept, name)
    assert.equal(await readFile(join(folder, '..', a + '.wasm'), 'utf8'), 'outside')
  }
  // The sweep adds no call. After install and reverse come the ticket, launch, two copies and one removal.
  assert.equal((await readFile(join(root, 'adb.log'), 'utf8')).trim().split('\n').join(' '),
    'devices install reverse shell shell shell shell shell')
})
