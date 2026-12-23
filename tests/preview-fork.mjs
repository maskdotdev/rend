// Drives `./rend live fork` through the real CLI in a scratch project that has no session,
// sources or build objects. The recordings come from the live verify command.
// Set REND_WASM to a wispwake module to play the real game too.
// Usage: [REND_WASM=<wispwake.wasm>] node --test tests/preview-fork.mjs
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGameSync, frameHash } from '../platform/web/game.mjs'
import { drive } from '../tools/preview/commands.mjs'
import { Target } from '../tools/preview/targets.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const real = { skip: process.env.REND_WASM ? false : 'REND_WASM is not set' }
const REVISION = '0123456789abcdef'
const ANY = 0xffffffff
const HANG = '0340 0c00 0b', TRAP = '00'
const manifest = { revision: REVISION, game: 'a'.repeat(16), material: [1, 1, 1, 0] }
let root, cli, temp

before(() => {
  root = mkdtempSync(join(tmpdir(), 'rend-fork-test-'))
  cli = join(root, 'tools/preview/cli.mjs')
  temp = join(root, 'tmp')
  mkdirSync(temp)
  for (const path of ['tools/preview', 'platform/web']) cpSync(join(project, path), join(root, path), { recursive: true })
})

after(() => rmSync(root, { recursive: true, force: true }))

// Code for smallModule that edits the supplied checkpoint and then draws it.
const HOLDS = {
  1: '2000 2000280214 360234', // down: held pointer = pointer
  2: '2000 4100 360234', // up: held pointer = 0
  4: '2000 4100 360224', // reset: tick = 0
}

// Keeps the state, adds the ticks, refuses a stale tick and draws one rectangle.
// An up activates control 1 and a cancel asks for a pause toggle.
// `faults` maps an operation number to code that it runs first.
function smallModule(faults = {}) {
  const size = n => n < 128 ? [n] : [n & 127 | 128, n >> 7]
  const section = (id, ...items) => {
    const body = [items.length, ...items.flat()]
    return [id, ...size(body.length), ...body]
  }
  const exported = (name, kind, index) => [name.length, ...Buffer.from(name), kind, index]
  const code = hex => {
    const body = [0, ...Buffer.from(hex.replace(/\s/g, ''), 'hex'), 0x0b]
    return [...size(body.length), ...body]
  }
  const broken = Object.entries(faults).map(([op, body]) => `2000280208 410${op} 46 0440 ${body} 0b`).join(' ')
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [0x60, 2, 0x7f, 0x7f, 1, 0x7f], [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]),
    ...section(3, [0], [1]),
    ...section(5, [0, 1]),
    ...section(7, exported('memory', 2, 0), exported('blood_alloc', 0, 0), exported('rend_frame', 0, 1)),
    ...section(10,
      code('418008 418020 2000 41a001 46 1b'), // size == 160 ? 1024 : 4096
      code(`${broken} 2000280218 417f 47 2000280218 2000280224 47 71 0440 4105 0f 0b
        2002 2000 4120 6a 418001 fc0a0000
        2002 4101 360200
        2002 2000280208 4102 46 36028401 2002 2000280208 4103 46 36028c01
        2002 2000280224 2000280204 6a 360204
        2002 4101 36028001 2002 4101 3602ac01 2002 4101 3602b001 4101`)),
  ])
}

// Plays a module the way a live host does, without any code from the fork.
function host(wasm) {
  const game = createGameSync(wasm)
  let state = Array(32).fill(0)
  let paused = 1
  return {
    close: () => game.destroy(),
    call({ ticks = 0, op = 0, x = 0, y = 0, pointer = 0, expected = ANY, paused: mode = 2 }) {
      if (mode !== 2) paused = mode
      const send = (...call) => {
        const output = game.frame(Uint32Array.of(2, ...call, paused, ...state))
        state = Array.from(output.subarray(0, 32))
        return output
      }
      let output = send(ticks, op, x, y, pointer, expected)
      const [activated, command, pauseRequest] = output.subarray(33, 36)
      if (pauseRequest) {
        paused ^= 1
        output = send(0, 0, 0, 0, 0, ANY)
      }
      return { state, paused: paused === 1, activated, command, draws: output[32], hash: frameHash(output) }
    },
  }
}

