// Records a synthetic encounter from a Fractara module, then replays and retries it. No server is involved.
// Usage: REND_FRACTARA_WASM=<fractara.wasm> node --test tests/preview-case-runner.mjs
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createGameSync, frameHash } from '../platform/web/game.mjs'
import { runCase } from '../tools/preview/case-runner.mjs'

const ANY = 0xffffffff
const [HERO, MOB, LOOT, MOTES] = [11, 12, 13, 24]
const [BAG, PENDING, TARGET, STUN, SERIAL] = [2, 8, 9, 16, 21]
const [CLEAR, HERO_FACT, INVENTORY, MOB_FACT, HEALTH, READY, STUNNED, DROP, BAG_FACT] = [1, 2, 4, 5, 6, 7, 8, 9, 10]

const code = (name) => name.charCodeAt(0)
const key = (name) => [0, 10, code(name), 0, 0, 0]
const fact = (receipt, tag, y = 0, aux = 0) => [0, 8, receipt * 256 + tag, y, aux, 0]
const PICKED_UP = fact(9, BAG_FACT, MOTES)

const JOIN = [
  fact(1, CLEAR), fact(2, HERO_FACT, HERO, 5), fact(3, INVENTORY, 3, 40), fact(4, MOB_FACT, MOB, 4),
  fact(5, HEALTH, 60, 60), fact(6, READY, 6),
]
const PLAY = [
  { idle: 0, calls: JOIN },
  { idle: 5, calls: [key('T')] },
  { idle: 0, calls: [key('B')] },
  { idle: 13, calls: [fact(7, STUNNED, MOB, 120)] },
  { idle: 0, calls: [key('A')] },
  { idle: 20, calls: [fact(8, DROP, LOOT, MOTES)] },
  { idle: 0, calls: [key('P')] },
  { idle: 1, calls: [PICKED_UP] },
  { idle: 0, calls: [PICKED_UP] }, // delivered twice
  { idle: 0, calls: [[1, 0, 0, 0, 0, 1]] },
]
const [THROW, ATTACK, DUPLICATE, LAST] = [2, 4, 8, 9]
const TICKS = 5 + 13 + 20 + 1 + 1

// Acts as the host, without the code under test. Idle time goes one tick at a time.
function record(bytes, play, expect = { bag: MOTES, ground: 0 }) {
  const game = createGameSync(bytes)
  let state = Array(32).fill(0)
  let paused = 0
  const send = ([ticks, op, x, y, pointer, mode]) => {
    paused = mode
    const output = game.frame(Uint32Array.of(2, ticks, op, x, y, pointer, ANY, paused, ...state))
    state = Array.from(output.subarray(0, 32))
    return {
      state, paused: paused === 1, hash: frameHash(output), draws: output[32], activated: output[33], command: output[34],
    }
  }
  try {
    const initial = send([0, 0, 0, 0, 0, 0])
    const steps = play.map(({ idle, calls }) => {
      for (let i = 0; i < idle; i++) send([1, 0, 0, 0, 0, paused])
      return { idle, calls, after: calls.map(send).at(-1) }
    })
    return { initial, steps, expect }
  } finally {
    game.destroy()
  }
}

/** A copy of `tape` with other recorded state words after one step. */
function withState(tape, step, words) {
  const copy = structuredClone(tape)
  for (const [word, value] of Object.entries(words)) copy.steps[step].after.state[word] = value
  return copy
}

const path = process.env.REND_FRACTARA_WASM
const real = { skip: path ? false : 'REND_FRACTARA_WASM is not set' }
const bytes = path && new Uint8Array(readFileSync(path))
const encounter = path && record(bytes, PLAY)

test('a replay matches every step, and a repeated receipt adds nothing', real, () => {
  const saved = structuredClone(encounter)
  const { checks, ...result } = runCase(bytes, encounter)
  assert.deepEqual(result, {
    ok: true, mode: 'replay', matched: true, passed: true, steps: PLAY.length, requests: 3, tick: TICKS, bag: MOTES, ground: 0,
  })
  assert.equal(checks.length, 2)
  assert.equal(encounter.steps[DUPLICATE].after.state[BAG], MOTES)
  assert.deepEqual(encounter, saved, 'the tape was modified')
})

test('a replay can start at an activation with a request pending', real, () => {
  const initial = encounter.steps[THROW].after
  assert.ok(initial.activated && initial.command)
  const result = runCase(bytes, { ...encounter, initial, steps: encounter.steps.slice(THROW + 1) })
  assert.deepEqual([result.matched, result.passed, result.requests], [true, true, 2])
})

