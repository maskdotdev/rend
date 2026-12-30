// Saves evidence through the live verify command, then replays it with the real CLI in a
// scratch project that has no session, sources or build objects.
// Set REND_FRACTARA_WASM to a Fractara module to repeat the round trip and tampering on the real game.
// Usage: [REND_FRACTARA_WASM=<fractara.wasm>] node --test tests/preview-evidence.mjs
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
  truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGameSync, frameHash } from '../platform/web/game.mjs'
import { drive } from '../tools/preview/commands.mjs'
import { saveEvidence } from '../tools/preview/evidence.mjs'
import { Target } from '../tools/preview/targets.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const MODULES = [
  ['the smallest module', { load: smallestModule }],
  ['the Fractara module', {
    load: () => readFileSync(process.env.REND_FRACTARA_WASM), skip: process.env.REND_FRACTARA_WASM ? false : 'REND_FRACTARA_WASM is not set',
  }],
]
const REVISION = '0123456789abcdef'
const PIXELS = Buffer.from('89504e470d0a1a0a00', 'hex')
const manifest = { revision: REVISION, game: 'a'.repeat(16), material: [1, 1, 1, 0] }
const sha256 = data => createHash('sha256').update(data).digest('hex')
let root, temp, sequence = 0

before(() => {
  root = mkdtempSync(join(tmpdir(), 'rend-evidence-test-'))
  temp = join(root, 'tmp')
  mkdirSync(temp)
  for (const path of ['tools/preview', 'platform/web']) cpSync(join(project, path), join(root, path), { recursive: true })
})

after(() => rmSync(root, { recursive: true, force: true }))

test('desktop and Windows can capture the same request number in one session', async () => {
  const dir = join(mkdtempSync(join(root, 'both-')), 'objects')
  mkdirSync(dir)
  const clients = ['native', 'windows'].map(name => ({
    name,
    async request(type, body) {
      assert.equal(type, 'call')
      assert.equal(body.capture, 1)
      const leaf = name === 'native' ? '7.png' : 'windows-7.png'
      writeFileSync(join(dir, leaf), Buffer.concat([PIXELS, Buffer.from(name)]), { flag: 'wx' })
      return { name, id: 7, state: [1, 9], revision: REVISION }
    },
  }))
  const { ok, error, frames } = await drive({ op: 'capture', target: 'all' }, clients, dir, manifest)
  assert.ok(ok, error)
  assert.equal(frames.length, 2)
  for (const { name, file } of frames) assert.equal(readFileSync(file).subarray(PIXELS.length).toString(), name)
  assert.deepEqual(readdirSync(dir), [])
})

function replay(file, ...options) {
  const cli = join(root, 'tools/preview/cli.mjs')
  const result = spawnSync(process.execPath, [cli, 'live', 'replay', file, ...options], {
    cwd: root, env: { TMPDIR: temp }, encoding: 'utf8', timeout: 20000,
  })
  assert.deepEqual(readdirSync(temp), [], 'a replay left files behind')
  assert.equal(existsSync(join(root, '.rend')), false, 'a replay created preview state')
  return result
}

function refused(file, message) {
  const { status, stdout, stderr } = replay(file, '--json')
  assert.equal(status, 1, stdout)
  const reply = JSON.parse(stdout)
  assert.equal(reply.ok, false)
  assert.match(reply.error, message)
  assert.match(stderr, message)
  return stderr
}

// Keeps the state, adds the ticks, refuses a stale tick and draws one rectangle.
// Every length and count is below 128, so each fits in one byte.
function smallestModule() {
  const section = (id, ...items) => {
    const body = [items.length, ...items.flat()]
    return [id, body.length, ...body]
  }
  const exported = (name, kind, index) => [name.length, ...Buffer.from(name), kind, index]
  const code = hex => {
    const body = [0, ...Buffer.from(hex.replace(/\s/g, ''), 'hex'), 0x0b]
    return [body.length, ...body]
  }
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [0x60, 2, 0x7f, 0x7f, 1, 0x7f], [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]),
    ...section(3, [0], [1]),
    ...section(5, [0, 1]),
    ...section(7, exported('memory', 2, 0), exported('blood_alloc', 0, 0), exported('rend_frame', 0, 1)),
    ...section(10,
      code('418008 418020 2000 41a001 46 1b'), // size == 160 ? 1024 : 4096
      code(`2000280218 417f 47 2000280218 2000280224 47 71 0440 4105 0f 0b
        2002 2000 4120 6a 418001 fc0a0000
        2002 4101 360200
        2002 2000280224 2000280204 6a 360204
        2002 4101 36028001 2002 4101 3602ac01 2002 4101 3602b001 4101`)),
  ])
}

