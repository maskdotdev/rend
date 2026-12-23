// Times Wispwake frames through the real desktop (game.c) and web (game.mjs) adapters, without a display.
// Usage: node benchmarks/preview/frames.mjs game.dylib game.wasm
//   blood build wispwake.frame --release --emit cdylib -o game.dylib
//   blood build wispwake.frame --release --target wasm32-unknown-unknown --emit cdylib -o game.wasm
// Needs cc, pkg-config and the SDL3 headers, which stage.h includes. SDL is neither linked nor started.
import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { cpus } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { INPUT_WORDS, createGame, frameHash } from "../../platform/web/game.mjs"

// Native and wasm take turns, so a slow spell on the machine reaches both. Never time them at once.
const ROUNDS = 5
const WARMUPS = 50 // passes before each round's samples
const SAMPLES = 21 // passes per round
const PHASES = ["idle", "play", "help"]
const CALL_WORDS = 5 // ticks, operation, x, y, pointer
const STATE_AT = 8
const STATE_WORDS = 32
const [TICK, HELP_OPEN, COMPLETED, NEXT, DRAWS, COMMAND] = [1, 6, 7, 9, 32, 34]
const [RENDER, DOWN, UP, HELP] = [0, 1, 2, 5]

const [nativePath, wasmPath, ...extra] = process.argv.slice(2)
if (!wasmPath || extra.length) {
  console.error("usage: node benchmarks/preview/frames.mjs GAME.dylib GAME.wasm")
  process.exit(2)
}

const input = new Uint32Array(INPUT_WORDS)

function newGame() {
  input.fill(0)
  input[0] = 2
  input[6] = 0xffffffff
}

// Feeds each checkpoint into the next call, as the web host does.
function step(game, calls, at) {
  for (let i = 0; i < CALL_WORDS; i++) input[1 + i] = calls[at + i]
  const output = game.frame(input)
  for (let i = 0; i < STATE_WORDS; i++) input[STATE_AT + i] = output[i]
  return output
}

// Plays the scenario once to write down its calls. Taps follow the game's own next target, so both
// builds later replay a fixed list and any difference between them shows up in a frame hash.
function record(game) {
  const calls = [], hashes = [], lengths = [], draws = []
  let drawn = 0
  const send = (ticks, op = RENDER, x = 0, y = 0, pointer = 0) => {
    const output = step(game, [ticks, op, x, y, pointer], 0)
    calls.push(ticks, op, x, y, pointer)
    hashes.push(frameHash(output))
    drawn += output[DRAWS]
    return output
  }
  const wait = (frames) => { while (frames-- > 0) send(1) }
  const endPhase = () => {
    const length = hashes.length - lengths.reduce((sum, n) => sum + n, 0)
    lengths.push(length)
    draws.push(drawn / length)
    drawn = 0
  }

  newGame()
  wait(600)
  endPhase()

  for (let tap = 1; tap <= 40; tap++) {
    const next = input[STATE_AT + NEXT]
    const target = tap % 8 === 0 ? 3 - next : next // an occasional miss
    const x = target === 1 ? 345 : 615
    send(0, DOWN, x, 290, 1)
    wait(5)
    assert.equal(send(0, UP, x, 290, 1)[COMMAND], target, "a tap missed its spirit")
    wait(20)
  }
  assert.ok(input[STATE_AT + COMPLETED] > 0, "the scenario never completed a round")
  assert.equal(input[STATE_AT + TICK], 600 + 40 * 25, "the clock lost ticks")
  endPhase()

  assert.equal(send(0, HELP)[HELP_OPEN], 1, "help did not open")
  wait(600)
  assert.equal(input[STATE_AT + HELP_OPEN], 1, "help closed by itself")
  endPhase()
  return { calls: Uint32Array.from(calls), hashes, lengths, draws }
}

function play(game, { calls, hashes, lengths }) {
  let at = 0
  newGame()
  return lengths.map((length) => {
    const end = at + length * CALL_WORDS
    let output
    const start = performance.now()
    for (; at < end; at += CALL_WORDS) output = step(game, calls, at)
    const ns = (performance.now() - start) * 1e6
    assert.equal(frameHash(output), hashes[at / CALL_WORDS - 1], "a timed pass drew a different frame")
    return ns
  })
}

