// node tests/riftfall/renderers.mjs [number of additional seeds]
// Use the same inputs in both sessions. Count every list, including each
// Eclipse rematch, the map, draft screens and the end of a practice tape.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { readGame } from "../../tools/export/project.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { openTape, play, worldHash } from "../../tools/riftfall/world.mjs"
import { journey } from "./dungeons.mjs"
import { fixture } from "./last-light.mjs"

const extra = Number(process.argv[2] ?? 0)
assert(Number.isSafeInteger(extra) && extra >= 0)
const pixels = readGame("riftfall", { renderer: "pixels" }), quads = readGame("riftfall", { renderer: "quads" })
assert.equal(JSON.parse(readFileSync("examples/riftfall/export.json")).renderer, "quads")
assert.equal(quads.presentation.sharp, true)
assert(pixels.backdrop && !quads.backdrop && quads.presentation.quads)
for (const k of ["words", "history", "tape", "bindings", "controls", "policies", "save", "metrics"]) {
  assert.deepEqual(quads[k], pixels[k], k)
}
let largest = 0, frames = 0, ceiling = 0
const levels = new Set(), versions = new Set(), peak = {}
function picture(g, alpha) {
  const list = g.frame(alpha)
  const count = list[32] + list[33]
  assert.equal(list[0], 5)
  assert.equal(list.length, 40 + 8 * count)
  assert(count > 0 && count <= quads.presentation.quads)
  // The closely packed sheet must never read a lower mip level. Check new sprite types on every route.
  if (!extra) for (let i = 47; i < list.length; i += 8) {
    if ((list[i] & 0x2ff) === 0x201) assert.fail("a fine sprite can sample across a tile boundary")
  }
  if (count > largest) {
    largest = count
    const { seed, room, ticks, challenge } = g.observe()
    Object.assign(peak, { seed, room, ticks, challenge, alpha })
  }
  frames++
  if (g.s[0] === 1 && g.s[292]) levels.add(g.s[292] + ":" + g.s[5])
  ceiling = Math.max(ceiling, g.s[34])
}
const gpu = await machine(quads, true), cpu = await machine(pixels, true)
function match() {
  assert.deepEqual(gpu.s, cpu.s)
  assert.equal(gpu.profile(), cpu.profile())
}
const both = {
  ...gpu,
  reset(...args) {
    cpu.reset(...args)
    gpu.reset(...args)
    picture(gpu, 256)
    match()
  },
  tick(...args) {
    const mode = gpu.s[0], room = gpu.s[5]
    cpu.tick(...args)
    gpu.tick(...args)
    picture(gpu, 256)
    if (mode !== gpu.s[0] || room !== gpu.s[5] || frames % 128 === 0) {
      cpu.frame(128)
      picture(gpu, 128)
      match()
    }
  },
}
journey({ ok: assert.ok, same: assert.deepEqual }, both, await machine(pixels))
match()
assert.equal(levels.size, 64)
const practice = await machine(quads, true, true)
for (const file of readdirSync(new URL("cases/", import.meta.url)).filter(s => s.endsWith(".rfr"))) {
  const replay = openTape(fixture(file.slice(0, -4)))
  versions.add(replay.version)
  play(both, { replay })
  match()
  if (file !== "46-loss.rfr") continue
  practice.reset(replay.seed, replay.profile, replay.version)
  for (let i = 0; i < replay.length; ++i) practice.tick(...replay.at(i), undefined, false)
  for (const key of [512, 0, 0, 1024, 2, 0, 0, 65536]) {
    practice.tick(key)
    picture(practice, 128)
    assert.equal(worldHash(practice.s), replay.finalHash)
    assert.equal(practice.practicing, key !== 65536)
  }
}
for (let seed = 1; seed <= extra + 1; ++seed) {
  for (const policy of [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    play(both, { policy, seed })
    match()
  }
  if (seed % 10 === 0) console.error({ seed, frames, largest })
}
assert.equal(ceiling, 1000)
console.log(JSON.stringify({ frames, chambers: levels.size, versions: [...versions], enemies: ceiling,
  largest, limit: quads.presentation.quads, peak, wasmBytes: { pixels: cpu.bytes, quads: gpu.bytes } }))
