// Forks saved schema 3 frames through the real CLI, in a scratch project with no session or server.
// Set REND_FRACTARA_WASM to a fractara module to play the real encounter too.
// Usage: [REND_FRACTARA_WASM=<fractara.wasm>] node --test tests/preview-encounter-fork.mjs
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGameSync, frameHash } from '../platform/web/game.mjs'
import { drive } from '../tools/preview/commands.mjs'
import { Target } from '../tools/preview/targets.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const REVISION = '0123456789abcdef'
const ANY = 0xffffffff
const manifest = { revision: REVISION, game: 'a'.repeat(16), material: [1, 1, 1, 0] }
const [DOWN, UP, RESET, FACT, RESIZE, KEY] = [1, 2, 4, 8, 9, 10]
const TALL = { op: RESIZE, x: 390, y: 844 }
const BAD_DRAW_TICK = 7

// The checkpoint words, read from the game's own source.
const source = readFileSync(join(project, 'examples/fractara/src/state.blood'), 'utf8')
const fields = source.match(/pub struct State\s*\{([^}]*)\}/)[1].matchAll(/(\w+): (?:u32|bool) =/g)
const NAMES = ['schema', ...Array.from(fields, match => match[1])]
const word = Object.fromEntries(NAMES.map((name, i) => [name, i]))

let root
before(() => {
  root = mkdtempSync(join(tmpdir(), 'rend-encounter-fork-test-'))
  for (const path of ['tools/preview', 'platform/web']) cpSync(join(project, path), join(root, path), { recursive: true })
})
after(() => rmSync(root, { recursive: true, force: true }))

// A few lines of the encounter, as WebAssembly. B asks for bolas once, and a reset only asks.
// A fact writes `y` to checkpoint word `x`, so a forged one could change anything.
// It draws one rectangle, except at BAD_DRAW_TICK, where the packet has an unknown kind.
function smallModule(schema = 3) {
  const uleb = n => n < 128 ? [n] : [n & 127 | 128, ...uleb(n >>> 7)]
  const sleb = n => n >= -64 && n < 64 ? [n & 127] : [n & 127 | 128, ...sleb(n >> 7)]
  const num = n => [0x41, ...sleb(n)]
  const input = i => [0x20, 0, 0x28, 2, ...uleb(i * 4)]
  const output = i => [0x20, 2, 0x28, 2, ...uleb(i * 4)]
  const set = (i, value) => [0x20, 2, ...value, 0x36, 2, ...uleb(i * 4)]
  const op2 = code => (a, b) => [...a, ...b, code]
  const [equal, differ, add, times, and] = [0x46, 0x47, 0x6a, 0x6c, 0x71].map(op2)
  const when = (condition, ...body) => [...condition, 0x04, 0x40, ...body.flat(), 0x0b]
  const [tick, op, x, y, pointer, expected] = [1, 2, 3, 4, 5, 6].map(input)
  const outputSize = [0x20, 3]
  const isOp = n => equal(op, num(n))
  const raise = i => set(i, add(output(i), num(1)))
  const { held, pending, target, serial, mob, distance } = word
  const drawing = differ(outputSize, num(40))

  const section = (id, ...items) => {
    const body = [items.length, ...items.flat()]
    return [id, ...uleb(body.length), ...body]
  }
  const exported = (name, kind, index) => [name.length, ...Buffer.from(name), kind, index]
  const code = (...body) => {
    const bytes = [0, ...body.flat(), 0x0b]
    return [...uleb(bytes.length), ...bytes]
  }
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [0x60, 2, 0x7f, 0x7f, 1, 0x7f], [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]),
    ...section(3, [0], [1]),
    ...section(5, [0, 1]),
    ...section(7, exported('memory', 2, 0), exported('blood_alloc', 0, 0), exported('rend_frame', 0, 1),
      ...(schema === 3 ? [exported('rend_step', 0, 1)] : [])),
    ...section(10,
      // The input buffer has 160 bytes.
      code(num(1024), num(4096), equal([0x20, 0], num(160)), 0x1b),
      code(
        when(and(differ(expected, num(-1)), differ(expected, input(9))), num(5), 0x0f),
        [0x20, 2], add([0x20, 0], num(32)), num(128), [0xfc, 0x0a, 0, 0],
        set(0, num(schema)),
        set(1, add(output(1), tick)),
        when(isOp(DOWN), set(held, num(2)), set(held + 1, pointer)),
        when(isOp(UP), set(held, num(0)), set(held + 1, num(0))),
        when(isOp(RESET), set(pending, num(5)), set(target, num(0)), raise(serial)),
        when(isOp(FACT), add([0x20, 2], times(x, num(4))), y, 0x36, 2, 0),
        when(isOp(KEY), set(distance, x),
          when(and(equal(x, num(66)), equal(output(pending), num(0))),
            set(pending, num(1)), set(target, output(mob)), raise(serial))),
        set(32, drawing), set(33, isOp(UP)), set(35, num(0)),
        ...(schema === 3
          ? [set(34, output(pending)), set(36, num(960)), set(37, num(540))]
          : [set(34, num(0)), set(36, num(0)), set(37, num(0))]),
        when(drawing, set(40, times(equal(output(1), num(BAD_DRAW_TICK)), num(9))), set(43, num(1)), set(44, num(1))),
        num(1))),
  ])
}

