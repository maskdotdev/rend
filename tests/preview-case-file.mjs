// Saves cases from objects that the real builder published with a stub compiler, then replays them
// in a scratch project whose stub runner reports what it was given. No session or game is needed.
// Set REND_FRACTARA_WASM to a fractara module to also replay it with the real runner.
// Usage: [REND_FRACTARA_WASM=<fractara.wasm>] node --test tests/preview-case-file.mjs
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  truncateSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createGameSync } from '../platform/web/game.mjs'
import { createBuilder } from '../tools/preview/build.mjs'
import * as real from '../tools/preview/case-file.mjs'
import { advance } from '../tools/preview/verify.mjs'

const source = path => fileURLToPath(new URL('../tools/preview/' + path, import.meta.url))
const MODULE = Buffer.from('0061736d01000000', 'hex')
const PIXELS = Buffer.from('89504e470d0a1a0a00', 'hex')
const ANY = 0xffffffff
const [THROW, HANG, EXIT, WRONG_MODE] = [101, 102, 103, 104]
const sha256 = data => createHash('sha256').update(data).digest('hex')

// The first draw count selects a fault.
const RUNNER = `
import { writeFileSync } from 'node:fs'
export function runCase(bytes, tape, options = {}) {
  writeFileSync(new URL('./ran', import.meta.url), '')
  const fault = tape.initial.draws
  if (fault === ${THROW}) throw new Error('step 0 hash \\u001b[2J\\u009b')
  if (fault === ${HANG}) for (;;);
  if (fault === ${EXIT}) process.exit(3)
  const mode = options.retry && fault !== ${WRONG_MODE} ? 'retry' : 'replay'
  return { ok: true, mode, matched: true, passed: false, bytes, tape, options, env: Object.keys(process.env) }
}
`
const FAKE_REND = `#!/bin/sh
echo "$(dirname "$0")/compiler"
`
const FAKE_COMPILER = `#!/bin/sh
if [ "$1" = --version ]; then echo 'blood fake'; exit; fi
for output; do :; done
printf '\\0asm\\1\\0\\0\\0' >"$output"
`

let root, objects, manifest, ran, saveCase, replayCase, sequence = 0

function put(path, data, mode) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data, { mode })
}

function png(width, height) {
  const data = Buffer.alloc(49)
  data.write('89504e470d0a1a0a0000000d49484452', 'hex')
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  data.write('0000000049454e44ae426082', 37, 'hex')
  return data
}

before(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'rend case ')))
  objects = join(root, 'objects')
  ran = join(root, 'tools/ran')
  put('rend', FAKE_REND, 0o755)
  put('compiler', FAKE_COMPILER, 0o755)
  for (const path of ['workspace.blood', 'package.lock', 'engine/package.blood', 'examples/wispwake/package.blood']) {
    put(path, path)
  }
  put('engine/src/a.blood', 'a')
  put('examples/wispwake/src/b.blood', 'b')
  put('engine/shaders/stage.vert', 'vert')
  put('engine/shaders/stage.frag', 'frag')
  put('examples/wispwake/assets/lake.png', png(16, 9))
  put('examples/wispwake/assets/atlas.png', png(1024, 512))
  put('examples/wispwake/assets/material.json', '{"water":1,"glow":1,"exposure":1,"hue":0.5}')
  manifest = await createBuilder({ root, dir: objects, native: false })()

  put('tools/case-runner.mjs', RUNNER)
  copyFileSync(source('case-file.mjs'), join(root, 'tools/case-file.mjs'))
  ;({ saveCase, replayCase } = await import(pathToFileURL(join(root, 'tools/case-file.mjs'))))
})

after(() => rmSync(root, { recursive: true, force: true }))

const frame = (tick, extra) => ({
  state: [3, tick, ...Array(30).fill(0)], paused: false, hash: 7, draws: 5, command: 0, activated: 0, ...extra,
})
const tape = (draws = 5) => ({
  initial: frame(0, { draws, activated: 2 }),
  steps: [
    { idle: 0, calls: [[1, 10, 84, 0, 0, 1]], after: frame(1, { paused: true }) },
    { idle: 9, calls: [[0, 8, 257, ANY, 1, 0], [0, 0, 0, 0, 0, 0]], after: frame(10) },
  ],
  expect: { bag: 0 },
})

function newImage() {
  const image = join(mkdtempSync(join(root, 'captures-')), `shot ${sequence++}.png`)
  writeFileSync(image, PIXELS)
  return image
}

async function save(extra) {
  const image = newImage()
  return { image, file: await saveCase({ dir: objects, manifest, image, tape: tape(), report: null, ...extra }) }
}