// A browser host without a GPU. The screenshot is a stand-in.
function host(bytes) {
  const game = createGameSync(bytes)
  let state = Array(32).fill(0)
  const target = new Target('web', ({ id, ticks, op, x, y, pointer, expected, capture }) => {
    const output = game.frame(Uint32Array.of(2, ticks, op, x, y, pointer, expected, 1, ...state))
    state = Array.from(output.subarray(0, 32))
    target.receive({
      type: 'frame', id, revision: REVISION, paused: true, state, hash: frameHash(output), draws: output[32],
      activated: output[33], command: output[34],
      png: capture ? 'data:image/png;base64,' + PIXELS.toString('base64') : undefined,
    })
  }, () => game.destroy())
  return target
}

// Taps and verifies one frame, deletes the build objects and moves the pair elsewhere.
async function record(wasm) {
  const run = mkdtempSync(join(root, 'run-'))
  const objects = join(run, 'objects')
  mkdirSync(objects)
  writeFileSync(join(objects, manifest.game + '.wasm'), wasm)
  const target = host(wasm)
  try {
    assert.ok((await drive({ op: 'tap', spirit: 1, target: 'web' }, [target], objects, manifest)).ok)
    const { ok, error, frames: [frame] } = await drive({ op: 'verify', target: 'web' }, [target], objects, manifest)
    assert.ok(ok, error)
    const file = join(root, `moved ${sequence++}.png`)
    copyFileSync(frame.file, file)
    copyFileSync(frame.file + '.json', file + '.json')
    return { file, frame }
  } finally {
    target.close()
    rmSync(run, { recursive: true })
  }
}

// Saves a pair whose module is not a game. Every check on it must fail before a replay.
async function pair() {
  const file = join(root, `fake ${sequence++}.png`)
  const module = join(root, 'not-a-game.wasm')
  writeFileSync(file, PIXELS)
  writeFileSync(module, 'not a game')
  await saveEvidence(file, module, { before: {}, call: {}, after: { name: 'web' }, manifest, proof: { ok: true } })
  return file
}

function edit(file, change) {
  const recording = JSON.parse(readFileSync(file + '.json', 'utf8'))
  change(recording)
  writeFileSync(file + '.json', JSON.stringify(recording))
}

for (const [label, { load, skip }] of MODULES) test(`${label} replays from either file with nothing else left`, { skip }, async () => {
  const wasm = load()
  const { file, frame } = await record(wasm)
  const saved = JSON.parse(readFileSync(file + '.json', 'utf8'))
  assert.deepEqual(Buffer.from(saved.module.base64, 'base64'), wasm)
  assert.deepEqual(saved.manifest, manifest)
  assert.equal(saved.after.file, undefined, 'avoid storing an absolute path in a portable recording')

  const contents = () => [file, file + '.json'].map(path => [sha256(readFileSync(path)), statSync(path).mtimeMs])
  const original = contents()
  for (const path of [file, file + '.json']) {
    const { status, stdout, stderr } = replay(path, '--json')
    assert.equal(status, 0, stderr)
    const { ok, frames: [replayed] } = JSON.parse(stdout)
    assert.equal(ok, true)
    assert.equal(replayed.file, file)
    assert.deepEqual(replayed.proof, frame.proof)
    assert.deepEqual(replayed.state, frame.state)
    assert.deepEqual(replayed.screenshot, { sha256: sha256(PIXELS) })
  }
  const text = replay(file)
  assert.equal(text.status, 0)
  assert.match(text.stdout, /^web +tick 1 [^]*proof passed +tick 1 [^]*checksum passed \(no pixel comparison\)\n$/)
  assert.deepEqual(contents(), original)
})

