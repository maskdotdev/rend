// Adapter for WebAssembly, game artwork and the browser-independent GLSL painter.
// Blood owns the runs, the requested pixels, the flash meter and all verdicts.
// One machine per batch. Frames are packed RGBA, followed by the observations
// for that tape. No base64, full-resolution screenshots or temporary images.
import { readFileSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { camera } from "./camera.mjs"
import { machine } from "./machine.mjs"
import { artwork, headless } from "./build.mjs"
import { withPatch } from "./patch.mjs"

const { project: raw, jobs, xs, ys } = JSON.parse(readFileSync(0, "utf8"))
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

await headless(project)
let reason = "", visual = true, world, draw
try { await artwork(project) } catch (error) {
  visual = false
  reason = "Its art could not be made, so nothing was drawn. " + error.message.split("\n")[0]
}
async function open() {
  world = await machine(project, visual)
  if (visual && !reason) {
    try { draw = await camera(project, world, { xs, ys }) }
    catch (error) { reason = "Its picture could not be drawn. " + error.message.split("\n")[0] }
  }
}
await open()
await send({ visual, reason })
for (const { file, from, count, after, output } of jobs) {
  if (!file) { await send({}); continue }
  if (!world) await open()
  const tape = world.codec.openTape(readFileSync(file))
  let tick = 0, frames = 0
  try {
    world.reset(tape.seed, tape.profile, tape.version, tape.first)
    const played = new world.codec.Tape(tape.seed, tape.profile, tape.version)
    let end
    for (; tick < tape.length + after; tick++) {
      const input = tick < tape.length ? tape.at(tick) : [0, 0, 0, world.places ? world.arrivals() : undefined]
      played.append(...input)
      world.tick(...input)
      if (visual && tick >= from && tick < from + count) {
        if (draw) await frame(await draw())
        else world.draw()
        frames++
      }
      if (tick + 1 === tape.length) {
        const outcome = world.outcome(), hash = world.codec.worldHash(world.s)
        end = { outcome: outcome === "running" ? "unfinished" : outcome, inputs: tape.length, hash, metrics: world.observe() }
        if (hash !== tape.finalHash) writeFileSync(output, played.encode(world.s))
      }
    }
    if (after) writeFileSync(output + ".tail", played.encode(world.s))
    await send({ ...end, frames })
  } catch (error) {
    await send({ error: error.message, tick, frames })
    world = draw = undefined
  }
}