// Rewrites a case with a matching checksum, as someone forging one would.
function forge(file, change) {
  const { checksum, ...body } = JSON.parse(readFileSync(file, 'utf8'))
  change(body)
  writeFileSync(file, JSON.stringify({ ...body, checksum: sha256(JSON.stringify(body)) }))
}

test('a case alone hands the runner the exact module and tape', async () => {
  const noisy = tape()
  noisy.initial.key = noisy.steps[0].after.key = noisy.steps[0].note = 'secret-key'
  const image = newImage()
  const written = statSync(image).mtimeMs
  const file = await saveCase({
    dir: objects, manifest: { ...manifest, token: 'secret-key' }, image, tape: noisy, report: { ok: true, encounters: [] },
  })
  assert.equal(file, image + '.rendcase')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dirname(image)).length, 2, 'a draft was left behind')
  assert.deepEqual([readFileSync(image), statSync(image).mtimeMs], [PIXELS, written])

  const text = readFileSync(file, 'utf8')
  assert.doesNotMatch(text, /secret-key/)
  assert.ok(!text.includes(root), 'a portable case must not store paths')
  const saved = JSON.parse(text)
  assert.deepEqual(saved.manifest, manifest)
  assert.deepEqual(saved.assets.vert, { sha256: sha256('vert') })
  assert.deepEqual(saved.assets.atlas, { sha256: sha256(png(1024, 512)) })
  assert.deepEqual(saved.report, { ok: true, encounters: [] })
  assert.equal((await replayCase(file)).case.image, 'verified')

  const alone = join(mkdtempSync(join(root, 'moved-')), 'other name.rendcase')
  copyFileSync(file, alone)
  const { bytes, tape: played, options, env, ...result } = await replayCase(alone)
  assert.deepEqual(Buffer.from(bytes), MODULE)
  assert.deepEqual(played, tape())
  assert.deepEqual(options, {})
  assert.deepEqual(env, [], 'the worker can read the environment')
  assert.deepEqual(result, {
    ok: true, mode: 'replay', matched: true, passed: false,
    case: {
      file: alone, revision: manifest.revision, image: 'missing',
      recordedModule: sha256(MODULE), ranModule: sha256(MODULE), requests: [],
    },
  })
})

test('saving refuses anything it could not vouch for and leaves no file', async () => {
  const { image, file } = await save()
  const original = readFileSync(file)
  await assert.rejects(saveCase({ dir: objects, manifest, image, tape: tape() }), /EEXIST/)
  assert.deepEqual(readFileSync(file), original)
  assert.equal(readdirSync(dirname(image)).length, 2)

  const broken = mkdtempSync(join(root, 'broken-'))
  for (const name of readdirSync(objects).filter(name => !name.startsWith('.'))) copyFileSync(join(objects, name), join(broken, name))
  writeFileSync(join(broken, manifest.frag + '.frag'), 'other')
  const cases = [
    [{ dir: broken }, /frag asset does not match its name/],
    [{ dir: join(root, 'nowhere') }, /ENOENT/],
    [{ manifest: { ...manifest, game: '../../secret' } }, /bad game name/],
    [{ manifest: { ...manifest, game: 'a'.repeat(16) } }, /manifest does not match its revision/],
    [{ manifest: { ...manifest, material: [1, 1, 1, 1] } }, /manifest does not match its revision/],
    [{ tape: null }, /initial\.state/],
    [{ report: 'x'.repeat(256 * 1024) }, /report is over/],
  ]
  for (const [extra, message] of cases) {
    const image = newImage()
    await assert.rejects(saveCase({ dir: objects, manifest, image, tape: tape(), ...extra }), message)
    assert.equal(readdirSync(dirname(image)).length, 1)
  }
})

