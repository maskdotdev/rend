// One launch of an installed Wispwake shell, for tests/ota-kill.mjs. The updater, the store, the
// downloads and the checks on each frame are real. The window and the game are a small fake.
// Usage: node tests/fixtures/ota-kill.mjs <shell.json> <plan as JSON>
//
// The plan has `steps`, and optionally `kill: [step, point]`, `live` to tap during the download, and
// `days` to move the clock. Each step and each point reached prints one JSON line.
import assert from 'node:assert/strict'
import { readFileSync, writeSync } from 'node:fs'
import { httpSource } from '../../platform/updates/fetch.mjs'
import { openFiles } from '../../platform/updates/files.mjs'
import { ROLES, parseMaterial, sha256 } from '../../platform/updates/manifest.mjs'
import { updater } from '../../platform/updates/updater.mjs'
import { OUTPUT_WORDS, checkOutput, checkRender, frameHash } from '../../platform/web/game.mjs'

const PROFILE = {
  title: 'wispwake', channel: 'internal', shell: 1, abi: 2, protocol: 1, save: 1,
  capabilities: ['material', 'sprites', 'wasm'],
}
const DAY = 24 * 60 * 60 * 1000
const [RENDER, DOWN, UP, CANCEL] = [0, 1, 2, 3]
const ANY_TICK = 0xffffffff
const KEEP_MODE = 2
// Checkpoint words
const [TICK, SCORE, STREAK, HELD, POINTER] = [1, 2, 3, 4, 5]
const [ROUNDS, PROGRESS, NEXT, LAST, CORRECT, AGE, BEST] = [7, 8, 9, 11, 12, 13, 14]
const [DRAWS, ACTIVATED, COMMAND, PACKETS] = [32, 33, 34, 40]
const RECT = [0, 4096, 4096, 960, 540, 0, 0, 0, 0, 0xff, 0, 0]
const AGE_MAX = 120
const TUNES = ['12212', '21121', '11212', '22121', '12112', '21221']
const SPIRITS = [[345, 290], [615, 290]]

const note = board => Number(TUNES[board[ROUNDS] % TUNES.length][board[PROGRESS]])
const spiritAt = (x, y) => y < 188 || y >= 393 ? 0 : x >= 252 && x < 438 ? 1 : x >= 522 && x < 708 ? 2 : 0

// The part of examples/wispwake/src that these tests play. `points` is what a correct tap is worth.
function play(input, points) {
  const [, ticks, op, x, y, pointer, expected] = input
  const output = new Uint32Array(OUTPUT_WORDS)
  output.set(input.subarray(8))
  if (output[0] === 0) output.set([1, 0, 0, 0, 0, 0, 0, 0, 0, note(output), 0, 0, 0, AGE_MAX])
  if (output[NEXT] !== note(output)) throw new Error('restart required: the tune does not match')
  if (expected !== ANY_TICK && expected !== output[TICK]) throw new Error('stale input')
  output[TICK] += ticks
  output[AGE] = Math.min(output[AGE] + ticks, AGE_MAX)

  if (op === DOWN) {
    if (!output[HELD] && spiritAt(x, y)) output.set([spiritAt(x, y), pointer], HELD)
  } else if (op === UP) {
    if (output[HELD] && output[POINTER] === pointer) {
      if (output[HELD] === spiritAt(x, y)) tap(output, output[HELD], points)
      output.fill(0, HELD, POINTER + 1)
    }
  } else if (op === CANCEL) {
    output.fill(0, HELD, POINTER + 1)
  } else if (op !== RENDER) {
    throw new Error(`the fake game does not support operation ${op}`)
  }
  output[DRAWS] = 1
  output.set(RECT, PACKETS)
  checkOutput(output)
  checkRender(input, output)
  return output
}

function tap(output, spirit, points) {
  const correct = spirit === output[NEXT]
  output[LAST] = output[ACTIVATED] = output[COMMAND] = spirit
  output[CORRECT] = Number(correct)
  output[AGE] = 0
  output[SCORE] += correct ? points : 0
  output[STREAK] = correct ? output[STREAK] + 1 : 0
  output[BEST] = Math.max(output[BEST], output[STREAK])
  output[PROGRESS] = correct ? output[PROGRESS] + 1 : 0
  if (output[PROGRESS] === 5) {
    output[PROGRESS] = 0
    output[ROUNDS]++
  }
  output[NEXT] = note(output)
}

