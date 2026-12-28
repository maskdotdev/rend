// Adapter for WebAssembly, game artwork and the browser-independent GLSL painter.
// Blood owns the runs, the requested pixels, the flash meter and all verdicts.
// One machine per batch. Frames are packed RGBA, followed by the observations
// for that tape. No base64, full-resolution screenshots or temporary images.
import { readFileSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { machine } from "./machine.mjs"
import { ownPolicy } from "./press.mjs"
import { artwork } from "./build.mjs"
import { withPatch } from "./patch.mjs"

const requests = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]()
const { project: raw, xs, ys } = JSON.parse((await requests.next()).value)
if (raw.initial) raw.initial = Uint32Array.from(raw.initial)
const project = raw.patch ? withPatch(raw, readFileSync(raw.patch, "utf8"), raw.patch) : raw
const send = async value => {
  const data = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  if (!process.stdout.write(Buffer.concat([header, data]))) await once(process.stdout, "drain")
}
const positions = Uint32Array.from(ys.flatMap(y => xs.map(x => y * project.width + x)))
async function frame(rgba) {
  const data = Buffer.allocUnsafe(4 + positions.length * 4)
  data.writeUInt32LE(0)
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4)
  const out = new Uint32Array(data.buffer, data.byteOffset + 4, positions.length)
  for (let i = 0; i < positions.length; i++) out[i] = pixels[positions[i]]
  if (!process.stdout.write(data)) await once(process.stdout, "drain")
}

let reason = "", visual = true, world, draw
if (!project.measure) try { await artwork(project) } catch (error) {
  visual = false
  reason = "Its art could not be made, so nothing was drawn. " + error.message.split("\n")[0]
}
async function open() {
  world = await machine(project, visual)
  if (!project.measure && visual && !reason) {
    try {
      const { camera } = await import("./camera.mjs")
      draw = await camera(project, world, { xs, ys })
    }
    catch (error) { reason = "Its picture could not be drawn. " + error.message.split("\n")[0] }
  }
}
await open()
await send({ visual, reason })
for await (const line of requests) {
  const { file, from, count, after, output, player } = JSON.parse(line)
  if (!file) { await send({}); continue }
  if (!world) await open()
  const tape = world.codec.openTape(readFileSync(file))
  let tick = 0, frames = 0
  try {
    world.reset(tape.seed, tape.profile, tape.version, tape.first)
    // Read the recorded inputs back in used memory, independently of the bot.
    function repeat(recording) {
      world.reset(recording.seed, recording.profile, recording.version, recording.first)
      for (let i = 0; i < recording.length; i++) world.tick(...recording.at(i))
      return world.codec.worldHash(world.s)
    }
    if (player === undefined) {
      await send({ hash: repeat(tape), expected: tape.finalHash })
      continue
    }
    const own = ownPolicy(player), played = new world.codec.Tape(tape.seed, tape.profile, tape.version)
    let end, recorded
    for (; tick < tape.length + after; tick++) {
      const keys = tick >= tape.length ? [0, 0, 0] :
        (player !== own && world.press(player, tape.seed, tick)) || [world.agent(own), 0, 0]
      const batch = world.places ? world.arrivals() : undefined
      played.append(keys[0], keys[1], keys[2], batch)
      world.tick(keys[0], keys[1], keys[2], batch)
      if (visual && tick >= from && tick < from + count) {
        if (draw) await frame(await draw())
        else world.draw()
        frames++
      }
      if (tick + 1 === tape.length) {
        const outcome = world.outcome(), hash = world.codec.worldHash(world.s)
        end = { outcome: outcome === "running" ? "unfinished" : outcome, inputs: tape.length, hash, metrics: world.observe() }
        recorded = played.encode(world.s)
        if (hash !== tape.finalHash) { writeFileSync(output, recorded); end.saved = true }
      }
    }
    if (after && draw) writeFileSync(output + ".tail", played.encode(world.s))
    await send({ ...end, frames, second: repeat(world.codec.openTape(recorded)) })
  } catch (error) {
    await send({ error: error.message, tick, frames })
    world = draw = undefined
  }
}
