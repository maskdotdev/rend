// Same tape and same 960 × 540 BGRA frames as the native player, without
// waiting for a display. Exclude app startup and report asset transitions.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tapeHeader } from "../../tools/pixels/tape.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { artwork, library, out, root } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { openTape, worldHash } from "../../tools/riftfall/world.mjs"
import { percentile } from "./evidence.mjs"

// This benchmark reads the BGRA buffer and the cached wall directly, even if the
// installed game uses Metal. GPU submissions are measured by compare.mjs.
const project = readGame("riftfall", { renderer: "pixels" })
async function capture(file, tape) {
  const lib = await library(project)
  const dir = mkdtempSync(join(out(project), ".render-"))
  try {
    const exe = join(dir, "uncapped")
    writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
    const platform = process.platform === "darwin"
      ? ["-mmacosx-version-min=15.0", "-Wl,-dead_strip"] : ["-Wl,--gc-sections", "-ldl", "-lm"]
    execFileSync(process.env.CC || "cc", ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror",
      "-I", lib, "-I", dir, "-Iplatform/native/macos", "tests/riftfall/uncapped.c", join(lib, "game.a"),
      "-lz", "-pthread", ...platform, "-o", exe], { cwd: root, stdio: "inherit" })
    const trace = execFileSync(exe, [await artwork(project), tape], { maxBuffer: 24 << 20 })
    writeFileSync(file, trace, { flag: "wx" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Live evidence compares complete pixel buffers at significant frames.
// Here we sample 32 different locations on *every* subframe of a whole run.
const samples = new Uint32Array(32)
function fingerprint(pixels, tick, phase) {
  for (let i = 0; i < samples.length; i++) {
    const at = (i * 16649 + tick * 131 + phase * 73) % (960 * 540)
    samples[i] = pixels.readUInt32LE(at * 4)
  }
  return worldHash(samples)
}

export async function uncapped(dir, replay, record, garden = false) {
  const file = join(dir, "uncapped.csv")
  const tape = openTape(readFileSync(replay))
  if (record) await capture(file, replay)
  const lines = readFileSync(file, "utf8").trimEnd().split("\n")
  const [tag, wall, cpu, hash] = lines.pop().split(",")
  assert.equal(tag, "total")
  assert.equal(lines.length, tape.length)
  assert.ok(Number.isSafeInteger(+wall) && +wall > 0 && Number.isSafeInteger(+cpu) && +cpu > 0)
  assert.equal(+hash, tape.finalHash)
  const world = await machine(project, true)
  world.reset(tape.seed, tape.profile, tape.version)
  const pairs = [], loads = []
  let last = -1, total = 0
  for (let i = 0; i < lines.length; i++) {
    const fields = lines[i].split(",")
    assert.ok(fields.length === 6 && fields.every(field => /^\d+$/.test(field) && Number.isSafeInteger(+field)))
    const [index, room, first, second, elapsed, decode] = fields.map(Number)
    assert.equal(index, i)
    world.tick(...tape.at(i))
    const s = world.s
    const expected = s[0] === 8 ? 86 + s[10] : s[292] ? 6 + (s[292] - 1) * 8 + s[5] : s[39]
    assert.equal(room, expected, "cached scene at tick " + i)
    assert.ok(elapsed > 0 && decode <= elapsed && (decode > 0) === (room !== last))
    if (decode) loads.push({ room, ms: decode / 1e6 })
    last = room
    assert.equal(fingerprint(world.draw(128, true), i, 0), first, "half frame " + i)
    assert.equal(fingerprint(world.draw(256, true), i, 1), second, "whole frame " + i)
    pairs.push(elapsed / 1e6)
    total += elapsed
  }
  assert.equal(worldHash(world.s), +hash)
  assert.ok(total <= +wall)
  const loaded = loads.map(({ room }) => room)
  if (garden) {
    // One preview per route and one load per distinct chamber. Drawing a
    // second subframe or opening a draft must never invalidate this cache.
    assert.deepEqual(loaded, [86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 78, 79, 80, 81, 82, 83, 84, 85])
  } else assert.deepEqual(loaded.sort(), [1, 2, 3, 4, 5])
  return { frames: 2 * tape.length, hash: +hash, wallMs: +wall / 1e6, cpuMs: +cpu / 1e6,
    framesPerSecond: Math.round(2e9 * tape.length / +wall), loads,
    pairMs: { median: percentile(pairs, .50), p95: percentile(pairs, .95), p99: percentile(pairs, .99) } }
}
