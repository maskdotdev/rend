// Plays a recorded case offline. Call it from a worker with a deadline: a module may never return.
// Replay requires the recorded results. Retry gives the same inputs to a candidate, and stops
// before the next recorded input once the candidate asks the server for something else.
import { INPUT_WORDS, createGameSync } from '../../platform/web/game.mjs'
import { advance } from './verify.mjs'

const MAX_STEPS = 2048
const MAX_CALLS = 16
const MAX_IDLE = 7200
const MAX_CASE_TICKS = 72_000
const MAX_CALL_TICKS = 8
const MAX_RUNS = 100_000

// Words of docs/preview-protocol.md.
const ABI = 2
const SCHEMA = 3
const ANY_TICK = 0xffffffff
const STATE_WORDS = 32
const STATE_AT = 8 // in the input
const [ACTIVATED_AT, COMMAND_AT, PAUSE_REQUEST_AT] = [33, 34, 35] // in the output

const [TICK, BAG, GROUND, PENDING, TARGET, SERIAL, RECEIPT] = [1, 2, 3, 8, 9, 21, 22]
const NAMES = {
  [TICK]: 'tick', [BAG]: 'bag', [GROUND]: 'ground', [PENDING]: 'pending', [TARGET]: 'target',
  [SERIAL]: 'serial', [RECEIPT]: 'receipt',
}
const ASSERTED = { bag: BAG, ground: GROUND }

// A recorded call is [ticks, op, x, y, pointer, paused].
const CALL_WORDS = 6
const OP = 1
const [FACT, KEY] = [8, 10] // KEY is also the last operation
const STEPPED_FIELDS = ['activated', 'command']
const DRAWN_FIELDS = ['paused', ...STEPPED_FIELDS, 'draws', 'hash']

/** Runs `tape` on the module in `bytes`. Throws on a bad case, a refused input or a failed replay. */
export function runCase(bytes, tape, options = {}) {
  const { change, runs } = options
  const retry = Boolean(options.retry || change)
  checkTape(tape)
  if (runs !== undefined) {
    integer(runs, 1, MAX_RUNS, 'runs')
    if (retry) throw new Error('runs is only available in replay mode')
  }
  const steps = change ? changeKey(tape.steps, change) : tape.steps
  const game = createGameSync(bytes)
  try {
    if (!game.canStep) throw new Error('the game must export rend_step')
    const result = play(game, { ...tape, steps }, retry)
    return runs === undefined ? result : { ...result, benchmark: benchmark(game, tape, runs) }
  } finally {
    game.destroy()
  }
}

function play(game, { initial, steps, expect }, retry) {
  const mode = retry ? 'retry' : 'replay'
  const input = new Uint32Array(INPUT_WORDS)
  let frame = initial
  let recorded = initial
  let requests = 0
  let divergence

  const take = (next) => {
    if (next.state[SERIAL] > frame.state[SERIAL]) requests++
    frame = next
  }
  const summary = (played) => ({
    steps: played, requests, tick: frame.state[TICK], bag: frame.state[BAG], ground: frame.state[GROUND],
    ...(divergence && { divergence }),
  })
  // `from` is the first call of this step that was not delivered.
  const stop = (step, from, original, reason) => ({
    ok: false, mode, matched: false, passed: false, needsServer: true, step, reason,
    withheld: countFacts(steps[step].calls.slice(from)) + steps.slice(step + 1).reduce((n, s) => n + countFacts(s.calls), 0),
    recorded: original, proposed: requestOf(frame),
    ...summary(from < steps[step].calls.length ? step : step + 1),
  })

  for (const [i, { idle, calls, after }] of steps.entries()) {
    if (idle > 0) {
      take(attempt(`step ${i} idle`, () => {
        load(input, frame)
        pass(game, input, idle)
        return { state: Array.from(input.subarray(STATE_AT)), paused: frame.paused }
      }))
    }
    let answered = false
    for (const [j, call] of calls.entries()) {
      if (retry && call[OP] === FACT) {
        const known = openRequest(recorded, steps[i], j)
        if (!known) return stop(i, j, requestOf(after), 'the recording does not show which request was open before this reply')
        if (!mayAnswer(known, requestOf(frame), answered)) return stop(i, j, known, 'the request changed')
        answered = true
      }
      take(attempt(`step ${i} call ${j}`, () => draw(game, frame, call)))
    }

    const difference = compare(frame, after, DRAWN_FIELDS)
    if (difference && !retry) throw mismatch(`step ${i}`, difference)
    if (difference) divergence ??= { step: i, field: difference.field, recorded: difference.recorded, proposed: difference.actual }
    if (retry && !sameRequest(requestOf(frame), requestOf(after))) {
      return stop(i, calls.length, requestOf(after), 'the request changed')
    }
    recorded = after
  }

  const checks = Object.entries(expect).map(([name, expected]) => ({ name, expected, actual: frame.state[ASSERTED[name]] }))
  // A case without assertions has not passed any.
  const passed = checks.length > 0 && checks.every(({ expected, actual }) => expected === actual)
  return { ok: true, mode, matched: !divergence, passed, ...summary(steps.length), checks }
}

