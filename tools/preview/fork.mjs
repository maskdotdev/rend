// Playtests a disposable copy of a saved frame. It has no clock, session or display, and writes
// nothing. The game stays open in a worker, so a module that never returns cannot hang the command.
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { INPUT_WORDS, createGameSync } from '../../platform/web/game.mjs'
import { release, translate } from './actions.mjs'
import { STATE, advance, verifyGame } from './verify.mjs'

const LIMIT_MS = 10_000
const MAX_ACTIONS = 10_000
// Words of docs/preview-protocol.md. The state follows the pause mode in the input.
const ABI = 2
const [PAUSED, STATE_AT, PAUSE_REQUEST] = [7, 8, 35]
const KEEP_PAUSE = 2
// What each action accepts besides `op` and `expected`.
const FIELDS = {
  inspect: [], tap: ['spirit', 'pointer'], down: ['x', 'y', 'pointer'], up: ['x', 'y', 'pointer'],
  cancel: ['pointer'], 'help-panel': [], step: ['ticks'], reset: [], rewind: [],
}

// Fractara is the only game with checkpoint schema 3. A fork of it has no server, so a request
// stays pending. Its actions are all a player's, and none can carry a server fact.
const ENCOUNTER_SCHEMA = 3
const { tap: _spirits, ...SHARED_FIELDS } = FIELDS
const ENCOUNTER_FIELDS = { ...SHARED_FIELDS, key: ['key'] }
// The checkpoint words, in the order of examples/fractara/src/state.blood.
// Its `error` is a code from the server. In a reply, `error` says why the fork refused a request.
const ENCOUNTER_STATE = [
  'schema', 'tick', 'bag', 'ground', 'held', 'pointer', 'panel', 'selected', 'pending', 'target', 'suspended',
  'status', 'mob', 'loot', 'hp', 'max_hp', 'stun', 'life', 'max_life', 'bolas', 'gold', 'serial', 'receipt', 'hero',
  'level', 'enemy_level', 'feedback', 'age', 'phase', 'error_code', 'distance', 'tall',
]
const REQUEST_KINDS = ['none', 'bolas', 'attack', 'pickup', 'reconnect', 'reset']

if (!isMainThread) play(workerData)

function play({ bytes, frame }) {
  const game = createGameSync(bytes)
  const proof = verifyGame(game, frame.before, frame.call, frame.after)
  // Receipts leave out the stage size.
  const saved = { ...frame.after, width: proof.width, height: proof.height }
  const encounter = saved.state[0] === ENCOUNTER_SCHEMA
  const fields = encounter ? ENCOUNTER_FIELDS : FIELDS
  let current = saved
  const input = new Uint32Array(INPUT_WORDS)
  // Each step holds the host calls of one action. Only a complete request replaces the frame.
  // Parse in the worker. Copying one JSON line is much cheaper than cloning
  // thousands of planned actions, each with its own array of host calls.
  parentPort.on('message', line => {
    let request, steps
    try {
      request = JSON.parse(line)
      steps = request?.op === 'batch' ? planBatch(request, fields) : [plan(request, fields)]
    } catch (error) {
      parentPort.postMessage({ ok: false, error: error.message })
      return
    }
    let next = current
    let index = 0
    // The last action always draws, so it returns the same frame either way.
    const undrawn = request.draw === 'last' && game.canStep ? steps.length - 1 : 0
    try {
      if (undrawn > 0) {
        load(input, next)
        for (; index < undrawn; index++) {
          for (const call of steps[index]) call ? simulate(game, input, call) : load(input, saved)
        }
        next = { state: input.subarray(STATE_AT), paused: input[PAUSED] === 1 }
      }
      for (; index < steps.length; index++) {
        for (const call of steps[index]) next = call ? advance(game, next, call) : saved
      }
    } catch (error) {
      // Step 0 of a batch is its own guard.
      const message = index > 0 ? `actions[${index - 1}]: ${error.message}` : error.message
      parentPort.postMessage({ ok: false, error: message, tick: current.state[1] })
      return
    }
    current = next
    const { state, paused, activated, command, draws, hash } = current
    const words = encounter ? describe(current, saved) : named(STATE, state)
    parentPort.postMessage({ ok: true, ...words, paused, activated, command, draws, hash, revision: saved.revision, state })
  })
  parentPort.postMessage(proof)
}