// Taps once, then saves the tick that live verify advances. Returns that frame and the host.
async function record(wasm) {
  const run = mkdtempSync(join(root, 'run-'))
  const objects = join(run, 'objects')
  mkdirSync(objects)
  writeFileSync(join(objects, manifest.game + '.wasm'), wasm)
  const live = host(wasm)
  const target = new Target('web', ({ id, capture, ...call }) => {
    const png = capture ? 'data:image/png;base64,iVBORw0KGgoA' : undefined
    target.receive({ type: 'frame', id, revision: REVISION, png, ...live.call(call) })
  }, () => {})
  const tapped = await drive({ op: 'tap', spirit: 1, target: 'web' }, [target], objects, manifest)
  assert.ok(tapped.ok, tapped.error)
  const { ok, error, frames: [frame] } = await drive({ op: 'verify', target: 'web' }, [target], objects, manifest)
  assert.ok(ok, error)
  return { file: frame.file, frame, live }
}

// Sends every request at once. Strings are sent as they are.
function fork(file, requests, status = 0) {
  const input = requests.map(request => (typeof request === 'string' ? request : JSON.stringify(request)) + '\n').join('')
  const result = spawnSync(process.execPath, [cli, 'live', 'fork', file], {
    cwd: root, env: { TMPDIR: temp }, input, encoding: 'utf8', timeout: 40000, maxBuffer: 64 * 1024 * 1024,
  })
  assert.equal(result.status, status, result.stderr + result.stdout)
  assert.deepEqual(readdirSync(temp), [], 'a fork left files behind')
  assert.equal(existsSync(join(root, '.rend')), false, 'a fork created preview state')
  return result.stdout.trimEnd().split('\n').map(line => JSON.parse(line))
}

const seen = ({ state, paused, activated, command, draws, hash }) => ({ state, paused, activated, command, draws, hash })
const step = ticks => ({ op: 'step', ticks })
const at = (op, x, y, pointer = 1) => ({ op, x, y, pointer })

test('malformed, stale and failed requests change nothing', async () => {
  const { file, frame } = await record(smallModule({ 5: TRAP }))
  const batch = (...actions) => ({ op: 'batch', actions })
  const cases = [
    ['{"op":', /JSON/], ['', /JSON/], ['null', /op must be/], ['[]', /op must be/], ['"step"', /op must be/],
    [{}, /op must be/], [{ op: 'toString' }, /op must be/], [{ op: ['step'] }, /Unknown live command/],
    [{ op: 'pause' }, /op must be/], [{ op: 'verify' }, /op must be/],
    [step(0), /Invalid step/], [step(9), /Invalid step/], [step('1'), /Invalid step/],
    [{ op: 'tap' }, /Invalid spirit/], [{ op: 'tap', spirit: 3 }, /Invalid spirit/],
    [{ op: 'tap', spirit: 1, pointer: 0 }, /Invalid pointer/], [{ op: 'down', x: 1.5, y: 2 }, /Invalid x/],
    [{ op: 'step', tick: 1 }, /step does not accept 'tick'/],
    [{ op: 'inspect', expected: -1 }, /Invalid tick/], [{ op: 'inspect', expected: null }, /Invalid tick/],
    ...['inspect', 'step', 'reset', 'rewind', 'cancel'].map(op => [{ op, expected: 9 }, /^stale input/]),
    [{ op: 'tap', spirit: 1, expected: 9 }, /^stale input/],
    [{ op: 'help-panel' }, /^game trapped/],
    [{ op: 'batch' }, /1 to 10000/], [batch(), /1 to 10000/], [{ op: 'batch', actions: 'ab' }, /1 to 10000/],
    [batch(...Array(10001).fill(step(1))), /1 to 10000/],
    [batch(step(1), batch(step(1))), /^actions\[1\]: op must be/],
    [batch(step(1), null), /^actions\[1\]: op must be/],
    [batch(step(1), step(9)), /^actions\[1\]: Invalid step/],
    [batch(step(1), step(2), { op: 'inspect', expected: 1 }), /^actions\[2\]: stale input/],
    [batch(step(1), { op: 'help-panel' }), /^actions\[1\]: game trapped/],
    [{ ...batch(step(1)), expected: 9 }, /^stale input/],
    [{ ...batch(step(1)), repeat: 2 }, /batch does not accept 'repeat'/],
    ...['none', '', null, true].map(draw => [{ ...batch(step(1)), draw }, /draw must be all or last/]),
    [{ ...step(1), draw: 'last' }, /step does not accept 'draw'/],
    [batch({ ...step(1), draw: 'last' }), /^actions\[0\]: step does not accept 'draw'/],
  ]
  const results = fork(file, cases.flatMap(([request]) => [request, { op: 'inspect', expected: 1 }]), 1)
  assert.equal(results.length, cases.length * 2)
  cases.forEach(([request, message], i) => {
    const [refused, unchanged] = results.slice(i * 2)
    assert.equal(refused.ok, false, JSON.stringify(request).slice(0, 200))
    assert.match(refused.error, message)
    assert.deepEqual(seen(unchanged), seen(frame))
  })
})

