// The native update host against a stand-in for the installed executable. No window opens.
// Usage: node --test tests/ota-native.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { nativeHost, reclaimWindows } from '../platform/updates/native.mjs'
import { IDLE } from '../tools/preview/actions.mjs'

const TOKEN = /^[0-9a-f]{16}$/
const scratch = mkdtempSync(join(tmpdir(), 'rend-ota-test-'))
after(() => rm(scratch, { recursive: true, force: true }))

// Stands in for platform/desktop/main.c built with the interpreter. The game "module" is JSON that
// names its faults. SIGUSR2 is a device press, SIGHUP the close button, and SIGTERM goes unread.
const executable = `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const log = entry => appendFileSync(join(__dirname, 'log'), JSON.stringify(entry) + '\\n')
const say = message => process.stdout.write(JSON.stringify(message) + '\\n')
let game = null, token = '', art = {}, revision = '', held = false, paused = process.env.REND_START_PAUSED === '1'
let state = null
const fresh = () => [1, ...Array(31).fill(0)]
const frame = (id, extra) => say({ type: 'frame', id, revision, paused, state, hash: 7, draws: 1, activated: 0, command: 0, ...extra })
const need = (ok, error) => { if (!ok) throw new Error(error) }
const press = () => { if (game && !held) { state[4] = 1; state[5] = 9; frame(0) } }
process.on('SIGUSR2', press)
process.on('SIGHUP', () => process.exit(0))
process.on('SIGTERM', () => {})
log({ start: process.pid, dir: process.cwd() })
const perform = {
  LOAD(id, next, module, vert, frag, lake, atlas, ...material) {
    const opened = []
    const open = (slot, name, extension) => {
      need(/^[0-9a-f]{16}$/.test(name), 'bad token')
      if (art[slot] !== name) { readFileSync(name + '.' + extension); opened.push(slot) }
    }
    const code = module === token ? game : JSON.parse(readFileSync(module + '.wasm'))
    if (module !== token) opened.push('game')
    if (code.crash === 'load') process.kill(process.pid, 'SIGKILL')
    need(!code.broken, 'game module is invalid')
    need(!state || !(code.refuses?.includes(state[1])), 'restart required: status 4')
    open('vert', vert, 'vert'); open('frag', frag, 'frag'); open('lake', lake, 'png'); open('atlas', atlas, 'png')
    log({ load: next, opened, material: material.map(Number) })
    game = code; token = module; art = { vert, frag, lake, atlas }; revision = next
    state ??= fresh()
    frame(Number(id))
    if (code.pressAtBoot) press()
  },
  HOLD(id, wanted, sequence) {
    need(wanted === '0' || !sequence, 'HOLD takes a release only when it lets go')
    need(game, 'no revision is loaded')
    if (game.crash === 'hold') process.exit(3)
    held = wanted === '1'
    frame(Number(id))
  },
  RESTORE(id, wanted, pause, ...words) {
    need(held, 'RESTORE needs a held game')
    need(wanted === revision, 'RESTORE is for another revision')
    need(words[5] === '0', 'RESTORE has a held contact')
    need(!game.stubborn || state[1] < 100, 'cannot leave this state')
    state = words.map(Number); paused = pause === '1'
    if (game.forgets) state[2]++
    frame(Number(id))
  },
  CALL(id, ticks, op, x, y, pointer, expected, pause, capture) {
    need(game, 'no revision is loaded')
    if (game.hangs) { log({ hung: true }); for (;;); }
    if (game.crash === 'call') process.exit(3)
    if (capture === '1') writeFileSync(id + '.png', 'pixels')
    need(op !== '6', 'no suspend')
    need(op !== '3' || !game.clings, 'no cancel')
    state[1] += Number(ticks)
    if (op === '3') state[4] = state[5] = 0
    if (pause !== '2') paused = pause === '1'
    frame(Number(id))
  },
}
say({ type: 'ready' })
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const [kind, id, ...fields] = line.split(' ')
  log({ line: kind + (kind === 'HOLD' ? ' ' + fields.join(' ') : '') })
  if (kind === 'STOP') process.exit(0)
  try { perform[kind](id, ...fields) } catch (error) { say({ type: 'rejected', id: Number(id), revision, error: error.message }) }
}).on('close', () => process.exit(0))
`