/// The documented host, plus a player. `reach` is told when an install begins.
function fakeHost(reach) {
  let bundle = null
  let state = null
  let paused = false
  let held = false
  let serial = 0 // 0 marks device input
  const installs = []

  function advance(id, request = {}, words = state) {
    assert.ok(bundle, 'no game installed')
    const { ticks = 0, op = RENDER, x = 0, y = 0, pointer = 0, expected = ANY_TICK, paused: mode = KEEP_MODE } = request
    const pause = mode === KEEP_MODE ? paused : mode === 1
    const input = Uint32Array.of(2, ticks, op, x, y, pointer, expected, Number(pause), ...words)
    const output = play(input, bundle.files.game.at(-1) * 100)
    state = Array.from(output.subarray(0, 32))
    paused = pause
    return {
      type: 'frame', id, revision: bundle.revision, paused, state, hash: frameHash(output), draws: output[DRAWS],
      activated: output[ACTIVATED], command: output[COMMAND],
    }
  }

  function device(request) {
    assert.ok(!held, 'device input reached a held game')
    return advance(0, request)
  }

  return {
    async hold() {
      const frame = advance(++serial)
      held = true
      return frame
    },
    async install(next, save) {
      assert.ok(!bundle || held, 'a later install needs a hold')
      assert.match(next.revision, /^[0-9a-f]{16}$/)
      for (const role of ROLES) assert.equal(await sha256(next.files[role]), next.manifest.files[role].sha256, role)
      parseMaterial(next.files.material)
      if (save) assert.deepEqual([save.state.length, typeof save.paused], [32, 'boolean'])
      reach('install')
      held = true
      bundle = next
      installs.push(next.revision)
      return advance(++serial, { paused: Number(save?.paused ?? false) }, save?.state ?? Array(32).fill(0))
    },
    async release() { held = false },
    async call(request) { return advance(++serial, request) },
    async close() { bundle = null },

    /// Taps the spirit that the tune asks for.
    tap() {
      const [x, y] = SPIRITS[state[NEXT] - 1]
      device({ op: DOWN, x, y, pointer: 1 })
      return device({ op: UP, x, y, pointer: 1 })
    },
    pause: () => device({ paused: Number(!paused) }),
    look: () => advance(0),
    screen: () => ({ revision: bundle?.revision, state, paused, held, installs }),
  }
}

/// The bundled release, read once at launch and served from memory.
function memorySource({ head, files }) {
  const objects = new Map(Object.entries(files).map(([hash, text]) => [hash, decode(text)]))
  return {
    head: async () => decode(head),
    async object(hash) {
      assert.ok(objects.has(hash), `the bundled base has no object ${hash}`)
      return objects.get(hash).slice()
    },
  }
}

const decode = text => new Uint8Array(Buffer.from(text, 'base64'))
const report = line => writeSync(1, JSON.stringify(line) + '\n')

const shell = JSON.parse(readFileSync(process.argv[2]))
const { steps, kill = [], live = false, days = 0 } = JSON.parse(process.argv[3])
let step

/// SIGKILL runs no handlers, so work the updater left unfinished here is lost, as in a real crash.
function reach(at, sequence) {
  report({ step, at, sequence, screen: host.screen() })
  if (step === kill[0] && at === kill[1]) process.kill(process.pid, 'SIGKILL')
}

const host = fakeHost(reach)
const store = await openFiles(shell.store)
const app = updater({
  store, host, key: decode(shell.key), profile: PROFILE, base: memorySource(shell.base),
  source: httpSource(shell.url, { timeout: 5000 }), now: () => Date.now() + days * DAY,
  async transition(name, { sequence }) {
    if (live && step === 'update' && name === 'fetched') host.tap()
    reach(name, sequence)
  },
})
const actions = {
  boot: () => app.boot(),
  // Only an update may fail and leave a working game.
  update: () => app.update().catch(error => ({ error: error.message })),
  save: () => app.save(host.look()),
  tap: () => host.tap(),
  pause: () => host.pause(),
}
for (step of steps) {
  const result = await actions[step]()
  report({ step, result, status: app.status(), screen: host.screen() })
}
await host.close()
await store.close()
