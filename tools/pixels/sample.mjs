// Adapter for WebAssembly, game artwork and the browser-independent GLSL painter.
// Blood owns the runs, the requested pixels, the flash meter and all verdicts.
// One machine per batch. Frames are packed RGBA, followed by the observations
// for that tape. No full-resolution screenshots or temporary images. Only a game
// whose own quad material the CPU refuses starts a browser, one for all its runs.
import { readFileSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { machine } from "./machine.mjs"
import { ownPolicy } from "./press.mjs"
import { artwork } from "./build.mjs"
import { withPatch } from "./patch.mjs"
import { nameShader } from "./presentation.mjs"

const requests = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]()
const { project: raw, xs, ys } = JSON.parse((await requests.next()).value)
if (raw.initial) raw.initial = Uint32Array.from(raw.initial)
const project = raw.patch ? withPatch(raw, readFileSync(raw.patch, "utf8"), raw.patch) : raw
const write = async data => { if (!process.stdout.write(data)) await once(process.stdout, "drain") }
const send = value => {
  const data = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  return write(Buffer.concat([header, data]))
}
const positions = Uint32Array.from(ys.flatMap(y => xs.map(x => y * project.width + x)))
function frame(rgba) {
  const data = Buffer.allocUnsafe(4 + positions.length * 4)
  data.writeUInt32LE(0)
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4)
  const out = new Uint32Array(data.buffer, data.byteOffset + 4, positions.length)
  for (let i = 0; i < positions.length; i++) out[i] = pixels[positions[i]]
  return write(data)
}
// The same for several pictures that arrive with nothing but these pixels.
function sampled(samples, count) {
  const each = samples.length / count, data = Buffer.alloc(samples.length + 4 * count)
  for (let i = 0; i < count; i++) samples.copy(data, i * (each + 4) + 4, i * each, (i + 1) * each)
  return write(data)
}

let reason = "", visual = true, world, draw, browser, Refused, batches
if (!project.measure) try { await artwork(project) } catch (error) {
  visual = false
  reason = "Its art could not be made, so nothing was drawn. " + error.message.split("\n")[0]
}
async function open() {
  world = await machine(project, visual)
  if (project.measure || !visual || reason || browser) return
  try {
    ({ Refused } = await import("../shade/painter.mjs"))
    const { camera } = await import("./camera.mjs")
    draw = await camera(project, world, { xs, ys })
  } catch (error) {
    reason = "Its picture could not be drawn. " + error.message.split("\n")[0]
    if (Refused && error instanceof Refused && project.presentation.quads && project.presentation.fragment) await fallback()
  }
}
async function fallback() {
  const chromium = await import("./pictures.mjs")
  try {
    browser = await chromium.sampler(project, { xs, ys })
    batches = chromium.batches
    reason = ""
  } catch (error) {
    reason += `. Chromium could not draw ${[project.presentation.fragment].flat().join(", ")} either. ${nameShader(chromium.pageError(error), project)}`
  }
}

async function play({ file, from, count, after, output, player }) {
  if (!file) return send({})
  if (!world) await open()
  const tape = world.codec.openTape(readFileSync(file))
  const judged = draw || browser, reel = browser && batches(browser.sample, sampled)
  let tick = 0, frames = 0, undrawn
  // A picture that cannot be drawn says nothing about the rules. The run goes on without pictures, and so do all later
  // ones. Blood then lists the flashing as not checked.
  function give(why) {
    reason = undrawn = why
    draw = undefined
  }
  // Every sampled picture has to be out before the answer.
  async function counted() {
    if (!reel) return { frames, undrawn }
    const { shown, failure } = await reel.finish()
    if (failure && !undrawn) {
      give(`${browser.drawnBy} stopped after ${shown} pictures of a run. ${failure}`)
      const { close } = browser
      browser = undefined
      await close().catch(() => {})
    }
    return { frames: shown, undrawn }
  }
  try {
    world.reset(tape.seed, tape.profile, tape.version, tape.first)
    // Read the recorded inputs back in used memory, independently of the bot.
    function repeat(recording) {
      world.reset(recording.seed, recording.profile, recording.version, recording.first)
      for (let i = 0; i < recording.length; i++) world.tick(...recording.at(i))
      return world.codec.worldHash(world.s)
    }
    if (player === undefined) return await send({ hash: repeat(tape), expected: tape.finalHash })
    const own = ownPolicy(player), played = new world.codec.Tape(tape.seed, tape.profile, tape.version)
    let end, recorded
    for (; tick < tape.length + after; tick++) {
      const keys = tick >= tape.length ? [0, 0, 0] :
        (player !== own && world.press(player, tape.seed, tick)) || [world.agent(own), 0, 0]
      const batch = world.places ? world.arrivals() : undefined
      played.append(keys[0], keys[1], keys[2], batch)
      world.tick(keys[0], keys[1], keys[2], batch)
      if (visual && tick >= from && tick < from + count) {
        if (reel) await reel.add(world.draw())
        else if (draw) {
          try { await frame(await draw()) } catch (error) {
            if (!(error instanceof Refused)) throw error
            give("Its picture could not be drawn. " + error.message.split("\n")[0])
          }
        } else world.draw()
        if (!undrawn) frames++
      }
      if (tick + 1 === tape.length) {
        const outcome = world.outcome(), hash = world.codec.worldHash(world.s)
        end = { outcome: outcome === "running" ? "unfinished" : outcome, inputs: tape.length, hash, metrics: world.observe() }
        recorded = played.encode(world.s)
        if (hash !== tape.finalHash) { writeFileSync(output, recorded); end.saved = true }
      }
    }
    if (after && judged) writeFileSync(output + ".tail", played.encode(world.s))
    const drawn = await counted()
    await send({ ...end, ...drawn, second: repeat(world.codec.openTape(recorded)) })
  } catch (error) {
    await send({ error: error.message, tick, ...await counted() })
    world = draw = undefined
  }
}

try {
  await open()
  await send({ visual, reason, drawnBy: browser?.drawnBy })
  for await (const line of requests) await play(JSON.parse(line))
} finally { await browser?.close() }