test('a malformed tape is refused when saving and when replaying, before any code runs', async () => {
  const cases = [
    [t => { t.initial.state.pop() }, /initial\.state must have 32 words/],
    [t => { t.initial.state[0] = 1 }, /schema 1, expected 3/],
    [t => { t.initial.state[4] = -1 }, /initial\.state\[4\]/],
    [t => { t.initial.paused = 1 }, /initial\.paused/],
    [t => { t.steps = [] }, /steps must be a list of 1 to 2048/],
    [t => { t.steps = Array(2049).fill(t.steps[0]) }, /steps must be a list/],
    [t => { t.steps[0] = null }, /steps\[0\]\.idle/],
    [t => { t.steps[1].idle = 7201 }, /steps\[1\]\.idle/],
    [t => { t.steps[1].idle = 0.5 }, /steps\[1\]\.idle/],
    [t => { t.steps = Array(11).fill({ ...t.steps[0], idle: 7200 }) }, /79211 ticks, the limit is 72000/],
    [t => { t.steps[0].calls = [] }, /calls must be a list of 1 to 16/],
    [t => { t.steps[0].calls = Array(17).fill([0, 0, 0, 0, 0, 0]) }, /calls must be a list of 1 to 16/],
    [t => { t.steps[0].calls[0].pop() }, /calls\[0\] must have 6 words/],
    [t => { t.steps[0].calls[0][0] = 9 }, /ticks must be a whole number from 0 to 8/],
    [t => { t.steps[0].calls[0][1] = 11 }, /op must be/],
    [t => { t.steps[0].calls[0][2] = '1' }, /x must be/],
    [t => { t.steps[0].calls[0][5] = 2 }, /paused must be a whole number from 0 to 1/],
    [t => { delete t.steps[1].after }, /steps\[1\]\.after\.state/],
    [t => { t.steps[1].after.hash = ANY + 1 }, /after\.hash/],
    [t => { delete t.expect }, /expect must be an object/],
    [t => { t.expect.ground = '3' }, /expect\.ground/],
  ]
  const { file } = await save()
  const original = readFileSync(file)
  rmSync(ran, { force: true })
  for (const [change, message] of cases) {
    const bad = tape()
    change(bad)
    await assert.rejects(save({ tape: bad }), message)
    writeFileSync(file, original)
    forge(file, body => change(body.tape))
    await assert.rejects(replayCase(file), message)
  }
  assert.ok(!existsSync(ran), 'recorded code ran')
})

test('damaged and forged cases are refused before any code runs', async () => {
  const edit = (file, change) => {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    change(saved)
    writeFileSync(file, JSON.stringify(saved))
  }
  const cases = [
    [file => edit(file, c => { c.tape.expect.bag = 9 }), /does not match its checksum/],
    [file => edit(file, c => { c.report = {} }), /does not match its checksum/],
    [file => truncateSync(file, 40), /JSON/],
    [file => writeFileSync(file, 'null'), /not a rend-live-case version 1/],
    [file => writeFileSync(file, '{"version":1,"before":{}}'), /not a rend-live-case version 1/],
    [file => forge(file, c => { c.version = 2 }), /not a rend-live-case version 1/],
    [file => truncateSync(file, 16 * 1024 * 1024 + 1), /is 16777217 bytes/],
    [file => { rmSync(file); mkdirSync(file) }, /is not a file/],
    [file => forge(file, c => { delete c.module }), /has no module/],
    [file => forge(file, c => { c.module.base64 = '' }), /module is 0 bytes/],
    [file => forge(file, c => { c.module.base64 = 'AAAA' }), /module does not match its checksum/],
    [file => forge(file, c => { c.manifest.vert = 'b'.repeat(16) }), /manifest does not match its revision/],
    [file => writeFileSync(file.replace(/\.rendcase$/, ''), 'other pixels'), /image next to the case does not match/],
  ]
  rmSync(ran, { force: true })
  for (const [damage, message] of cases) {
    const { file } = await save()
    damage(file)
    await assert.rejects(replayCase(file), message)
  }
  assert.ok(!existsSync(ran), 'recorded code ran')
  await assert.rejects(replayCase((await save()).image), /expected a \.rendcase file/)

  const { file } = await save()
  forge(file, c => { c.module.path = c.image.file = c.retryModule = '/etc/passwd' })
  const { bytes, case: checked } = await replayCase(file)
  assert.deepEqual(Buffer.from(bytes), MODULE, 'a path inside the case was used')
  assert.equal(checked.image, 'verified')
})

test('only the caller chooses a retry, a changed key or a benchmark', async () => {
  const { file } = await save()
  const candidate = join(root, 'candidate.wasm')
  const other = Buffer.concat([MODULE, Buffer.from([0, 1, 0])])
  writeFileSync(candidate, other)

  const retried = await replayCase(file, { retryModule: candidate })
  assert.equal(retried.mode, 'retry')
  assert.deepEqual(Buffer.from(retried.bytes), other)
  assert.deepEqual(retried.options, { retry: true })
  assert.deepEqual([retried.case.recordedModule, retried.case.ranModule], [sha256(MODULE), sha256(other)])
  const change = { step: 1, key: 65 }
  const changed = await replayCase(file, { change })
  assert.deepEqual([changed.options, Buffer.from(changed.bytes)], [{ retry: true, change }, MODULE])
  assert.deepEqual((await replayCase(file, { runs: 3 })).options, { runs: 3 })

  const cases = [
    [{ retryModule: 'candidate.wasm' }, /must be an absolute path/],
    [{ retryModule: join(root, 'missing.wasm') }, /ENOENT/],
    [{ change: null }, /change\.step/],
    [{ change: { step: 2, key: 65 } }, /change\.step must be a whole number from 0 to 1/],
    [{ change: { step: 0, key: 97 } }, /change\.key must be a whole number from 65 to 90/],
    [{ runs: 0 }, /runs must be a whole number from 1 to 100000/],
    [{ runs: 100_001 }, /runs must be/],
    [{ runs: 2, change }, /runs needs an exact replay/],
    [{ retry: true }, /unknown option retry/],
  ]
  for (const [options, message] of cases) await assert.rejects(replayCase(file, options), message)
})

