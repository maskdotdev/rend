// Playtests a disposable copy of a saved frame. It has no clock, session or display, and writes
// nothing. The game stays open in a worker, so a module that never returns cannot hang the command.
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { INPUT_WORDS, createGameSync } from '../../platform/web/game.mjs'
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

if (!isMainThread) play(workerData)

function play({ bytes, frame }) {
  const game = createGameSync(bytes)
  const proof = verifyGame(game, frame.before, frame.call, frame.after)
  const saved = frame.after
  let current = saved
  const input = new Uint32Array(INPUT_WORDS)
  // Each step holds the host calls of one action. Only a complete request replaces the frame.
  parentPort.on('message', ({ steps, draw }) => {
    let next = current
    let index = 0
    // The last action always draws, so it returns the same frame either way.
    const undrawn = draw === 'last' && game.canStep ? steps.length - 1 : 0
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
      parentPort.postMessage({ ok: false, error: error.message, tick: current.state[1], index })
      return
    }
    current = next
    const { state, paused, activated, command, draws, hash } = current
    const named = Object.fromEntries(STATE.map((name, i) => [name, state[i]]))
    parentPort.postMessage({ ok: true, ...named, paused, activated, command, draws, hash, revision: saved.revision, state })
  })
  parentPort.postMessage(proof)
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
function plan(request, { translate, release }) {
  if (!Object.hasOwn(FIELDS, request?.op)) {
    throw new Error(`op must be ${Object.keys(FIELDS).join(', ')}, or batch outside a batch`)
  }
  checkFields(request, FIELDS[request.op])
  if (request.op === 'rewind') return [translate({ ...request, op: 'inspect' }), null]
  const call = translate(request)
  return request.op === 'tap' ? [call, release(call)] : [call]
}

function planBatch(request, commands) {
  const { actions, expected, draw = 'all' } = request
  checkFields(request, ['actions', 'draw'])
  if (draw !== 'all' && draw !== 'last') throw new Error('draw must be all or last')
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > MAX_ACTIONS) {
    throw new Error(`actions must be a list of 1 to ${MAX_ACTIONS} requests`)
  }
  const guard = plan({ op: 'inspect', expected }, commands)
  return [guard, ...actions.map((action, i) => {
    try {
      return plan(action, commands)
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
  // These load replay.mjs, which would take over our worker if it were imported above.
  const [commands, { replayEvidence }] = await Promise.all([import('./commands.mjs'), import('./evidence.mjs')])
  let worker
  const reply = async () => (await once(worker, 'message'))[0]

  async function answer(line) {
    let request, steps
    try {
      request = JSON.parse(line)
      steps = request?.op === 'batch' ? planBatch(request, commands) : [plan(request, commands)]
    } catch (error) {
      return { ok: false, error: error.message }
    }
    worker.postMessage({ steps, draw: request.draw })
    const { index, ...result } = await inTime(reply())
    // Step 0 of a batch is its own guard.
    if (index > 0) result.error = `actions[${index - 1}]: ${result.error}`
    return result
  }

  try {
    await inTime(replayEvidence(path, (bytes, frame) => {
      worker = new Worker(new URL(import.meta.url), { workerData: { bytes, frame }, execArgv: [] })
      return reply()
    }))
    for await (const line of createInterface({ input: process.stdin })) {
      const result = await answer(line)
      if (!result.ok) process.exitCode = 1
      process.stdout.write(JSON.stringify(result) + '\n')
    }
  } finally {
    // An open stdin would keep the process alive after a failure.
    process.stdin.destroy()
    await worker?.terminate()
  }
}