/**
 * Repeats a replayed case without drawing. Every run compares the state after every step.
 * The loop must not allocate, or garbage collection shows up in the times.
 */
function benchmark(game, { initial, steps }, runs) {
  const input = new Uint32Array(INPUT_WORDS)
  load(input, initial)
  const first = input.slice()
  const state = input.subarray(STATE_AT)
  const times = new Float64Array(runs)
  const start = performance.now()
  for (let run = 0; run < runs; run++) {
    const began = performance.now()
    input.set(first)
    for (let i = 0; i < steps.length; i++) {
      const { idle, calls, after } = steps[i]
      pass(game, input, idle)
      let output
      for (let j = 0; j < calls.length; j++) output = simulate(game, input, calls[j])
      if (!matches(state, output, after)) {
        const stepped = { state, activated: output[ACTIVATED_AT], command: output[COMMAND_AT] }
        throw mismatch(`headless run ${run} step ${i}`, compare(stepped, after, STEPPED_FIELDS))
      }
    }
    times[run] = performance.now() - began
  }
  const totalMs = performance.now() - start
  times.sort()
  const percentile = (p) => times[Math.ceil(runs * p) - 1]
  return { runs, ticks: countTicks(steps), totalMs, p50Ms: percentile(0.5), p95Ms: percentile(0.95) }
}

function draw(game, frame, [ticks, op, x, y, pointer, paused]) {
  const next = advance(game, frame, { ticks, op, x, y, pointer, expected: ANY_TICK, paused })
  if (next.paused !== Boolean(paused)) throw new Error('the game asked for a pause')
  return next
}

function load(input, { state, paused }) {
  input.set([ABI, 0, 0, 0, 0, 0, ANY_TICK, Number(paused)])
  input.set(state, STATE_AT)
}

// Makes the call in `input` and moves its state ahead. The result is only valid until the next call.
function send(game, input) {
  const output = game.step(input)
  if (output[PAUSE_REQUEST_AT] !== 0) throw new Error('the game asked for a pause')
  for (let i = 0; i < STATE_WORDS; i++) input[STATE_AT + i] = output[i]
  return output
}

function simulate(game, input, call) {
  input[1] = call[0]
  input[2] = call[1]
  input[3] = call[2]
  input[4] = call[3]
  input[5] = call[4]
  input[7] = call[5]
  return send(game, input)
}

// Keeps the pause mode in `input`.
function pass(game, input, idle) {
  input[2] = input[3] = input[4] = input[5] = 0
  for (let left = idle; left > 0; left -= MAX_CALL_TICKS) {
    input[1] = Math.min(left, MAX_CALL_TICKS)
    send(game, input)
  }
}

const requestOf = ({ state }) => ({ serial: state[SERIAL], pending: state[PENDING], target: state[TARGET] })
const sameRequest = (a, b) => a.serial === b.serial && a.pending === b.pending && a.target === b.target
const isPlayer = (call) => call[OP] !== FACT
const countFacts = (calls) => calls.filter((call) => !isPlayer(call)).length
const countTicks = (steps) =>
  steps.reduce((sum, { idle, calls }) => sum + idle + calls.reduce((n, [ticks]) => n + ticks, 0), 0)

/**
 * The recorded request before call `index`. Only the end of a step is recorded, so this is null when
 * the player may have made a request earlier in the step and the end no longer shows it.
 */
function openRequest(before, { calls, after }, index) {
  const [start, end] = [requestOf(before), requestOf(after)]
  if (start.serial === end.serial || !calls.slice(0, index).some(isPlayer)) return start
  return end.pending !== 0 && !calls.slice(index).some(isPlayer) ? end : null
}

