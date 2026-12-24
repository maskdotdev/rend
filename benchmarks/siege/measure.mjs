// Extra diagnostics for a completed Legions camera tour. No measurements
// or browser hooks in this directory ship with either game.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { pipeline } from "node:stream/promises"
import { parseArgs } from "node:util"
import { compile, demoPage, paths, run } from "../../tools/siege/build.mjs"

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  browser: { type: "string" }, help: { type: "boolean" },
} })
const usage = "Usage: node benchmarks/siege/measure.mjs RUN_DIR [--browser chromium|webkit]"
if (values.help) {
  console.log(usage + "\nRUN_DIR is the output of ./tools/check-siege --legion --live --full.")
  process.exit(0)
}
if (positionals.length !== 1 || values.browser !== undefined && !["chromium", "webkit"].includes(values.browser)) {
  throw new Error(usage)
}
const folder = resolve(positionals[0])
const proof = JSON.parse(readFileSync(join(folder, "summary.json"), "utf8"))
assert.ok(proof.fighters === 10000 && proof.mac?.demo?.frames?.length, "Use a full Legions camera tour")
const { demo } = proof.mac
const { out, page } = paths(true)
const report = { reference: proof.commit, field_sha256: proof.mac.field_sha256 }

function verified(path, expected) {
  const bytes = readFileSync(path)
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, "Different or damaged file: " + path)
  return bytes
}

if (values.browser) {
  const { measureBrowser } = await import("./visible.mjs")
  verified(page, proof.web.sha256)
  const tour = demoPage()
  verified(tour, demo.page_sha256)
  report.page_sha256 = demo.page_sha256
  report.cadence = await measureBrowser(values.browser, page, tour, demo.frames.at(-1))
} else {
  if (process.platform !== "darwin") throw new Error("The native lighting benchmark requires macOS")
  const samples = demo.frames.filter(({ tick }) => Number.isInteger(tick) && tick > 0 && tick < 3600)
  const field = verified(join(out, "field.rpk"), proof.mac.field_sha256)
  const dir = mkdtempSync(join(out, "lighting-"))
  try {
    compile(dir)
    const exe = join(dir, "lighting")
    run("xcrun", ["clang", "-O3", "-std=gnu11", "-Wall", "-Wextra", "-Werror", "-Wl,-dead_strip",
      "-mmacosx-version-min=15.0", "-I", dir, "benchmarks/siege/lighting.c", join(dir, "siege.a"), "-lz", "-o", exe])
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
      const file = join(folder, "native/demo/frame-" + tick)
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
  const summary = [1, 3].map(zoom => {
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