const bytes = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
const material = glow => ({ hue: 0, exposure: 1.5, glow, water: 2 }) // not in the order of a load
let revisions = 0

function bundle(game = {}, { lake = 'lake', atlas = 'atlas', glow = 1, sequence = 1 } = {}) {
  const files = { game: bytes(game), lake: bytes(lake), atlas: bytes(atlas), material: bytes(material(glow)) }
  const described = Object.entries(files).map(([role, content]) =>
    [role, { sha256: createHash('sha256').update(content).digest('hex'), size: content.length }])
  const manifest = { sequence, files: Object.fromEntries(described) }
  return { revision: (++revisions).toString(16).padStart(16, 'a'), files, manifest }
}

function save(tick, paused = false) {
  const state = Array(32).fill(0)
  state[0] = 1
  state[1] = tick
  return { state, paused }
}
const saved = frame => ({ state: frame.state, paused: frame.paused })

/** Opens a host on its own copy of the executable and reads back what that did. */
async function open(t, options = {}) {
  const home = await mkdtemp(join(scratch, 'case-'))
  const binary = join(home, 'game')
  await writeFile(binary, executable)
  await chmod(binary, 0o755)
  const temp = join(home, 'temp')
  await mkdir(temp)
  const inputs = [], reasons = []
  const host = await nativeHost({
    binary, temp, vert: bytes('vertex'), frag: bytes('fragment'),
    onInput: frame => inputs.push(frame), onClose: reason => reasons.push(reason), ...options,
  })
  t.after(() => host.close())
  const log = () => readFileSync(join(home, 'log'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const starts = () => log().filter(entry => entry.start)
  const dir = () => join(temp, readdirSync(temp)[0])
  const files = () => readdirSync(dir()).sort()
  return {
    host, inputs, reasons, temp, log, starts, dir, files,
    lines: () => log().flatMap(entry => entry.line ?? []),
    loads: () => log().filter(entry => entry.load),
    signal: name => process.kill(starts().at(-1).start, name),
    contents: () => files().map(name => readFileSync(join(dir(), name), 'utf8')).sort(),
  }
}

async function until(check) {
  const deadline = performance.now() + 5000
  while (!check()) {
    if (performance.now() > deadline) assert.fail('Waited too long for ' + check)
    await turn()
  }
}

const alive = pid => { try { return process.kill(pid, 0) } catch { return false } }

test('the first install loads paused, holds, then shows the exact save', async t => {
  const app = await open(t)
  const wanted = save(41)
  const first = bundle({}, { glow: 0.5 })
  const frame = await app.host.install(first, wanted)
  assert.deepEqual(saved(frame), wanted)
  assert.equal(frame.revision, first.revision)
  assert.deepEqual(app.lines(), ['LOAD', 'HOLD 1', 'RESTORE'])
  assert.deepEqual(app.loads()[0].material, [2, 0.5, 1.5, 0])
  await app.host.release()
  assert.equal(app.lines().at(-1), 'HOLD 0 1')
})

test('only letting go names a release, and never one that failed', async t => {
  const app = await open(t)
  const named = () => app.lines().filter(line => line.startsWith('HOLD 0')).map(line => line.slice(7))
  const old = bundle({}, { sequence: 7 })
  await app.host.install(old, save(1))
  assert.deepEqual(named(), [], 'the first game is not confirmed yet')
  await app.host.release()

  const refused = saved(await app.host.hold())
  await assert.rejects(app.host.install(bundle({ broken: true }, { sequence: 8 }), refused), /game module is invalid/)
  await app.host.install(old, refused)
  await app.host.release()

  const shown = saved(await app.host.hold())
  await app.host.install(bundle({ name: 'shown' }, { sequence: 9 }), shown)
  await app.host.install(old, shown)
  await app.host.release()
  assert.deepEqual(named(), ['7', '7', '7'])

  const latest = Number.MAX_SAFE_INTEGER
  const next = bundle({ clings: true }, { sequence: latest })
  await app.host.install(next, saved(await app.host.hold()))
  await app.host.release()
  app.signal('SIGUSR2')
  await until(() => app.inputs.length)
  await assert.rejects(app.host.hold(), /no cancel/)
  assert.deepEqual(named().slice(3), [String(latest), String(latest)], 'a failed hold lets the same release go')
})

test('without a save the newborn game takes the requested pause and no early input', async t => {
  for (const paused of [false, true]) {
    const app = await open(t, { paused })
    const frame = await app.host.install(bundle({ pressAtBoot: true }), null)
    assert.deepEqual(saved(frame), { state: save(0).state, paused })
    assert.deepEqual(app.inputs, [])
  }
})

test('an update opens only what changed and keeps one revision for a rollback', async t => {
  const app = await open(t)
  const old = bundle({ name: 'old' })
  await app.host.install(old, save(1))
  await app.host.release()
  assert.equal(app.files().length, 5)

  const before = await app.host.hold()
  const next = bundle({ name: 'new' }, { glow: 0.25 })
  const sent = app.lines().length
  assert.deepEqual((await app.host.install(next, saved(before))).state, before.state)
  assert.deepEqual(app.lines().slice(sent), ['LOAD'], 'a held LOAD already presents the save')
  assert.deepEqual(app.loads()[1].opened, ['game'])
  assert.equal(app.files().length, 6)
  const probe = await app.host.call({ ...IDLE, ticks: 3 })
  assert.equal(probe.state[1], 4)

  const back = await app.host.install(old, saved(before))
  assert.deepEqual([back.revision, back.state], [old.revision, before.state])
  assert.deepEqual(app.loads()[2].opened, ['game'])
  await app.host.release()
  assert.equal(app.files().length, 5)
  assert.ok(app.files().every(name => TOKEN.test(name.split('.')[0])))
  assert.equal(app.starts().length, 1)
})

test('a released update removes the old files and any abandoned draft', async t => {
  const app = await open(t)
  const old = bundle({ name: 'old' })
  await app.host.install(old, save(1))
  await app.host.release()
  const held = saved(await app.host.hold())
  await app.host.install(bundle({ name: 'new' }, { lake: 'new lake', atlas: 'new atlas' }), held)
  assert.equal(app.files().length, 8) // both revisions and the shaders, until the release
  await writeFile(join(app.dir(), 'f'.repeat(16) + '.wasm.part'), 'half')
  await app.host.release()
  assert.deepEqual(app.contents(), ['fragment', 'new atlas', 'new lake', 'vertex', '{"name":"new"}'])

  // The old revision can still come back, from files written again.
  await app.host.install(old, held)
  await app.host.release()
  assert.deepEqual(app.contents(), ['atlas', 'fragment', 'lake', 'vertex', '{"name":"old"}'])
})

test('a refused bundle leaves the running game and its files alone', async t => {
  const app = await open(t)
  const old = bundle()
  await app.host.install(old, save(5))
  await app.host.release()
  const files = app.files()
  const held = await app.host.hold()
  await assert.rejects(app.host.install(bundle({ broken: true }), saved(held)), /game module is invalid/)
  assert.deepEqual(app.files(), files)
  await assert.rejects(app.host.install(bundle({ refuses: [5] }), saved(held)), /restart required/)
  assert.equal((await app.host.install(old, saved(held))).revision, old.revision)
  assert.deepEqual(app.loads().at(-1).opened, [])
  assert.equal((await app.host.release()).state[1], 5)
  assert.equal(app.starts().length, 1)
})

test('a failed first install can be followed by a good one', async t => {
  const app = await open(t)
  await assert.rejects(app.host.install(bundle({ broken: true }), null), /game module is invalid/)
  assert.equal((await app.host.install(bundle(), save(8))).state[1], 8)
  assert.equal(app.starts().length, 1)
  assert.deepEqual(app.reasons, [])
})

test('a game that alters the save is refused, and a new boot does not inherit its state', async t => {
  const app = await open(t)
  await assert.rejects(app.host.install(bundle({ forgets: true }), save(8)), /did not restore the exact save/)
  assert.deepEqual((await app.host.install(bundle(), null)).state, save(0).state)
  assert.equal(app.starts().length, 2)
})

test('a rollback works from a state that the old game refuses', async t => {
  for (const [candidate, starts] of [[{}, 1], [{ stubborn: true }, 2]]) {
    const app = await open(t)
    const old = bundle({ name: 'old', refuses: [108] })
    await app.host.install(old, save(100))
    await app.host.release()
    const held = await app.host.hold()
    // The stubborn candidate accepts the save only below tick 100, so start it there.
    const start = candidate.stubborn ? save(99) : saved(held)
    await app.host.install(bundle({ name: 'new', ...candidate }), start)
    await app.host.call({ ...IDLE, ticks: 8 })
    if (candidate.stubborn) await app.host.call({ ...IDLE, ticks: 1 })
    const back = await app.host.install(old, saved(held))
    assert.deepEqual([back.revision, back.state[1]], [old.revision, 100])
    assert.equal(app.starts().length, starts)
  }
})

test('a candidate that crashes is rolled back in a new window', async t => {
  for (const crash of ['load', 'hold', 'call']) {
    const app = await open(t)
    const old = bundle()
    await app.host.install(old, save(3))
    await app.host.release()
    const held = saved(await app.host.hold())
    const attempt = app.host.install(bundle({ crash }), held).then(() =>
      crash === 'hold' ? app.host.hold() : app.host.call(IDLE))
    await assert.rejects(attempt, /^Error: The game window stopped \((SIGKILL|exit 3)\)\.$/)
    const back = await app.host.install(old, held)
    assert.deepEqual([back.revision, saved(back)], [old.revision, held])
    await app.host.release()
    assert.deepEqual(app.reasons, [])
    assert.equal(app.starts().length, 2)
    assert.equal(app.files().length, 5)
  }
})

test('a candidate that hangs is killed and rolled back', async t => {
  const app = await open(t)
  const old = bundle()
  await app.host.install(old, save(3))
  await app.host.release()
  const held = saved(await app.host.hold())
  await app.host.install(bundle({ hangs: true }), held)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const probe = assert.rejects(app.host.call(IDLE), /took too long to present/)
  await until(() => app.log().some(entry => entry.hung))
  t.mock.timers.tick(15_000)
  await probe
  t.mock.timers.reset()
  const began = performance.now()
  assert.deepEqual(saved(await app.host.install(old, held)), held)
  assert.ok(performance.now() - began < 10_000, 'the rollback waited for the stuck game again')
  const [first, second] = app.starts()
  assert.equal(alive(first.start), false)
  assert.equal(alive(second.start), true)
  assert.deepEqual(app.reasons, [])
})

test('only device input in play reaches onInput, and a hold ends the press', async t => {
  const app = await open(t)
  await app.host.install(bundle(), save(2))
  await app.host.release()
  await app.host.call({ ...IDLE, ticks: 1 })
  assert.deepEqual(app.inputs, [])
  app.signal('SIGUSR2')
  await until(() => app.inputs.length)
  assert.equal(app.inputs[0].state[5], 9)
  const held = await app.host.hold()
  assert.deepEqual(held.state.slice(0, 6), [1, 3, 0, 0, 0, 0])
  app.signal('SIGUSR2')
  await app.host.install(bundle({ name: 'next' }), saved(held))
  await app.host.release()
  assert.equal(app.inputs.length, 1)
})

test('a capture returns the pixels and leaves no file, even when the call fails', async t => {
  const app = await open(t)
  await app.host.install(bundle(), save(2))
  const files = app.files()
  const frame = await app.host.call({ ...IDLE, capture: 1 })
  assert.equal(frame.png, 'data:image/png;base64,' + Buffer.from('pixels').toString('base64'))
  await assert.rejects(app.host.call({ ...IDLE, op: 6, capture: 1 }), /no suspend/)
  assert.deepEqual(app.files(), files)
})

test('bad requests and bundles never reach the window', async t => {
  const app = await open(t)
  const good = bundle()
  await app.host.install(good, save(2))
  await assert.rejects(app.host.call({ ...IDLE, x: '0\nSTOP' }), /Invalid x/)
  await assert.rejects(app.host.call({ ticks: 1 }), /Invalid op/)
  assert.equal((await app.host.call({ ...IDLE, id: 0, type: 'hold', revision: 'x' })).revision, good.revision)
  const lines = app.lines().length
  const swapped = { ...good, files: { ...good.files, lake: good.files.atlas } }
  await assert.rejects(app.host.install(swapped, save(2)), /lake bytes do not match/)
  await assert.rejects(app.host.install(bundle({}, { glow: 9 }), save(2)), /material glow must be a number from 0 to 4/)
  await assert.rejects(app.host.install({ ...good, revision: '../../../../evil' }, save(2)), /Invalid bundle revision/)
  for (const sequence of [undefined, null, 0, -1, 1.5, '3', '3\nSTOP', 2 ** 53]) {
    const numbered = { ...good, manifest: { ...good.manifest, sequence } }
    await assert.rejects(app.host.install(numbered, save(2)), /Invalid release sequence/)
  }
  await assert.rejects(app.host.install(good, { state: ['0\nSTOP', ...Array(31).fill(0)], paused: true }), /Invalid save/)
  await assert.rejects(app.host.install(good, { state: Array(32), paused: true }), /Invalid save/)
  await assert.rejects(app.host.install(good, undefined), /Invalid save/)
  assert.equal(app.lines().length, lines)
})

test('closing the window is final, and a crash in play is reported once', async t => {
  const closed = await open(t)
  await closed.host.install(bundle(), save(2))
  closed.signal('SIGHUP')
  await until(() => closed.reasons.length)
  await assert.rejects(closed.host.release(), /The game window closed\./)
  await assert.rejects(closed.host.install(bundle(), save(2)), /The game window closed\./)
  assert.equal(closed.starts().length, 1)

  const crashed = await open(t)
  await crashed.host.install(bundle(), save(2))
  await crashed.host.release()
  crashed.signal('SIGKILL')
  await until(() => crashed.reasons.length)
  await assert.rejects(crashed.host.hold(), /stopped \(SIGKILL\)/)
  assert.deepEqual(crashed.reasons, ['The game window stopped (SIGKILL).'])
})

test('close ends the process, removes the private directory and settles pending work', async t => {
  const app = await open(t)
  await app.host.install(bundle(), save(2))
  const [{ start, dir }] = app.starts()
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  const pending = [app.host.hold(), app.host.install(bundle(), save(2))].map(work => assert.rejects(work, /host is closed/))
  await Promise.all([app.host.close(), app.host.close(), ...pending])
  assert.equal(alive(start), false)
  assert.deepEqual(readdirSync(app.temp), [])
  await assert.rejects(app.host.call(IDLE), /host is closed/)
  assert.deepEqual(app.reasons, [])
})

test('a window that cannot open is a plain error with nothing left behind', async t => {
  const temp = await mkdtemp(join(scratch, 'none-'))
  const options = { temp, vert: bytes('v'), frag: bytes('f') }
  await assert.rejects(nativeHost({ ...options, binary: 'game' }), /absolute path/)
  await assert.rejects(nativeHost({ ...options, binary: join(temp, 'missing') }), /Could not open the game window.*ENOENT/)
  await assert.rejects(nativeHost({ ...options, binary: '/usr/bin/false' }), /Could not open the game window.*\(1\)/)
  assert.deepEqual(readdirSync(temp), [])
})

test('a killed shell leaves one private directory at most, and the next start removes it', async () => {
  const data = await mkdtemp(join(scratch, 'killed-'))
  const binary = join(data, 'game')
  await writeFile(binary, executable)
  await chmod(binary, 0o755)
  const shell = `
    import { nativeHost, reclaimWindows } from ${JSON.stringify(new URL('../platform/updates/native.mjs', import.meta.url))}
    const [binary, data] = process.argv.slice(1)
    const bytes = new Uint8Array(1)
    await nativeHost({ binary, temp: await reclaimWindows(data), vert: bytes, frag: bytes })
    process.kill(process.pid, 'SIGKILL')`
  const windows = join(data, 'windows')
  const orphans = [1, 2].map(() => {
    // The window shares stderr, so this also waits for the window to go.
    const { signal, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', shell, binary, data], { encoding: 'utf8' })
    assert.equal(signal, 'SIGKILL', stderr)
    const names = readdirSync(windows)
    assert.equal(names.length, 1)
    assert.equal(readdirSync(join(windows, names[0])).length, 2) // the shaders
    return names[0]
  })
  assert.notEqual(orphans[0], orphans[1])
  assert.equal(await reclaimWindows(data), windows)
  assert.deepEqual(readdirSync(windows), [])
  assert.equal((await stat(windows)).mode & 0o777, 0o700)
})

test('reclaiming removes only generated files and follows no link', async t => {
  const data = await mkdtemp(join(scratch, 'foreign-'))
  const windows = join(data, 'windows'), outside = join(data, 'outside')
  const token = 'a'.repeat(16)
  const generated = ['wasm', 'png', 'vert', 'frag', 'wasm.part'].map(extension => token + '.' + extension).concat('12.png')
  const foreign = ['notes.txt', 'shot.png', token + '.txt', 'f'.repeat(17) + '.png']
  const mixed = join(windows, 'rend-ota-Mixed1'), clean = join(windows, 'rend-ota-clean2')
  const others = ['rend-ota-longer1', 'rend-ota-a.b.c1', 'other'].map(name => join(windows, name))
  for (const dir of [outside, mixed, clean, ...others]) {
    await mkdir(dir, { recursive: true })
    for (const name of generated) await writeFile(join(dir, name), 'x')
  }
  for (const name of foreign) await writeFile(join(mixed, name), 'x')
  await mkdir(join(mixed, '7.png'))
  await symlink(join(outside, '12.png'), join(mixed, '8.png'))
  await symlink(outside, join(windows, 'rend-ota-linked'))
  await writeFile(join(windows, 'rend-ota-a1file'), 'x')

  const complaints = t.mock.method(console, 'error', () => {})
  await reclaimWindows(data)
  assert.deepEqual(readdirSync(windows).sort(),
    ['other', 'rend-ota-Mixed1', 'rend-ota-a.b.c1', 'rend-ota-a1file', 'rend-ota-linked', 'rend-ota-longer1'])
  assert.deepEqual(readdirSync(mixed).sort(), [...foreign, '7.png', '8.png'].sort())
  for (const dir of [outside, ...others]) assert.deepEqual(readdirSync(dir).sort(), [...generated].sort())
  assert.equal(complaints.mock.callCount(), 1)
  assert.match(complaints.mock.calls[0].arguments[0], /abandoned window directory\. ENOTEMPTY.*rend-ota-Mixed1/)
})

test('a linked or occupied windows path is refused', async () => {
  const outside = await mkdtemp(join(scratch, 'outside-'))
  await mkdir(join(outside, 'rend-ota-abc123'))
  for (const plant of [path => symlink(outside, path), path => writeFile(path, 'x')]) {
    const data = await mkdtemp(join(scratch, 'planted-'))
    await plant(join(data, 'windows'))
    await assert.rejects(reclaimWindows(data), /windows must be a directory, not a file or a link/)
  }
  assert.deepEqual(readdirSync(outside), ['rend-ota-abc123'])
})
