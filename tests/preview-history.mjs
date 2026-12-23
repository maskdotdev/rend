import test from 'node:test'
import assert from 'node:assert/strict'
import { History } from '../tools/preview/history.mjs'
import { IDLE } from '../tools/preview/actions.mjs'

function shown(tick, revision = "a") {
  const state = new Array(32).fill(0)
  state[0] = 3
  state[1] = tick
  return { state, revision, paused: false, hash: tick, draws: 1, command: 0, activated: 0 }
}

test('history keeps timer gaps, actual touches and scripted steps in presentation order', () => {
  const history = new History()
  history.accept(shown(77))
  const touch = [0, 1, 20, 71, 2, 0]
  history.accept(shown(93), null, [touch])
  const end = { ...shown(95), paused: true }
  history.accept(end, { ...IDLE, ticks: 2, paused: 1 })
  const { tape, boundary } = history.save(end)
  assert.equal(boundary, 'join')
  assert.equal(tape.initial.state[1], 77)
  assert.deepEqual(tape.steps.map(s => [s.idle, s.calls]), [[16, [touch]], [0, [[2, 0, 0, 0, 0, 1]]]])
  history.accept(end, { ...IDLE, op: 3 })
  assert.deepEqual(history.save(end).tape.steps.at(-1).calls, [[0, 3, 0, 0, 0, 1]])
  assert.equal(tape.steps.length, 2)
})

test('later frames cannot silently complete a case from an older revision', () => {
  const history = new History()
  history.accept(shown(0))
  history.accept(shown(1), IDLE)
  const next = shown(1, 'b')
  history.accept(next)
  assert.throws(() => history.save(next), /changed/)
  history.accept(next, IDLE)
  assert.throws(() => history.save(shown(1)), /changed/)
  const { boundary, tape } = history.save(next)
  assert.equal(boundary, 'reload')
  assert.equal(tape.steps.length, 1)
})

test('an unknown or malformed input cuts the trail instead of guessing', () => {
  for (const bad of [undefined, [], [[]], [[9, 0, 0, 0, 0, 1]], [[0, 10, 65, 0, 0, 2]],
                     [[0, 0, 0, -1, 0, 0]], [[0, 11, 0, 0, 0, 0]]]) {
    const history = new History()
    history.accept(shown(0))
    history.accept(shown(1), null, bad)
    history.accept(shown(2), IDLE)
    const { boundary, tape } = history.save(shown(2))
    assert.equal(boundary, 'unknown input')
    assert.equal(tape.initial.state[1], 1)
    assert.equal(tape.steps.length, 1)
  }
})

test('the oldest retained step always has a complete checkpoint', () => {
  const history = new History()
  history.accept(shown(0))
  for (let i = 1; i <= 3000; i++) history.accept(shown(i), IDLE)
  const { boundary, tape } = history.save(shown(3000))
  assert.equal(boundary, 'retention limit')
  assert.equal(tape.steps.length, 2048)
  assert.equal(tape.initial.state[1], 3000 - 2048)
  assert.equal(tape.steps[0].after.state[1], 3001 - 2048)
  history.accept(shown(20000), IDLE)
  history.accept(shown(20001), IDLE)
  assert.equal(history.save(shown(20001)).boundary, 'clock gap')
})

test('polling a still scene preserves input, repeated facts and pause changes', () => {
  const history = new History()
  const frame = shown(0)
  history.accept(frame)
  for (let i = 0; i < 500; i++) history.accept(frame, IDLE)
  history.accept(frame, null, [[0, 2, 123, 456, 1, 0]])
  const fact = { ...IDLE, op: 8, x: 266, y: 24 }
  history.accept(frame, fact)
  history.accept(frame, fact)
  const paused = { ...frame, paused: true }
  history.accept(paused, { ...IDLE, paused: 1 })
  assert.deepEqual(history.save(paused).tape.steps.map(s => s.calls[0][1]), [0, 2, 8, 8, 0])
  assert.throws(() => history.save(frame), /changed/)
  assert.throws(() => history.save({ ...paused, command: 1 }), /changed/)
  const changed = { ...paused, state: paused.state.with(2, 24) }
  assert.throws(() => history.save(changed), /changed/)
})

test('ticks are consumed before suspend and after resume within one presentation', () => {
  const history = new History()
  const before = shown(1)
  history.accept(before)
  before.state[1] = 900
  const calls = [[2, 6], [4, 0], [2, 7], [1, 0]].map(start => [...start, 0, 0, 0, 0])
  history.accept(shown(7), null, calls)
  calls[0][1] = 8
  const { tape } = history.save(shown(7))
  assert.equal(tape.initial.state[1], 1)
  assert.equal(tape.steps[0].idle, 3)
  assert.equal(tape.steps[0].calls[0][1], 6)
})

test('retention also counts ticks the suspended guest declined', () => {
  const history = new History()
  const sleeping = shown(5)
  sleeping.state[10] = 1
  history.accept(sleeping)
  const batch = Array(16).fill([8, 0, 0, 0, 0, 1])
  for (let i = 0; i < 1000; i++) history.accept(sleeping, null, batch)
  const { tape, boundary } = history.save(sleeping)
  assert.equal(boundary, 'retention limit')
  assert.equal(tape.steps.length, Math.floor(72000 / 128))
})