test('a reproduced failure is still a failure', real, () => {
  const early = { ...encounter, steps: encounter.steps.slice(0, 6) }
  const result = runCase(bytes, early)
  assert.deepEqual([result.ok, result.matched, result.passed], [true, true, false])
  assert.deepEqual(result.checks, [{ name: 'bag', expected: MOTES, actual: 0 }, { name: 'ground', expected: 0, actual: MOTES }])
  assert.equal(runCase(bytes, { ...early, expect: { ground: MOTES } }).passed, true)
  assert.equal(runCase(bytes, { ...early, expect: {} }).passed, false, 'no assertion can pass')
})

test('a replay names the first wrong step and field', real, () => {
  const late = withState(encounter, LAST, { [BAG]: 0 })
  assert.throws(() => runCase(bytes, withState(late, ATTACK, { [TARGET]: LOOT })),
    { message: `step ${ATTACK} state[9] target: replay ${MOB}, recorded ${LOOT}` })
  assert.throws(() => runCase(bytes, late), { message: `step ${LAST} state[2] bag: replay ${MOTES}, recorded 0` })

  for (const field of ['paused', 'activated', 'command', 'draws', 'hash']) {
    const wrong = structuredClone(encounter)
    const { after } = wrong.steps[THROW]
    after[field] = field === 'paused' ? !after.paused : (after[field] ^ 1) >>> 0
    assert.throws(() => runCase(bytes, wrong), { message: new RegExp(`^step ${THROW} ${field}: `) })
  }
  const skipped = structuredClone(encounter)
  skipped.steps[3].idle -= 1
  assert.throws(() => runCase(bytes, skipped), { message: /^step 3 state\[1\] tick: / })

  const refused = structuredClone(encounter)
  refused.steps[THROW].calls = [[0, 1, 5, 5, 0, 0]] // a press needs a pointer
  assert.throws(() => runCase(bytes, refused), { message: `step ${THROW} call 0 was refused: invalid request` })
})

test('a retry with the same requests runs to the end', real, () => {
  const same = runCase(bytes, encounter, { retry: true })
  assert.deepEqual([same.mode, same.ok, same.matched, same.passed, same.divergence], ['retry', true, true, true, undefined])

  // The recording holds what an older build did.
  const older = runCase(bytes, withState(withState(encounter, 3, { [STUN]: 7 }), LAST, { [BAG]: 0 }), { retry: true })
  assert.deepEqual([older.ok, older.matched, older.passed, older.steps], [true, false, true, PLAY.length])
  assert.deepEqual(older.divergence, { step: 3, field: 'state[16]', recorded: 7, proposed: 120 })
})

test('a retry withholds every reply once a request differs', real, () => {
  const wrongTarget = withState(encounter, THROW, { [TARGET]: LOOT })
  const { divergence, reason, ...result } = runCase(bytes, wrongTarget, { retry: true })
  assert.deepEqual(result, {
    ok: false, mode: 'retry', matched: false, passed: false, needsServer: true, withheld: 4, step: THROW,
    recorded: { serial: 1, pending: 1, target: LOOT }, proposed: { serial: 1, pending: 1, target: MOB },
    steps: THROW + 1, requests: 1, tick: 5, bag: 0, ground: 0,
  })
  assert.equal(divergence.step, THROW)

  for (const word of [SERIAL, PENDING]) {
    const stopped = runCase(bytes, withState(encounter, ATTACK, { [word]: 4 }), { retry: true })
    assert.deepEqual([stopped.needsServer, stopped.step, stopped.withheld], [true, ATTACK, 3])
  }
})

test('a changed key keeps its time and stops at a new request', real, () => {
  const change = (step, name) => runCase(bytes, encounter, { change: { step, key: code(name) } })
  const missing = change(THROW, 'I')
  assert.deepEqual([missing.mode, missing.needsServer, missing.step, missing.withheld], ['retry', true, THROW, 4])
  assert.deepEqual(missing.proposed, { serial: 0, pending: 0, target: 0 })
  assert.equal(missing.bag, 0)

  const reconnect = change(ATTACK, 'C')
  assert.deepEqual([reconnect.step, reconnect.withheld, reconnect.requests], [ATTACK, 3, 2])
  assert.deepEqual(reconnect.proposed, { serial: 2, pending: 4, target: 0 })

  const harmless = change(LAST, 'I')
  assert.deepEqual([harmless.ok, harmless.matched, harmless.passed, harmless.tick], [true, false, true, TICKS])
  assert.equal(harmless.divergence.step, LAST)
  assert.equal(change(ATTACK, 'A').matched, true)
  assert.throws(() => change(DUPLICATE, 'A'), /step 8 must have exactly one player call/)
})

