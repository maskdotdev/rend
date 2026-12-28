// Plays runs in a game's Wasm module for ./rend check, in a thread of its own. Each run is recorded, replayed at once
// in the memory it left behind and, on request, drawn. Everything it finds comes with the recording that shows it. It also
// plays a recording again with the game's own messages at other moments.
import { parentPort, workerData } from "node:worker_threads"
import { replay } from "./agent.mjs"
import { camera } from "./camera.mjs"
import { flashes } from "./flash.mjs"
import { machine } from "./machine.mjs"
import { ownPolicy, policyNumber, press } from "./press.mjs"

const { project, visual, judged } = workerData, { typed } = project
const AFTER = 60 // ticks played once a run is over
const LATER = 60 // ticks that a message may come late
const SEEN = 240 // and in which its effect is drawn
let world, shown // the machine and a function that draws what it holds

// `draw` is the first input to draw after and how many frames to draw from there.
async function play({ policy, seed, profile, limit, draw }) {
  world ??= await machine(project, visual)
  // Only what the meter reads is drawn, each pixel as in the whole picture.
  if (draw && judged) shown ??= await camera(project, world, flashes(project).spots)
  const number = policyNumber(project.policies, policy), own = ownPolicy(number)
  const start = profile ?? (own < 0 ? 0 : world.startProfile(own))
  const tape = new world.codec.Tape(seed, start), look = draw && judged && flashes(project)
  const save = () => tape.encode(world.s)
  let frames = 0, flash
  const step = input => {
    if (world.places) input = [...input, world.arrivals()]
    // Recorded first, so a trap is in the recording that shows it.
    tape.append(...input)
    world.tick(...input)
    if (!draw || tape.length <= draw.from || frames === draw.count) return
    frames++
    if (!look) { world.draw(); return }
    if (world.places) return shown().then(measure)
    measure(shown())
  }
  function measure(pixels) {
    const found = look(pixels)
    if (found && !flash) flash = { ...found, from: found.from + draw.from, to: found.to + draw.from, bytes: save() }
  }
  // A game may refuse a profile that no run of it can save.
  try { world.reset(seed, start) } catch (error) {
    if (!/refused rend_open/.test(error.message)) throw error
    return { refused: true }
  }
  try {
    while (tape.length < limit && world.outcome() === "running") {
      const drawing = step(press(number, seed, tape.length, project) ?? [world.agent(own), 0, 0])
      if (drawing) await drawing
    }
    const outcome = world.outcome(), inputs = tape.length, bytes = inputs ? save() : undefined
    const result = { outcome: outcome === "running" ? "unfinished" : outcome, inputs, metrics: world.observe(), hash: world.codec.worldHash(world.s), bytes }
    if (!bytes) return result
    // The last blow is often the brightest moment. A typed world is drawn after its end further down.
    if (look && !typed && outcome !== "running") for (let i = 0; i < AFTER; i++) step([0, 0, 0])
    let differs
    try { replay(world, world.codec.openTape(bytes)) } catch (error) { if (error instanceof WebAssembly.RuntimeError) throw error; differs = true }
    if (typed && outcome !== "running" && !differs) {
      const end = world.s.slice()
      for (let i = 0; i < AFTER; i++) {
        const input = i < AFTER / 3 ? [0, 0, 0] : press(policyNumber([], "+sweep"), seed, i, project)
        await step(input)
        const word = end.findIndex((value, at) => value !== world.s[at])
        if (word < 0) continue
        const bytes = save(), after = world.s.slice()
        await step(input)
        return { ...result, frames, flash, moved: { word, input, bytes, rests: after.every((value, at) => value === world.s[at]) } }
      }
    }
    return { ...result, frames, flash, differs }
  } catch (error) {
    const failed = { error: error.message, tick: tape.length - 1, frames, flash, bytes: tape.length ? save() : undefined }
    world = shown = undefined // a trapped module cannot be trusted with another run
    return failed
  }
}

/** Numbers from 0 to 1, the same for the same seed. */
function chance(seed) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/** Plays a recording whose messages come later, twice or never. What a player did and the facts of a server stay where they
 *  were. It goes on until the last one is there. */
async function shake({ bytes, seed }) {
  world ??= await machine(project, visual)
  const from = world.codec.openTape(bytes), tape = new world.codec.Tape(from.seed, from.profile, from.version), random = chance(seed), due = new Map()
  const { queue } = project.messages
  const wait = (tick, message) => { if (due.has(tick)) due.get(tick).push(message); else due.set(tick, [message]) }
  let frames = 0, moved = 0, look = 0 // up to which tick it is drawn
  try {
    world.reset(from.seed, from.profile, from.version, from.first)
    for (let tick = 0; tick < from.length || due.size; tick++) {
      const [keys, x, y, batch = []] = tick < from.length ? from.at(tick) : from.at(from.length - 1).slice(0, 3), now = []
      for (let at = 0; at < batch.length; at += batch[at + 1] + 2) {
        const message = batch.subarray(at, at + batch[at + 1] + 2)
        // A picture arrives when this run has asked for it.
        if (message[0] === project.pictures?.kind) continue
        if (message[0] < 16) { now.push(message); continue }
        const fate = random()
        moved++
        if (fate > 0.1) wait(tick + (random() < 0.5 ? 0 : Math.floor(random() * LATER)), message)
        if (fate > 0.9) wait(tick + Math.floor(random() * LATER), message)
      }
      const mine = due.get(tick)
      if (mine) {
        due.delete(tick)
        for (const late of mine.splice(queue)) wait(tick + 1, late)
        now.push(...mine)
        look = tick + SEEN
      }
      const arrived = world.arrivals()
      if (arrived) now.push(arrived)
      const words = now.length ? Uint32Array.from(now.flatMap(part => [...part])) : undefined
      tape.append(keys, x, y, words)
      world.tick(keys, x, y, words)
      // Another half of the pictures in each round.
      if (visual && tick < look && (tick + seed) % 2) { world.draw(); frames++ }
    }
    return { frames, moved }
  } catch (error) {
    const failed = { error: error.message, tick: tape.length - 1, frames, moved, bytes: tape.length ? tape.encode(world.s) : undefined }
    world = shown = undefined
    return failed
  }
}

parentPort.on("message", async job => {
  try { parentPort.postMessage(await (job.bytes ? shake(job) : play(job))) } catch (error) { parentPort.postMessage({ broken: error.message }) }
})