function named(names, state) {
  return Object.fromEntries(names.map((name, i) => [name, state[i]]))
}

// The fields of an encounter reply. `request` is what the game waits for, or null.
function describe({ state, width, height }, saved) {
  const words = named(ENCOUNTER_STATE, state)
  // Serials only rise, so a higher one was asked here and never reached a server.
  const from = words.serial > named(ENCOUNTER_STATE, saved.state).serial ? 'fork' : 'recording'
  const { pending, target, serial } = words
  const request = pending ? { kind: REQUEST_KINDS[pending] ?? 'unknown', target, serial, from } : null
  return { ...words, width, height, server: 'none', request }
}

function load(input, { state, paused }) {
  input[0] = ABI
  input[PAUSED] = Number(paused)
  input.set(state, STATE_AT)
}

// Does what `advance` does to the state and pause mode in `input`, without drawing.
// The redraw after a pause request is left out, since a redraw cannot change the state.
function simulate(game, input, call) {
  input[1] = call.ticks
  input[2] = call.op
  input[3] = call.x
  input[4] = call.y
  input[5] = call.pointer
  input[6] = call.expected
  if (call.paused !== KEEP_PAUSE) input[PAUSED] = call.paused
  const output = game.step(input)
  for (let i = STATE_AT; i < INPUT_WORDS; i++) input[i] = output[i - STATE_AT]
  input[PAUSED] ^= output[PAUSE_REQUEST]
}

function checkFields(request, allowed) {
  const extra = Object.keys(request).find(name => name !== 'op' && name !== 'expected' && !allowed.includes(name))
  if (extra !== undefined) throw new Error(`${request.op} does not accept '${extra}'`)
}

// Returns the host calls of one action. Null stands for the saved frame.
function plan(request, fields) {
  if (!Object.hasOwn(fields, request?.op)) {
    const note = fields === ENCOUNTER_FIELDS ? '. A fork has no server and accepts no server results' : ''
    throw new Error(`op must be ${Object.keys(fields).join(', ')}, or batch outside a batch${note}`)
  }
  checkFields(request, fields[request.op])
  if (request.op === 'rewind') return [translate({ ...request, op: 'inspect' }), null]
  const call = translate(request)
  return request.op === 'tap' ? [call, release(call)] : [call]
}

function planBatch(request, fields) {
  const { actions, expected, draw = 'all' } = request
  checkFields(request, ['actions', 'draw'])
  if (draw !== 'all' && draw !== 'last') throw new Error('draw must be all or last')
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > MAX_ACTIONS) {
    throw new Error(`actions must be a list of 1 to ${MAX_ACTIONS} requests`)
  }
  const guard = plan({ op: 'inspect', expected }, fields)
  return [guard, ...actions.map((action, i) => {
    try {
      return plan(action, fields)
    } catch (error) {
      throw new Error(`actions[${i}]: ${error.message}`)
    }
  })]
}

async function inTime(work) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The fork did not answer in ${LIMIT_MS / 1000} seconds.`)), LIMIT_MS)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Answers requests from stdin until it ends. A game that hangs or crashes ends the fork. */
export async function playtest(path) {
  const { replayEvidence } = await import('./evidence.mjs')
  let worker
  const reply = async () => (await once(worker, 'message'))[0]

  try {
    await inTime(replayEvidence(path, (bytes, frame) => {
      worker = new Worker(new URL(import.meta.url), { workerData: { bytes, frame }, execArgv: [] })
      return reply()
    }))
    for await (const line of createInterface({ input: process.stdin })) {
      worker.postMessage(line)
      const result = await inTime(reply())
      if (!result.ok) process.exitCode = 1
      process.stdout.write(JSON.stringify(result) + '\n')
    }
  } finally {
    // An open stdin would keep the process alive after a failure.
    process.stdin.destroy()
    await worker?.terminate()
  }
}