test('a reply in the same step as a request is withheld too', real, () => {
  const mixed = (reply) => record(bytes, [...PLAY.slice(0, THROW), { idle: 0, calls: [key('B'), reply] }])
  const change = { step: THROW, key: code('I') }

  // This reply leaves the throw pending, so the end of the step still shows the recorded request.
  const unrelated = mixed(fact(7, HEALTH, 50, 60))
  assert.equal(runCase(bytes, unrelated, { retry: true }).matched, true)
  const stopped = runCase(bytes, unrelated, { change })
  assert.deepEqual([stopped.needsServer, stopped.step, stopped.steps, stopped.withheld], [true, THROW, THROW, 1])
  assert.deepEqual([stopped.recorded.serial, stopped.proposed.serial], [1, 0])

  // This one settles it. Its target is lost, so even an equal serial proves nothing.
  const settled = mixed(fact(7, STUNNED, MOB, 120))
  assert.equal(runCase(bytes, settled).matched, true)
  const unknown = runCase(bytes, settled, { retry: true })
  assert.deepEqual([unknown.needsServer, unknown.withheld], [true, 1])
  assert.match(unknown.reason, /does not show which request/)
})

test('headless runs repeat the whole case', real, () => {
  const { matched, passed, benchmark } = runCase(bytes, encounter, { runs: 100 })
  assert.deepEqual([matched, passed, benchmark.runs, benchmark.ticks], [true, true, 100, TICKS])
  assert.ok(benchmark.totalMs > 0 && benchmark.p50Ms <= benchmark.p95Ms)
  for (const options of [{ retry: true }, { change: { step: THROW, key: code('I') } }]) {
    assert.throws(() => runCase(bytes, encounter, { ...options, runs: 2 }), /only available in replay mode/)
  }
})

test('a malformed case is refused before its module loads', () => {
  const frame = { state: [3, ...Array(31).fill(0)], paused: false, hash: 1, draws: 1, command: 0, activated: 0 }
  const step = { idle: 0, calls: [key('T')], after: frame }
  const tape = { initial: frame, steps: [step], expect: {} }
  const load = (value, options) => () => runCase(new Uint8Array(), value, options)
  assert.throws(load(tape), WebAssembly.CompileError)

  const steps = (...changes) => ({ ...tape, steps: changes.map((change) => ({ ...step, ...change })) })
  const wrong = [
    [undefined, /initial.state must be/],
    [{ ...tape, initial: { ...frame, state: [3] } }, /initial.state must be a list of 32/],
    [{ ...tape, initial: { ...frame, state: frame.state.with(0, 1) } }, /schema 1, expected 3/],
    [{ ...tape, initial: { ...frame, paused: 0 } }, /initial.paused/],
    [steps(), /steps must be a list of 1 to 2048/],
    [steps(...Array(2049).fill({})), /steps must be a list/],
    [steps({ idle: 7201 }), /steps\[0\].idle/],
    [steps(...Array(11).fill({ idle: 7200 })), /total ticks/],
    [steps({ calls: [] }), /steps\[0\].calls must be a list of 1 to 16/],
    [steps({ calls: Array(17).fill(key('T')) }), /steps\[0\].calls/],
    [steps({}, { calls: [[9, 0, 0, 0, 0, 0]] }), /steps\[1\].calls\[0\] ticks/],
    [steps({ calls: [[0, 11, 0, 0, 0, 0]] }), /calls\[0\] op/],
    [steps({ calls: [[0, 8, -1, 0, 0, 0]] }), /must be u32/],
    [steps({ calls: [[0, 0, 0, 0, 0, 2]] }), /calls\[0\] paused/],
    [steps({ after: { ...frame, hash: '1' } }), /steps\[0\].after.hash/],
    [steps({ after: { ...frame, state: frame.state.with(4, 1.5) } }), /u32 words/],
    [{ ...tape, expect: undefined }, /expect must be an object/],
    [{ ...tape, expect: { bags: 1 } }, /does not accept 'bags'/],
    [{ ...tape, expect: { bag: -1 } }, /expect.bag/],
  ]
  for (const [value, message] of wrong) assert.throws(load(value), { message })
  for (const [options, message] of [
    [{ runs: 0 }, /runs must be/], [{ runs: 100_001 }, /runs must be/],
    [{ change: { step: 1, key: 65 } }, /change.step/], [{ change: { step: 0, key: 97 } }, /change.key/],
  ]) assert.throws(load(tape, options), { message })
})