// Plays a module the way a live host does, without any code from the fork.
function host(wasm, calls) {
  const game = createGameSync(wasm)
  let state = Array(32).fill(0)
  let paused = 1
  const call = ({ ticks = 0, op = 0, x = 0, y = 0, pointer = 0, expected = ANY, paused: mode = 2 }) => {
    if (mode !== 2) paused = mode
    const output = game.frame(Uint32Array.of(2, ticks, op, x, y, pointer, expected, paused, ...state))
    state = Array.from(output.subarray(0, 32))
    const [draws, activated, command] = output.subarray(32)
    return { state, paused: paused === 1, activated, command, draws, hash: frameHash(output) }
  }
  for (const item of calls) call(item)
  return call
}

// Saves the frame that `live verify` makes after `calls`. Returns its path and the live host.
async function record(wasm, calls = []) {
  const run = mkdtempSync(join(root, 'run-'))
  const objects = join(run, 'objects')
  mkdirSync(objects)
  writeFileSync(join(objects, manifest.game + '.wasm'), wasm)
  const live = host(wasm, calls)
  const target = new Target('web', ({ id, capture, ...call }) => {
    const png = capture ? 'data:image/png;base64,iVBORw0KGgoA' : undefined
    target.receive({ type: 'frame', id, revision: REVISION, png, ...live(call) })
  }, () => {})
  const { ok, error, frames: [frame] } = await drive({ op: 'verify', target: 'web' }, [target], objects, manifest)
  assert.ok(ok, error)
  return { file: frame.file, frame, live }
}

function fork(file, requests, status = 0) {
  const result = spawnSync(process.execPath, [join(root, 'tools/preview/cli.mjs'), 'live', 'fork', file], {
    cwd: root, env: {}, input: requests.map(request => JSON.stringify(request) + '\n').join(''),
    encoding: 'utf8', timeout: 40000, maxBuffer: 64 * 1024 * 1024,
  })
  assert.equal(result.status, status, result.stderr + result.stdout)
  assert.equal(existsSync(join(root, '.rend')), false, 'a fork created preview state')
  const replies = result.stdout.trimEnd().split('\n').map(line => JSON.parse(line))
  assert.equal(replies.length, requests.length)
  return replies
}

const seen = ({ state, paused, activated, command, draws, hash }) => ({ state, paused, activated, command, draws, hash })
const inspect = { op: 'inspect' }, rewind = { op: 'rewind' }, reset = { op: 'reset' }
const key = name => ({ op: 'key', key: name })
const step = ticks => ({ op: 'step', ticks })
const contact = (op, { x, y }, pointer = 1) => ({ op, x, y, pointer })
const batch = (actions, draw = 'all') => ({ op: 'batch', draw, actions })

