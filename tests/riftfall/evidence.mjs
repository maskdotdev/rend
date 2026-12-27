// Rebuild each world at the recorded subframe. Pixels exposes its IOSurface.
// Metal exposes the submitted list plus a stage-sized render of that list.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { project } from "../../tools/riftfall/build.mjs"
import { quadCamera } from "../../tools/pixels/camera.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"
import { machine, summary, Tape } from "../../tools/riftfall/world.mjs"

const fixed = x => Math.round(x * 1000) / 1000
export function percentile(values, p) {
  assert.ok(values.length)
  const a = values.slice().sort((l, r) => l - r)
  return fixed(a[Math.max(0, Math.ceil(p * a.length) - 1)])
}

function rows(file) {
  const [header, ...body] = readFileSync(file, "utf8").trim().split("\n")
  assert.equal(header, "input,mode,room,tick,alpha,work_ms,target,submitted,bytes,peak,shot")
  assert.ok(body.length >= 2, "No frames")
  const fields = header.split(",")
  return body.map(line => {
    const values = line.split(",").map(Number)
    assert.equal(values.length, fields.length)
    assert.ok(values.every(Number.isFinite) && !line.split(",").some(x => x.trim() === ""))
    const [input, mode, room, tick, alpha, work, target, submitted, bytes, peak, shot] = values
    assert.ok([input, mode, room, tick, alpha, bytes, peak, shot].every(Number.isSafeInteger))
    assert.ok(input >= 1 && input <= 216000 && alpha >= 0 && alpha <= 256 && (shot === 0 || shot === 1))
    assert.ok(work > 0 && target > 0 && submitted > 0 && bytes > 0 && peak > 0)
    return Object.fromEntries(fields.map((field, i) => [field, values[i]]))
  })
}

export function analysis(frames) {
  // Last Light holds a single static pose until the player chooses an
  // action. Identify it by replaying the journal, never by the gap length.
  const play = frames.filter(frame => frame.mode === 1 && !frame.waiting)
  const frozenFrames = frames.filter(frame => frame.waiting).length
  const work = play.map(f => f.work_ms)
  let elapsed = 0, intervals = 0, above = 0, worst = 0
  const longGaps = []
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i]
    assert.ok(b.submitted > a.submitted && b.input >= a.input)
    if (a.mode !== 1 || b.mode !== 1 || a.room !== b.room || a.waiting || b.waiting) continue
    const dt = b.submitted - a.submitted
    elapsed += dt
    intervals++
    worst = Math.max(worst, dt)
    if (dt > 1.5 / 120) {
      above++
      if (longGaps.length < 20) longGaps.push({ tick: b.tick, ms: fixed(dt * 1000),
        previousCapture: !!a.shot, previousWorkMs: fixed(a.work_ms), workMs: fixed(b.work_ms) })
    }
  }
  assert.ok(intervals > 0)
  return { frames: play.length, frozenFrames, combatSeconds: fixed(elapsed), intervals,
    submissionsPerSecond: fixed(intervals / elapsed), gapsOver12_5ms: above, maxGapMs: fixed(worst * 1000),
    workMs: { median: percentile(work, 0.5), p95: percentile(work, .95), p99: percentile(work, .99),
      max: percentile(work, 1) },
    medianPhysicalBytes: percentile(play.map(f => f.bytes), 0.5),
    // proc_pid_rusage can return a current value a page or two above its
    // lifetime counter in the same sample. Never understate either reading.
    peakPhysicalBytes: frames.reduce((high, f) => Math.max(high, f.bytes, f.peak), 0), longGaps }
}

export async function verifyNative(dir, seed = 1, profile = 0, record = true, replay = null) {
  const file = name => join(dir, name)
  const read = name => readFileSync(file(name))
  const frames = rows(file("frames.csv"))
  const inputs = read("inputs.bin")
  assert.equal(inputs.length, 12 * frames.at(-1).input)
  const world = await machine(true, true)
  const paint = project.renderer === "quads" && await quadCamera(project)
  const tape = new Tape(seed, profile, replay?.version)
  world.reset(seed, profile, replay?.version)
  const shots = [], rooms = new Set()
  let next = 0
  for (const f of frames) {
    while (next < f.input) {
      const pos = next++ * 12
      const input = [0, 4, 8].map(k => inputs.readUInt32LE(pos + k))
      const watching = replay && next <= replay.length
      if (watching) assert.deepEqual(input, replay.at(next - 1))
      if (world.tick(...input, undefined, !watching) === 1) assert.ok(tape.append(...input))
    }
    const s = world.visible
    f.waiting = world.waiting
    assert.deepEqual([s[0], s[5], s[3]], [f.mode, f.room, f.tick], "Displayed world at input " + f.input)
    if (s[0] === 1) rooms.add(s[39])
    if (!f.shot) continue
    const name = f.input + "-" + f.alpha + ".bgra"
    const bgra = read(name)
    const shot = { name, room: s[5] + 1, mode: s[0], hash: createHash("sha256").update(bgra).digest("hex") }
    if (paint) {
      const list = world.frame(f.alpha)
      const packet = Buffer.from(list.buffer, list.byteOffset, list.byteLength)
      assert.ok(packet.equals(read(f.input + "-" + f.alpha + ".list")), "Mismatch in the submitted quads for " + name)
      const expected = paint(list, project.width, project.height)
      for (let i = 0; i < bgra.length; i += 4) [bgra[i], bgra[i + 2]] = [bgra[i + 2], bgra[i]]
      shot.difference = difference(expected, bgra, project.width)
      assert.ok(shot.difference.same, name + " differs from the reference " + JSON.stringify(shot.difference))
    } else assert.ok(world.draw(f.alpha, true).equals(bgra), "Mismatch between Wasm and Mac in " + name)
    shots.push(shot)
  }
  const s = world.visible
  assert.ok(Buffer.from(s.buffer, s.byteOffset, s.byteLength).equals(read("final.bin")), "Final world differs")
  const encoded = tape.encode(world.s)
  assert.ok(read("native.rfr").equals(encoded), "Mac and JS tape writers disagree")
  if (record) writeFileSync(file("session.rfr"), encoded, { flag: "wx" })
  else assert.ok(read("session.rfr").equals(encoded), "Input file differs from the receipt")
  const result = { ...summary(world, s), rooms: [...rooms], inputs: next, tapeBytes: encoded.length,
    wasmBytes: world.bytes, shots, ...analysis(frames) }
  if (record) writeFileSync(file("evidence.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" })
  else assert.deepEqual(JSON.parse(read("evidence.json").toString()), result, "Result differs from receipt")
  return result
}