test('a fork starts from either file and expected ticks follow the game', async () => {
  const { file, frame } = await record(smallModule())
  for (const path of [file, file + '.json']) {
    const [start, moved, batched, back] = fork(path, [
      { op: 'inspect' },
      { ...step(8), expected: 1 },
      { op: 'batch', expected: 9, actions: [step(1), { ...step(2), expected: 10 }, { op: 'inspect', expected: 12 }] },
      { op: 'rewind', expected: 12 },
    ])
    assert.deepEqual(seen(start), seen(frame))
    assert.deepEqual([start.ok, start.revision, start.tick, start.score, start.paused], [true, REVISION, 1, 0, true])
    assert.deepEqual([moved.tick, batched.tick], [9, 12])
    assert.deepEqual(back, start)
  }
})

test('a damaged recording is refused in JSON before any request', async () => {
  const { file } = await record(smallModule())
  const recording = JSON.parse(readFileSync(file + '.json', 'utf8'))
  recording.after.hash ^= 1
  writeFileSync(file + '.json', JSON.stringify(recording))
  const [reply, ...rest] = fork(file, [{ op: 'inspect' }], 1)
  assert.equal(rest.length, 0)
  assert.equal(reply.ok, false)
  assert.match(reply.error, /Could not replay .*after hash/)
})

test('a module that hangs ends the fork even while stdin stays open', { timeout: 40000 }, async () => {
  const onReset = await record(smallModule({ 4: HANG }))
  const onStart = await record(smallModule())
  const recording = JSON.parse(readFileSync(onStart.file + '.json', 'utf8'))
  recording.module = hashed(smallModule({ 0: HANG }))
  writeFileSync(onStart.file + '.json', JSON.stringify(recording))

  await Promise.all([[onReset.file, 1], [onStart.file, 0]].map(async ([file, answered]) => {
    const child = spawn(process.execPath, [cli, 'live', 'fork', file], {
      cwd: root, env: { TMPDIR: temp }, timeout: 20000, killSignal: 'SIGKILL',
    })
    let out = '', err = ''
    child.stdout.on('data', data => { out += data })
    child.stderr.on('data', data => { err += data })
    child.stdin.on('error', () => {}) // the fork may already be gone
    child.stdin.write('{"op":"step"}\n{"op":"reset"}\n{"op":"inspect"}\n')
    const code = await new Promise(resolve => child.on('close', resolve))
    assert.equal(code, 1, err)
    const lines = out.trimEnd().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(lines.map(line => line.ok), [...Array(answered).fill(true), false])
    assert.match(lines.at(-1).error, /did not answer in 10 seconds/)
    assert.match(err, /^rend: .*did not answer in 10 seconds/)
  }))
})

function hashed(bytes) {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }
}

// Plays each batch from the same frame with both draw modes. Every reply, refused or not, and the
// frame that it leaves behind must match. Returns the replies.
function playBoth(file, batches, status) {
  const requests = batches.flatMap(batch => ['all', 'last'].flatMap(draw =>
    [{ op: 'rewind' }, step(1), { op: 'batch', ...batch, draw }, { op: 'inspect' }]))
  const results = fork(file, requests, status)
  assert.equal(results.length, requests.length)
  return batches.map((batch, i) => {
    const [, before, all, left, , , last, leftByLast] = results.slice(i * 8)
    assert.deepEqual(last, all, JSON.stringify(batch))
    assert.deepEqual(leftByLast, left, JSON.stringify(batch))
    if (!all.ok) assert.deepEqual(seen(left), seen(before), 'a refused batch moved the game')
    return all
  })
}