// Writes checkpoint words of the small module.
const write = values => Object.entries(values).map(([name, y]) => ({ op: FACT, x: word[name], y }))
const FIGHT = write({ status: 1, mob: 12, hp: 60, bag: 3 })

test('a saved encounter opens from either file with its own field names', async () => {
  assert.equal(NAMES.length, 32)
  const values = Object.fromEntries(NAMES.slice(2).map((name, i) => [name, 100 + i]))
  const { file, frame } = await record(smallModule(), write({ ...values, suspended: 1, pending: 2 }))
  for (const path of [file, file + '.json']) {
    const [reply] = fork(path, [inspect])
    assert.deepEqual(seen(reply), seen(frame))
    // On a reply, `error` always means that the fork refused a request.
    for (const [name, i] of Object.entries(word)) assert.equal(reply[name === 'error' ? 'error_code' : name], frame.state[i], name)
    assert.deepEqual([reply.ok, reply.revision, reply.width, reply.height, reply.server], [true, REVISION, 960, 540, 'none'])
    assert.deepEqual(reply.request, { kind: 'attack', target: values.target, serial: values.serial, from: 'recording' })
    for (const name of ['score', 'streak', 'help', 'rounds', 'progress', 'next', 'error']) assert.ok(!(name in reply), name)
  }
})

test('keys and contacts reach the game', async () => {
  const { file } = await record(smallModule(), FIGHT)
  const spot = { x: 495, y: 242 }
  const replies = fork(file, [
    key('T'), key('Enter'), key('Esc'), key('1'), { ...key('A'), expected: 1 },
    contact('down', spot, 4), step(2), contact('up', spot, 4), contact('down', spot), rewind,
  ])
  assert.deepEqual(replies.slice(0, 5).map(reply => reply.distance), [84, 13, 27, 49, 65])
  assert.deepEqual(replies.slice(5).map(({ tick, held, pointer, activated }) => [tick, held, pointer, activated]),
    [[1, 2, 4, 0], [3, 2, 4, 0], [3, 0, 0, 1], [3, 2, 1, 0], [1, 0, 0, 0]])
})

test('a request stays pending and a reset only asks', async () => {
  const { file, frame } = await record(smallModule(), FIGHT)
  const [start, asked, twice, waited, again, back] = fork(file, [inspect, key('B'), key('B'), step(8), reset, rewind])
  assert.equal(start.request, null)
  assert.deepEqual(asked.request, { kind: 'bolas', target: 12, serial: 1, from: 'fork' })
  assert.deepEqual(seen(twice), seen(asked), 'a repeated key sent a second request')
  assert.deepEqual([waited.tick, waited.request], [9, asked.request])
  assert.deepEqual(again.request, { kind: 'reset', target: 0, serial: 2, from: 'fork' })
  for (const reply of [asked, waited, again]) {
    assert.deepEqual([reply.status, reply.mob, reply.hp, reply.bag, reply.server], [1, 12, 60, 3, 'none'])
  }
  assert.deepEqual(back, start)
  assert.deepEqual(seen(back), seen(frame))

  // A request that was already waiting keeps its origin until the fork makes a new one.
  const waiting = await record(smallModule(), [...FIGHT, { op: KEY, x: 66 }])
  assert.deepEqual(fork(waiting.file, [step(1), reset, rewind]).map(reply => reply.request.from), ['recording', 'fork', 'recording'])
})