// An earlier reply in the same step may already have settled the request.
function mayAnswer(known, proposed, answered) {
  return sameRequest(known, proposed) || (answered && known.serial === proposed.serial && proposed.pending === 0)
}

/** Whether `compare` with STEPPED_FIELDS would find no difference. */
function matches(state, output, after) {
  const recorded = after.state
  for (let i = 0; i < STATE_WORDS; i++) if (state[i] !== recorded[i]) return false
  return output[ACTIVATED_AT] === after.activated && output[COMMAND_AT] === after.command
}

function compare(actual, recorded, fields) {
  for (let i = 0; i < STATE_WORDS; i++) {
    if (actual.state[i] !== recorded.state[i]) {
      const field = `state[${i}]` + (NAMES[i] ? ' ' + NAMES[i] : '')
      return { field, actual: actual.state[i], recorded: recorded.state[i] }
    }
  }
  for (const field of fields) {
    if (actual[field] !== recorded[field]) return { field, actual: actual[field], recorded: recorded[field] }
  }
  return null
}

const mismatch = (where, { field, actual, recorded }) =>
  new Error(`${where} ${field}: replay ${actual}, recorded ${recorded}`)

function attempt(where, run) {
  try {
    return run()
  } catch (error) {
    throw new Error(`${where} was refused: ${error.message}`, { cause: error })
  }
}

function changeKey(steps, { step, key }) {
  integer(step, 0, steps.length - 1, 'change.step')
  if (![13, 27, 49, 50].includes(key)) integer(key, 'A'.charCodeAt(0), 'Z'.charCodeAt(0), 'change.key')
  const { calls } = steps[step]
  if (calls.filter(isPlayer).length !== 1) throw new Error(`step ${step} must have exactly one player call to change`)
  // Its ticks and pause mode stay, so that later steps keep their time.
  const changed = calls.map((call) => isPlayer(call) ? [call[0], KEY, key, 0, 0, call[5]] : call)
  return steps.with(step, { ...steps[step], calls: changed })
}

const isWord = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff

function integer(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}, got ${value}`)
  }
}

function list(value, min, max, name) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new Error(`${name} must be a list of ${min === max ? min : `${min} to ${max}`}`)
  }
}

function checkTape(tape) {
  checkFrame(tape?.initial, 'initial')
  list(tape.steps, 1, MAX_STEPS, 'steps')
  for (const [i, step] of tape.steps.entries()) {
    const name = `steps[${i}]`
    integer(step?.idle, 0, MAX_IDLE, name + '.idle')
    list(step.calls, 1, MAX_CALLS, name + '.calls')
    for (const [j, call] of step.calls.entries()) checkCall(call, `${name}.calls[${j}]`)
    checkFrame(step.after, name + '.after')
  }
  integer(countTicks(tape.steps), 0, MAX_CASE_TICKS, 'total ticks')

  const { expect } = tape
  if (expect === null || typeof expect !== 'object' || Array.isArray(expect)) throw new Error('expect must be an object')
  for (const [name, value] of Object.entries(expect)) {
    if (!Object.hasOwn(ASSERTED, name)) throw new Error(`expect does not accept '${name}'`)
    integer(value, 0, 0xffffffff, 'expect.' + name)
  }
}

function checkCall(call, name) {
  list(call, CALL_WORDS, CALL_WORDS, name)
  const [ticks, op, x, y, pointer, paused] = call
  integer(ticks, 0, MAX_CALL_TICKS, name + ' ticks')
  integer(op, 0, KEY, name + ' op')
  integer(paused, 0, 1, name + ' paused')
  if (![x, y, pointer].every(isWord)) throw new Error(`${name} x, y and pointer must be u32`)
}

function checkFrame(frame, name) {
  list(frame?.state, STATE_WORDS, STATE_WORDS, name + '.state')
  if (!Array.from(frame.state).every(isWord)) throw new Error(`${name}.state must hold u32 words`)
  if (frame.state[0] !== SCHEMA) throw new Error(`${name} has state schema ${frame.state[0]}, expected ${SCHEMA}`)
  if (typeof frame.paused !== 'boolean') throw new Error(`${name}.paused must be a boolean`)
  for (const field of ['hash', 'draws', 'command', 'activated']) {
    if (!isWord(frame[field])) throw new Error(`${name}.${field} must be a u32`)
  }
}