test('draw last refuses and rolls back exactly like draw all', async () => {
  const { file } = await record(smallModule({ 5: TRAP }))
  // Every batch starts at tick 2, and rewind returns to tick 1.
  const cases = [
    [{ expected: 9, actions: [step(1)] }, /^stale input/],
    [{ actions: [{ ...step(1), expected: 9 }, step(1)] }, /^actions\[0\]: stale input/],
    [{ actions: [step(1), { op: 'tap', spirit: 1, expected: 2 }, step(1)] }, /^actions\[1\]: stale input/],
    [{ actions: [step(1), { op: 'rewind', expected: 2 }, step(1)] }, /^actions\[1\]: stale input/],
    [{ actions: [step(1), { op: 'rewind', expected: 2 }] }, /^actions\[1\]: stale input/],
    [{ actions: [step(1), step(2), { op: 'inspect', expected: 2 }] }, /^actions\[2\]: stale input/],
    [{ actions: [step(1), { op: 'help-panel' }, step(1)] }, /^actions\[1\]: game trapped/],
    [{ actions: [step(1), { op: 'help-panel' }] }, /^actions\[1\]: game trapped/],
  ]
  playBoth(file, cases.map(([batch]) => batch), 1).forEach((reply, i) => {
    assert.equal(reply.ok, false)
    assert.match(reply.error, cases[i][1])
  })
  const accepted = playBoth(file, [
    { expected: 2, actions: [step(1)] },
    { expected: 2, actions: [step(8), { ...step(2), expected: 10 }, { op: 'inspect', expected: 12 }] },
    { actions: [step(8), { op: 'rewind', expected: 10 }, { ...step(2), expected: 1 }] },
    { actions: [step(8), { op: 'rewind', expected: 10 }] },
  ])
  assert.deepEqual(accepted.map(reply => reply.tick), [3, 12, 3, 1])
})

test('draw last follows holds, taps, pauses, resets and rewinds', async () => {
  const { file } = await record(smallModule(HOLDS))
  // Each action, and the tick, held pointer, pause mode and activation after it.
  const script = [
    [at('down', 1, 2, 4), 2, 4, true, 0],
    [step(3), 5, 4, true, 0],
    [at('up', 1, 2, 4), 5, 0, true, 1],
    [{ op: 'cancel' }, 5, 0, false, 0],
    [{ op: 'inspect' }, 5, 0, false, 0],
    [{ op: 'tap', spirit: 1 }, 5, 0, false, 1],
    [{ op: 'cancel' }, 5, 0, true, 0],
    [{ op: 'cancel' }, 5, 0, false, 0],
    [step(2), 7, 0, true, 0],
    [{ op: 'cancel' }, 7, 0, false, 0],
    [{ op: 'rewind' }, 1, 0, true, 0],
    [{ op: 'tap', spirit: 2 }, 1, 0, true, 1],
    [{ op: 'reset' }, 0, 0, true, 0],
    [step(1), 1, 0, true, 0],
    [at('down', 1, 2, 9), 1, 9, true, 0],
    [{ op: 'rewind' }, 1, 0, true, 0],
  ]
  // Ending after each action makes every one of them the drawn action once.
  const actions = script.map(([action]) => action)
  const replies = playBoth(file, actions.map((_, i) => ({ actions: actions.slice(0, i + 1) })))
  assert.deepEqual(replies.map(r => [r.tick, r.pointer, r.paused, r.activated]), script.map(([, ...after]) => after))
})

test('ten thousand actions fit in one batch', async t => {
  const wasm = real.skip ? smallModule() : readFileSync(process.env.REND_WASM)
  const { file } = await record(wasm)
  const actions = Array.from({ length: 10000 }, (_, i) => i % 2 ? step(8) : { op: 'tap', spirit: 1 + i % 4 / 2 })
  const time = requests => {
    const start = performance.now()
    const results = fork(file, requests)
    return [results.at(-1), performance.now() - start]
  }
  const [, idle] = time([{ op: 'inspect' }])
  const [last, busy] = time([{ op: 'batch', actions }])
  const [undrawn, quick] = time([{ op: 'batch', draw: 'last', actions }])
  assert.equal(last.tick, 1 + 5000 * 8)
  assert.deepEqual(undrawn, last)
  t.diagnostic(`${real.skip ? 'small' : 'real'} module: ${idle.toFixed(0)} ms to start and inspect, ` +
    `${(busy - idle).toFixed(0)} ms more for 5000 taps and 5000 steps, ` +
    `${(quick - idle).toFixed(0)} ms with draw last (canStep ${createGameSync(wasm).canStep})`)
})