test('forged server results and bad requests change nothing', async () => {
  const { file, frame } = await record(smallModule(), [...FIGHT, { op: KEY, x: 66 }])
  const noServer = /^op must be .*no server/
  const cases = [
    ...['fact', 'call', 'redeliver', 'resolve', 'encounter', 'tap', 'resume', 'toString', FACT, null]
      .map(op => [{ op, x: word.bag, y: 24, pointer: 0 }, noServer]),
    [{ op: ['fact'] }, noServer], [{ op: ['key'], key: 'B' }, /Unknown live command/],
    [{ ...key('B'), x: word.bag }, /key does not accept 'x'/], [{ ...key('B'), ticks: 1 }, /key does not accept 'ticks'/],
    [{ ...inspect, state: frame.state }, /inspect does not accept 'state'/],
    [{ ...inspect, request: null }, /inspect does not accept 'request'/],
    [{ ...reset, receipt: 9 }, /reset does not accept 'receipt'/],
    ...[undefined, 'b', '3', 'ESC', 66, ['B']].map(name => [key(name), /Invalid key/]),
    [{ ...key('T'), expected: 9 }, /^stale input/], [{ ...reset, expected: 9 }, /^stale input/],
  ]
  const requests = cases.flatMap(([request]) => [request, batch([key('T'), request]), batch([key('T'), request, step(1)], 'last'), inspect])
  const replies = fork(file, requests, 1)
  cases.forEach(([request, message], i) => {
    const [alone, all, last, left] = replies.slice(i * 4)
    const text = JSON.stringify(request)
    assert.deepEqual([alone.ok, all.ok, last.ok], [false, false, false], text)
    assert.match(alone.error, message)
    assert.equal(all.error, `actions[1]: ${alone.error}`, text)
    assert.equal(last.error, all.error, text)
    assert.deepEqual(seen(left), seen(frame), text)
  })
})

test('a batch without intermediate draws ends on the same frame', async () => {
  const { file } = await record(smallModule(), FIGHT)
  const script = [
    key('T'), step(3), contact('down', { x: 1, y: 2 }), step(1), contact('up', { x: 1, y: 2 }), key('B'), key('B'),
    { ...step(4), expected: 5 }, reset, rewind, key('Enter'),
  ]
  // Ending after each action makes every one of them the drawn action once.
  const requests = script.flatMap((_, i) => ['all', 'last'].flatMap(draw => [rewind, batch(script.slice(0, i + 1), draw)]))
  const replies = fork(file, requests).filter((_, i) => i % 2)
  script.forEach((_, i) => assert.deepEqual(replies[i * 2 + 1], replies[i * 2], `after action ${i}`))

  // Only draw all looks at the bad packet on the way.
  const passing = [step(BAD_DRAW_TICK - 1), step(1)]
  const [drawn, undrawn] = fork(file, [batch(passing), batch(passing, 'last')], 1)
  assert.match(drawn.error, /^actions\[0\]: draw 0: unknown kind 9/)
  assert.deepEqual([undrawn.ok, undrawn.tick], [true, BAD_DRAW_TICK + 1])
})

test('forks of one recording do not share a world', async () => {
  const { file, frame } = await record(smallModule(), FIGHT)
  const saved = readFileSync(file + '.json')
  const first = fork(file, [key('B'), step(8)])
  assert.deepEqual(fork(file, [key('B'), step(8)]), first)
  assert.deepEqual(seen(fork(file, [inspect])[0]), seen(frame))
  assert.deepEqual(readFileSync(file + '.json'), saved)
})

test('a schema 1 fork keeps its own actions and fields', async () => {
  const { file } = await record(smallModule(1))
  const [start, tapped, refused] = fork(file, [inspect, { op: 'tap', spirit: 1 }, key('B')], 1)
  assert.deepEqual([start.ok, start.score, start.next, tapped.activated], [true, 0, 0, 1])
  for (const name of ['request', 'server', 'width', 'height', 'bag']) assert.ok(!(name in start), name)
  assert.match(refused.error, /^op must be inspect, tap, .*, or batch outside a batch$/)
})

