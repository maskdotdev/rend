// Extra diagnostics for a completed Legions or Grand Siege camera tour. No measurements
// or browser hooks in this directory ship with either game.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pipeline } from "node:stream/promises"
import { parseArgs } from "node:util"
import { built, compile, run } from "../../tests/siege/build.mjs"

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  browser: { type: "string" }, clock: { type: "boolean" },
  profile: { type: "boolean" }, footprint: { type: "boolean" }, help: { type: "boolean" },
} })
const usage = "Usage: node benchmarks/siege/measure.mjs RUN_DIR [--browser chromium|webkit [--footprint | --profile]]" +
  "\n       node benchmarks/siege/measure.mjs --clock --browser chromium|webkit"
if (values.help) {
  console.log(usage + "\nRUN_DIR is the output of ./tools/check-siege (--legion | --grand) --live --full." +
    "\n--clock measures a focused blank page without loading a game." +
    "\n--profile measures work inside each frame. Run separately from cadence and footprint measurements." +
    "\nOn macOS, --footprint samples a dedicated browser during a blank launch and during the smooth tour.")
  process.exit(0)
}
if (values.browser !== undefined && !["chromium", "webkit"].includes(values.browser)) throw new Error(usage)
if (values.profile && (!values.browser || values.footprint || values.clock)) throw new Error(usage)
if (values.clock) {
  if (positionals.length || values.footprint || !values.browser) throw new Error(usage)
  const { measureBrowser } = await import("./visible.mjs")
  console.log(JSON.stringify(await measureBrowser(values.browser)))
  process.exit(0)
}
if (positionals.length !== 1 || (values.footprint && !values.browser)) throw new Error(usage)
const folder = resolve(positionals[0])
const proof = JSON.parse(readFileSync(join(folder, "summary.json"), "utf8"))
const grand = proof.fighters === 100000
const demo = grand ? proof.native : proof.mac?.demo
assert.ok((grand || proof.fighters === 10000) && demo?.frames?.at(-1).tick === 3600, "Use a full camera tour")
const report = { reference: proof.commit, field_sha256: (grand ? demo : proof.mac).field_sha256 }

function verified(path, expected) {
  const bytes = readFileSync(path)
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, "Different or damaged file: " + path)
  return bytes
}

if (values.browser) {
  const { browserType, measureBrowser } = await import("./visible.mjs")
  const page = built("web", grand ? "grand" : true).web
  verified(page, proof.web.sha256)
  const tour = join(folder, grand ? "tour.html" : "native/demo/demo.html")
  verified(tour, demo.page_sha256)
  report.page_sha256 = demo.page_sha256
  const runTour = startSmooth => measureBrowser(values.browser, page, tour, demo.frames.at(-1),
    { startSmooth, profile: values.profile })
  if (values.footprint) {
    const { measureFootprint } = await import("./footprint.mjs")
    Object.assign(report, await measureFootprint(browserType(values.browser), runTour))
  } else report.cadence = await runTour()
} else {
  if (process.platform !== "darwin") throw new Error("The native lighting benchmark requires macOS")
  const samples = demo.frames.filter(({ tick }) => Number.isInteger(tick) && tick > 0 && tick < 3600)
  const field = verified(join(folder, "field.rpk"), report.field_sha256)
  const dir = mkdtempSync(join(tmpdir(), "rend-lighting-"))
  try {
    compile(dir)
    const exe = join(dir, "lighting")
    run("xcrun", ["clang", "-O3", "-std=gnu11", "-Wall", "-Wextra", "-Werror", "-Wl,-dead_strip",
      "-mmacosx-version-min=15.0", ...(grand ? ["-DSIEGE_GRAND"] : []), "-I", dir, "benchmarks/siege/lighting.c", join(dir, "siege.a"), "-lz", "-o", exe])
    report.lighting = await measureLighting(exe, field, samples)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
console.log(JSON.stringify(report))

async function measureLighting(exe, art, frames) {
  // Stream the captures once. Only one frame needs to be in flight.
  async function* input() {
    yield art
    for (const { tick, state, pixels } of frames) {
      const file = join(folder, grand ? "native" : "native/demo", "frame-" + tick)
      yield verified(file + ".bin", state)
      yield verified(file + ".rgba", pixels)
    }
  }
  const args = [String(art.length), ...frames.map(f => String(f.tick))]
  const child = spawn(exe, args, { stdio: ["pipe", "pipe", "inherit"] })
  let text = ""
  child.stdout.setEncoding("utf8").on("data", part => { text += part })
  const [[code], feed] = await Promise.all([
    once(child, "close"), pipeline(input(), child.stdin).catch(error => error),
  ])
  if (feed && feed.code !== "EPIPE") throw feed
  assert.equal(code, 0, "Lighting comparison failed")
  const raw = JSON.parse(text)
  assert.deepEqual(raw.frames.map(f => f.tick), frames.map(f => f.tick))
  const summary = (grand ? [1, 3, 12] : [1, 3]).map(zoom => {
    const rows = raw.frames.filter(f => f.zoom === zoom)
    assert.ok(rows.length, "Missing tour view at scale " + zoom)
    const mean = fn => rows.reduce((sum, f) => sum + fn(f), 0) / rows.length
    return { zoom, frames: rows.length, litMs: mean(f => median(f.litMs)), unlitMs: mean(f => median(f.unlitMs)),
      pairedMs: mean(f => median(f.litMs.map((t, i) => t - f.unlitMs[i]))) }
  })
  return { summary, ...raw }
}

function median(data) {
  const sorted = [...data].sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}