for (const [label, { load, skip }] of MODULES) test(`tampering with a recording of ${label} is named`, { skip }, async () => {
  const { file } = await record(load())
  const original = readFileSync(file + '.json')
  const other = sequence => sequence.replace(/^./, digit => digit === '0' ? '1' : '0')
  const cases = [
    [r => { r.before.state[2] += 1 }, /before hash/],
    [r => { r.after.state[2] += 1 }, load === smallestModule ? /after state\[2\] score/ : /after state\[2\] game data/],
    [r => { r.after.hash ^= 1 }, /after hash/],
    [r => { r.after.draws += 1 }, /after draws/],
    [r => { r.call.ticks = 2 }, /after state\[1\] tick/],
    [r => { r.call.expected = 99 }, /after replay was refused: stale input/],
    [r => { delete r.before }, /before is not a frame/],
    [r => { r.proof.ok = false }, /stored proof has a different ok/],
    [r => { r.proof.hash ^= 1 }, /stored proof has a different hash/],
    [r => { r.proof.tick += 1 }, /stored proof has a different tick/],
    [r => { r.proof.draws += 1 }, /stored proof has a different draws/],
    [r => { r.proof.revision = other(REVISION) }, /stored proof has a different revision/],
    [r => { r.proof = null }, /stored proof has a different ok/],
    [r => { r.manifest.revision = other(REVISION) }, /manifest has a different revision/],
    // A consistent checksum does not make other code pass.
    [r => {
      const bytes = Buffer.from('0061736d01000000', 'hex')
      r.module = { sha256: sha256(bytes), base64: bytes.toString('base64') }
    }, /does not export memory/],
  ]
  for (const [change, message] of cases) {
    writeFileSync(file + '.json', original)
    edit(file, change)
    refused(file, message)
  }
  writeFileSync(file + '.json', original)
  edit(file, r => { r.before.revision = r.after.revision = '\u001b[2J\u009b' })
  assert.doesNotMatch(refused(file, /bad revision/), /[\u001b\u009b]/, 'a recording reached the terminal raw')
  writeFileSync(file + '.json', original)
  assert.equal(replay(file).status, 0)
})

test('damaged pairs are refused before any code runs', async () => {
  const cases = [
    [file => writeFileSync(file, Buffer.concat([PIXELS, PIXELS])), /screenshot does not match its checksum/],
    [file => rmSync(file), /ENOENT/],
    [file => rmSync(file + '.json'), /ENOENT/],
    [file => { rmSync(file); mkdirSync(file) }, /is not a file/],
    [file => truncateSync(file, 0), /is 0 bytes/],
    [file => truncateSync(file, 64 * 1024 * 1024 + 1), /is 67108865 bytes/],
    [file => truncateSync(file + '.json', 12 * 1024 * 1024 + 1), /is 12582913 bytes/],
    [file => truncateSync(file + '.json', 40), /JSON/],
    [file => writeFileSync(file + '.json', 'null'), /not version 1/],
    [file => edit(file, r => { delete r.version }), /not version 1/],
    [file => edit(file, r => { r.version = 2 }), /not version 1/],
    [file => edit(file, r => { delete r.screenshot }), /screenshot does not match/],
    [file => edit(file, r => { delete r.module }), /has no module/],
    [file => edit(file, r => { r.module.base64 = [0, 97] }), /has no module/],
    [file => edit(file, r => { r.module.base64 = '' }), /module is 0 bytes/],
    [file => edit(file, r => { r.module.base64 = 'A'.repeat(11184812) }), /module is 8388609 bytes/],
    [file => edit(file, r => { r.module.base64 = 'AAAA' + r.module.base64 }), /module does not match its checksum/],
    [file => edit(file, r => { r.after.name = '\n' }), /bad target name/],
  ]
  for (const [damage, message] of cases) {
    const file = await pair()
    damage(file)
    refused(file, message)
  }
})

test('saving refuses a module that could not be replayed and never overwrites', async () => {
  const file = await pair()
  const big = join(root, 'big.wasm')
  writeFileSync(big, '')
  truncateSync(big, 8 * 1024 * 1024 + 1)
  await assert.rejects(saveEvidence(file, big, {}), /big\.wasm is 8388609 bytes/)
  await assert.rejects(saveEvidence(file, join(root, 'not-a-game.wasm'), {}), /EEXIST/)
})