// Compiles the native driver, then hands `use` a function that runs one round in a new process.
function withNative(library, { calls, lengths }, use) {
  const root = fileURLToPath(new URL("../..", import.meta.url))
  const run = (file, args, options) =>
    execFileSync(file, args, { cwd: root, stdio: ["pipe", "pipe", "inherit"], maxBuffer: 1 << 26, ...options })
  mkdirSync(join(root, ".rend"), { recursive: true })
  const dir = mkdtempSync(join(root, ".rend/frames-"))
  try {
    const binary = join(dir, "native-frames")
    const sdl = run("pkg-config", ["--cflags", "sdl3"]).toString().split(/\s+/).filter(Boolean)
    run("cc", [
      "-O2", "-std=c11", "-Wall", "-Wextra", "-Werror", ...sdl, "-Iplatform/desktop",
      "tests/native-frames.c", "platform/desktop/game.c", "platform/desktop/frame.c", "-o", binary,
      ...(process.platform === "linux" ? ["-ldl"] : []),
    ])
    const scenario = Uint32Array.of(...lengths, ...calls)
    return use(() => JSON.parse(run(binary, [library, WARMUPS, SAMPLES].map(String), { input: scenario })))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Microseconds per frame in one phase, from the time of each whole pass over it.
function summarize(samples, phase, frames) {
  const us = samples.map((sample) => sample[phase] / frames / 1000)
  const rank = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1]
  const half = us.length >> 1
  return {
    p50: rank(us, 0.5), p95: rank(us, 0.95), min: Math.min(...us),
    drift: rank(us.slice(-half), 0.5) / rank(us.slice(0, half), 0.5) - 1,
  }
}

const library = resolve(nativePath)
const wasmBytes = readFileSync(wasmPath)
const game = await createGame(wasmBytes)
const scenario = record(game)
const { hashes, lengths, draws } = scenario

const memory = game.frame(input).buffer.byteLength
const nativeSamples = [], wasmSamples = []
let allocations
withNative(library, scenario, (nativeRound) => {
  for (let round = 0; round < ROUNDS; round++) {
    const native = nativeRound()
    const wrong = hashes.findIndex((hash, i) => hash !== native.hashes[i])
    assert.equal(wrong, -1, `native and wasm drew frame ${wrong} differently`)
    assert.equal(native.hashes.length, hashes.length)
    allocations = native.allocations
    nativeSamples.push(...native.samples)

    for (let i = 0; i < WARMUPS; i++) play(game, scenario)
    for (let i = 0; i < SAMPLES; i++) wasmSamples.push(play(game, scenario))
  }
})
const growth = game.frame(input).buffer.byteLength - memory
game.destroy()

const digest = (data) => createHash("sha256").update(data).digest("hex").slice(0, 16)
const row = (...cells) => console.log(cells.map((cell, i) => (i ? String(cell).padStart(9) : cell.padEnd(6))).join(""))
console.log(`${cpus()[0].model}, ${process.platform}-${process.arch}, Node ${process.version}, V8 ${process.versions.v8}`)
console.log(`native ${digest(readFileSync(library))}, wasm ${digest(wasmBytes)} (sha256 prefixes)`)
console.log(`${hashes.length} frames match, checksum ${digest(Uint32Array.from(hashes))}`)
console.log(`\nmicroseconds per frame, adapter validation included`)
console.log(`${ROUNDS} alternating rounds, each with ${WARMUPS} warmup and ${SAMPLES} timed passes`)
row("", "", "", "native", "", "", "wasm", "", "", "p50", "native")
row("phase", "frames", "draws", "p50", "p95", "min", "p50", "p95", "min", "ratio", "allocs")
let unsettled = false
PHASES.forEach((name, i) => {
  const [n, w] = [nativeSamples, wasmSamples].map((times) => summarize(times, i, lengths[i]))
  const cells = [n, w].flatMap(({ p50, p95, min }) => [p50, p95, min]).map((us) => us.toFixed(3))
  row(name, lengths[i], draws[i].toFixed(1), ...cells, `${(w.p50 / n.p50).toFixed(2)}x`,
    allocations[i] === null ? "-" : (allocations[i] / lengths[i]).toFixed(2))
  unsettled ||= [n, w].some(({ drift }) => Math.abs(drift) > 0.1)
})
console.log(`\nEach sample averages one whole phase, so p95 is between passes, not between frames.`)
console.log(`Allocations are malloc calls per frame. Wasm memory grew ${growth} bytes in all.`)
if (unsettled) console.log("UNSETTLED: a median moved over 10% between the first and second half. Run again on a quiet machine.")