test('draw last plays the real game exactly like draw all', real, async t => {
  const wasm = readFileSync(process.env.REND_WASM)
  t.diagnostic(`canStep ${createGameSync(wasm).canStep}`) // without it both modes draw everything
  const { file, frame } = await record(wasm)
  const tap = spirit => ({ op: 'tap', spirit })
  const pause = [at('down', 906, 48), at('up', 906, 48)]
  const script = [
    tap(2), step(8), at('down', 615, 290, 4), step(3), at('up', 615, 290, 4), // a hold across ticks
    at('down', 345, 290), { op: 'cancel' }, at('up', 345, 290),
    ...pause, { op: 'inspect' }, tap(1), ...pause, step(1), ...pause, // resumes, pauses, resumes
    { op: 'help-panel' }, step(8), tap(1), tap(1),
    at('down', 345, 290), { op: 'rewind' }, tap(2), { op: 'reset' }, tap(1), step(2), ...pause, { op: 'rewind' },
  ]
  // Ending after each action makes every one of them the drawn action once.
  const replies = playBoth(file, script.map((_, i) => ({ actions: script.slice(0, i + 1) })))
  assert.deepEqual([replies[0].score, replies[0].activated, replies[0].command], [200, 2, 2])
  assert.deepEqual([replies[3].held, replies[3].pointer, replies[4].score], [2, 4, 300])
  assert.deepEqual([9, 10, 13, 14, 16].map(i => replies[i].paused), [false, false, true, true, false])
  assert.deepEqual(seen(replies.at(-1)), seen(frame))

  const [stale] = playBoth(file, [{ actions: [tap(2), ...pause, { ...step(1), expected: 9 }, tap(1)] }], 1)
  assert.match(stale.error, /^actions\[3\]: stale input/)
})

test('the real game plays exactly as it does in a live host', real, async () => {
  const { file, frame, live } = await record(readFileSync(process.env.REND_WASM))
  const [down, up] = [1, 2].map(op => (x, y, pointer = 1) => ({ op, x, y, pointer }))
  // Each request, and the host calls a live client would make for it.
  const script = [
    [{ op: 'inspect' }, {}],
    [{ op: 'tap', spirit: 2 }, down(615, 290), up(615, 290)],
    [step(8), { ticks: 8, paused: 1 }],
    [at('down', 615, 290, 4), down(615, 290, 4)],
    [step(3), { ticks: 3, paused: 1 }],
    [at('up', 615, 290, 4), up(615, 290, 4)],
    [at('down', 345, 290), down(345, 290)],
    [{ op: 'cancel' }, { op: 3 }],
    [at('up', 345, 290), up(345, 290)],
    // The pause button resumes, and the frame shows the new mode.
    [at('down', 906, 48), down(906, 48)],
    [at('up', 906, 48), up(906, 48)],
    [{ op: 'inspect' }, {}],
    [step(1), { ticks: 1, paused: 1 }],
    // A tap while help is open closes help and never reaches the spirit.
    [{ op: 'help-panel' }, { op: 5 }],
    [step(8), { ticks: 8, paused: 1 }],
    [{ op: 'tap', spirit: 1 }, down(345, 290), up(345, 290)],
    [{ op: 'tap', spirit: 1 }, down(345, 290), up(345, 290)],
  ]
  const requests = script.map(([request]) => request)
  const expected = script.map(([, ...calls]) => seen(calls.map(call => live.call(call)).at(-1)))
  live.close()

  const results = fork(file, [
    ...requests, { op: 'reset' }, { op: 'tap', spirit: 1 }, { op: 'rewind' }, { op: 'batch', actions: requests },
    { op: 'batch', actions: [step(8), { op: 'reset' }, step(2), { op: 'rewind' }] },
  ])
  const played = results.slice(0, script.length)
  assert.deepEqual(played.map(seen), expected)
  const [fresh, tapped, rewound, batched, returned] = results.slice(script.length)

  assert.deepEqual([frame.state[1], frame.state[2]], [1, 100])
  assert.deepEqual([played[1].score, played[1].activated, played[1].command, played[1].next], [200, 2, 2, 2])
  assert.deepEqual([played[3].held, played[3].pointer, played[5].score], [2, 4, 300])
  assert.deepEqual([played[8].score, played[8].command], [300, 0])
  assert.deepEqual([played[9].paused, played[10].paused, played[10].activated, played[10].command], [true, false, 3, 0])
  assert.deepEqual([played[11].paused, played[12].paused], [false, true])
  assert.deepEqual([played[13].help, played[14].tick, played[15].help], [1, played[13].tick, 0])
  assert.deepEqual([played[15].score, played[15].command, played[16].score], [300, 0, 400])

  assert.deepEqual([fresh.tick, fresh.score, fresh.next, fresh.paused, tapped.score], [0, 0, 1, true, 100])
  assert.deepEqual(seen(rewound), seen(frame))
  assert.deepEqual(batched, played.at(-1))
  assert.deepEqual(returned, rewound)
})
