// node tests/riftfall/compare.mjs OUT recording.rfr [more.rfr ...]
// Add --1x to match raster size or --reverse to balance order. Run on an unlocked Mac.
// With --performance, also require both players to meet the project's 120 Hz target.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { native } from "../../tools/pixels/build.mjs"
import { tapeCodec } from "../../tools/pixels/tape.mjs"

// Rows contain tick, commands, submission gap, advance, draw, callback, wait, GPU, mode, enemies and target gap. Times in ms.
const [out, ...args] = process.argv.slice(2)
const files = args.filter(a => a !== "--reverse" && a !== "--1x" && a !== "--performance")
if (!out || !files.length) throw Error("Supply a new output folder and at least one replay")
// Directly launching the executable bypasses the application's LSEnvironment in pixels.plist.
const env = { ...process.env, MallocSpaceEfficient: "1", MallocMaxMagazines: "1" }
delete env.REND_1X
if (args.includes("--1x")) env.REND_1X = "1"
const players = new Map()
for (const renderer of ["pixels", "quads"]) {
  const p = readGame("riftfall", { renderer })
  const app = await native(p, { qa: true, qaHeader: "tests/riftfall/compare.h" })
  players.set(renderer, join(app, "Contents/MacOS", p.title))
}
const { openTape } = tapeCodec(readGame("riftfall"))
const percentiles = values => {
  values.sort((a, b) => a - b)
  const at = q => values[Math.ceil(q * values.length) - 1]
  return { p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) }
}
const report = []
for (const [n, file] of files.entries()) {
  const bytes = readFileSync(file), { length, seed, finalHash } = openTape(bytes)
  const order = [...players]
  if ((n % 2 === 0) === args.includes("--reverse")) order.reverse()
  for (const [renderer, exe] of order) {
    const scene = basename(file, ".rfr"), dir = resolve(out, scene, renderer)
    if (existsSync(dir)) throw Error("Choose a fresh output folder for " + scene)
    mkdirSync(dir, { recursive: true })
    execFileSync(exe, ["--replay", resolve(file)], { stdio: "inherit", timeout: length * 25 + 30000,
      killSignal: "SIGKILL", env: { ...env, REND_COMPARE: dir } })
    assert(readFileSync(join(dir, "actual.rfr")).equals(bytes), "The game must reproduce the recording byte for byte")
    const { rows, ...host } = JSON.parse(readFileSync(join(dir, "timings.json")))
    assert.equal(rows.at(-1)[0], length)
    assert(rows.every((r, i) => r.length === 11 && (i === 0 ? r[2] === 0 : r[2] > 0)), "Expected increasing submission times")
    const shown = rows.filter(r => r[0] > 120 && r[8] === 1) // Combat after two seconds of warm-up.
    assert(shown.length > 0 && shown.every(r => r[2] > 0 && r[4] > 0 && (renderer !== "quads" || r[7] > 0)))
    const column = i => shown.map(row => row[i]), gaps = column(2)
    const seconds = gaps.reduce((a, b) => a + b) / 1000
    const late = hz => gaps.reduce((a, ms) => a + Math.max(0, Math.round(ms * hz / 1000) - 1), 0)
    const result = { scene, renderer, seed, length, finalHash, ...host, frames: shown.length, seconds,
      repeatedTargets: shown.filter(r => r[10] === 0).length,
      perSecond: shown.length / seconds, lateAt60: late(60), lateAtMax: late(host.refresh), gap: percentiles(gaps), advance: percentiles(column(3)),
      draw: percentiles(column(4)), work: percentiles(column(5)),
      ...(renderer === "quads" && { commands: percentiles(column(1)), wait: percentiles(column(6)), gpu: percentiles(column(7)) }) }
    console.log(JSON.stringify(result))
    report.push(result)
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n")
  }
}

// Same 120 Hz bar as the native Riftfall check. Compare ordinary runs on any display.
if (args.includes("--performance")) {
  for (const { scene, renderer, refresh, perSecond, work, peakBytes, size } of report) {
    const name = scene + " " + renderer
    if (renderer === "quads" && size[0] <= 1920 && size[1] <= 1080) {
      assert(peakBytes < 136 * 2 ** 20, name + " exceeded the 136 MiB Metal process limit")
    }
    if (renderer === "pixels") assert(peakBytes < 24 * 2 ** 20, name + " exceeded the 24 MiB Pixels process limit")
    assert.equal(refresh, 120, "The performance check requires a 120 Hz display")
    assert(perSecond >= 115, name + " submitted " + perSecond.toFixed(1) + " frames/s, expected at least 115")
    assert(work.p95 <= 1000 / 120, name + " exceeded one display interval at p95")
  }
}