test('a runner that throws, exits or answers for another mode is an error', async () => {
  const saved = async draws => (await save({ tape: tape(draws) })).file
  await assert.rejects(replayCase(await saved(THROW)), ({ message }) => {
    assert.match(message, /step 0 hash \?\[2J\?/)
    return true
  })
  await assert.rejects(replayCase(await saved(EXIT)), /exited without a result \(3\)/)
  await assert.rejects(replayCase(await saved(WRONG_MODE), { change: { step: 0, key: 65 } }), /did not return a retry result/)
})

test('a game that never returns is stopped at the deadline', { timeout: 20_000 }, async t => {
  const { file } = await save({ tape: tape(HANG) })
  rmSync(ran, { force: true })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const refused = assert.rejects(replayCase(file), /did not finish in 10 seconds/)
  while (!existsSync(ran)) await sleep(5) // imported before the mock, so it still waits
  t.mock.timers.tick(10_000)
  await refused
})

const wasm = process.env.REND_FRACTARA_WASM
const skip = !wasm ? 'REND_FRACTARA_WASM is not set' : !existsSync(source('case-runner.mjs')) && 'case-runner.mjs is missing'
test('the real runner replays a recording of the real module', { skip }, async () => {
  const bytes = readFileSync(wasm)
  const dir = mkdtempSync(join(root, 'real-'))
  for (const [name, extension] of [['vert', '.vert'], ['frag', '.frag'], ['lake', '.png'], ['atlas', '.png']]) {
    copyFileSync(join(objects, manifest[name] + extension), join(dir, manifest[name] + extension))
  }
  writeFileSync(join(dir, manifest.game + '.wasm'), bytes)

  const game = createGameSync(bytes)
  const pick = ({ state, paused, hash, draws, command, activated }) => ({ state, paused, hash, draws, command, activated })
  const play = (shown, [ticks, op, x, y, pointer, paused]) =>
    advance(game, shown, { ticks, op, x, y, pointer, paused, expected: ANY })
  let shown = play({ state: Array(32).fill(0), paused: false }, [0, 0, 0, 0, 0, 0])
  const initial = pick(shown)
  const fact = (receipt, tag, value, more = 0) => [0, 8, receipt * 256 + tag, value, more, 0]
  const inputs = [ // join, select the foe, throw, then hear that it was stunned
    [0, [fact(1, 2, 1, 5), fact(2, 4, 3, 40), fact(3, 5, 2, 4), fact(4, 6, 60, 60), fact(5, 7, 6)]],
    [20, [[0, 10, 'T'.charCodeAt(0), 0, 0, 0]]],
    [0, [[0, 10, 'B'.charCodeAt(0), 0, 0, 0]]],
    [3, [fact(6, 8, 2, 120)]],
  ]
  const steps = inputs.map(([idle, calls]) => {
    for (let left = idle; left > 0; left -= 8) shown = play(shown, [Math.min(left, 8), 0, 0, 0, 0, Number(shown.paused)])
    for (const call of calls) shown = play(shown, call)
    return { idle, calls, after: pick(shown) }
  })
  game.destroy()
  assert.equal(steps[2].after.command, 1, 'the recording must contain a request')

  const image = newImage()
  const file = await real.saveCase({ dir, manifest, image, tape: { initial, steps, expect: { bag: 0, ground: 0 } } })
  rmSync(dir, { recursive: true })
  rmSync(image)
  for (const options of [{}, { retryModule: wasm }]) {
    const result = await real.replayCase(file, options)
    assert.ok(result.ok && result.matched && result.passed, JSON.stringify(result))
    assert.deepEqual([result.steps, result.requests, result.tick], [4, 1, 23])
    assert.deepEqual(result.case.requests, [{ step: 2, tick: 20, serial: 1, command: 'throw', target: 2, editable: true }])
  }
})