// The real encounter. The handles and amounts are made up, and the recording host supplies them.
const wasm = process.env.REND_FRACTARA_WASM
const real = { skip: wasm ? false : 'REND_FRACTARA_WASM is not set' }
const [MOB, LOOT, MOTES] = [12, 13, 24]
const fact = (receipt, tag, y = 0, pointer = 0) => ({ op: FACT, x: receipt * 256 + tag, y, pointer })
const ONLINE = [
  fact(1, 1), fact(2, 2, 11, 5), fact(3, 3, 90, 100), fact(4, 4, 3, 40), fact(5, 5, MOB, 4), fact(6, 6, 60, 60), fact(7, 7, 6),
]
const PRESS = { T: 84, B: 66 }
const STUNNED = [...ONLINE, { op: KEY, x: PRESS.T }, { op: KEY, x: PRESS.B }, fact(8, 8, MOB, 120)]
const DROPPED = [...STUNNED, fact(9, 9, LOOT, MOTES)]
const FOE = { x: 247, y: 355 }

test('the real encounter waits for a server at every step', real, async () => {
  const bytes = readFileSync(wasm)
  const [PANEL_MAP, PANEL_TARGET] = [0, 2]
  const results = ({ status, hp, bag, ground, phase, receipt }) => ({ status, hp, bag, ground, phase, receipt })
  const cases = [
    [[TALL, ...ONLINE], [contact('down', FOE), contact('up', FOE), key('Enter')], 'bolas', MOB],
    [STUNNED, [key('A')], 'attack', MOB],
    [DROPPED, [key('P')], 'pickup', LOOT],
    [ONLINE, [key('C')], 'reconnect', 0],
    [DROPPED, [reset], 'reset', 0],
  ]
  for (const [setup, actions, kind, target] of cases) {
    const { file, frame } = await record(bytes, setup)
    const [start, ...replies] = fork(file, [inspect, ...actions, step(8), rewind])
    assert.deepEqual(seen(start), seen(frame), kind)
    const [asked, waited, back] = replies.slice(-3)
    assert.equal(start.request, null, kind)
    assert.deepEqual(asked.request, { kind, target, serial: start.serial + 1, from: 'fork' })
    assert.deepEqual([waited.request, waited.tick], [asked.request, start.tick + 8])
    for (const reply of [asked, waited]) assert.deepEqual(results(reply), results(start), kind)
    assert.deepEqual(back, start)
  }

  const { file } = await record(bytes, [TALL, ...ONLINE])
  const [start, target, closed] = fork(file, [inspect, key('T'), key('Esc')])
  assert.deepEqual([start.width, start.height, start.tall], [390, 844, 1])
  assert.deepEqual([target.panel, target.selected, closed.panel, closed.selected], [PANEL_TARGET, MOB, PANEL_MAP, 0])
})

test('the real encounter plays as in a live host, one by one or in a batch', real, async () => {
  const { file, live } = await record(readFileSync(wasm), ONLINE)
  const spot = { x: 495, y: 242 }
  const script = [
    [contact('down', spot, 4), { op: DOWN, ...spot, pointer: 4 }],
    [step(3), { ticks: 3, paused: 1 }],
    [contact('up', spot, 4), { op: UP, ...spot, pointer: 4 }],
    [key('Esc'), { op: KEY, x: 27 }],
    [key('T'), { op: KEY, x: PRESS.T }],
    [key('B'), { op: KEY, x: PRESS.B }],
    [key('B'), { op: KEY, x: PRESS.B }],
    [step(8), { ticks: 8, paused: 1 }],
    [{ op: 'help-panel' }, { op: 5 }],
    [reset, { op: RESET }],
  ]
  const actions = script.map(([action]) => action)
  const expected = script.map(([, call]) => seen(live(call)))
  const replies = fork(file, [...actions, rewind, batch(actions), rewind, batch(actions, 'last')])
  assert.deepEqual(replies.slice(0, script.length).map(seen), expected)
  const [, all, , last] = replies.slice(script.length)
  assert.deepEqual(seen(all), expected.at(-1))
  assert.deepEqual(last, all)
})
