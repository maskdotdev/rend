// Plays runs in a game's Wasm module for ./rend check, in a thread of its own. Each run is recorded, replayed at once
// in the memory it left behind and, on request, drawn. Everything it finds comes with the recording that shows it.
import { parentPort, workerData } from "node:worker_threads"
import { replay } from "./agent.mjs"
import { camera } from "./camera.mjs"
import { flashes } from "./flash.mjs"
import { machine } from "./machine.mjs"
import { ownPolicy, policyNumber } from "./press.mjs"

const { project, visual, judged } = workerData, { typed } = project
const AFTER = 60 // ticks played once a run is over
let world, shown // the machine and a function that draws what it holds

// `draw` is the first input to draw after and how many frames to draw from there.
async function play({ policy, seed, profile, limit, draw }) {
  world ??= await machine(project, visual, false, undefined, "press")
  // Only what the meter reads is drawn, each pixel as in the whole picture.
  if (draw && judged) shown ??= await camera(project, world, flashes(project).spots)
  const number = policyNumber(project.policies, policy), own = ownPolicy(number)
  const start = profile ?? (own < 0 ? 0 : world.startProfile(own))
  const tape = new world.codec.Tape(seed, start), look = draw && judged && flashes(project)
  const save = () => tape.encode(world.s)
  let frames = 0, flash
  const step = (keys, x, y) => {
    const batch = world.places ? world.arrivals() : undefined
    // Recorded first, so a trap is in the recording that shows it.
    tape.append(keys, x, y, batch)
    world.tick(keys, x, y, batch)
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
      const input = number === own ? undefined : world.press(number, seed, tape.length)
      const drawing = input ? step(input[0], input[1], input[2]) : step(world.agent(own), 0, 0)
      if (drawing) await drawing
    }
    const outcome = world.outcome(), inputs = tape.length, bytes = inputs ? save() : undefined
    const result = { outcome: outcome === "running" ? "unfinished" : outcome, inputs, metrics: world.observe(), hash: world.codec.worldHash(world.s), bytes }
    if (!bytes) return result
    // The last blow is often the brightest moment. A typed world is drawn after its end further down.
    if (look && !typed && outcome !== "running") for (let i = 0; i < AFTER; i++) step(0, 0, 0)
    let differs
    try { replay(world, world.codec.openTape(bytes)) } catch (error) { if (error instanceof WebAssembly.RuntimeError) throw error; differs = true }
    if (typed && outcome !== "running" && !differs) {
      const end = world.s.slice()
      for (let i = 0; i < AFTER; i++) {
        const input = i < AFTER / 3 ? [0, 0, 0] : world.press(policyNumber([], "+sweep"), seed, i)
        await step(input[0], input[1], input[2])
        const word = end.findIndex((value, at) => value !== world.s[at])
        if (word < 0) continue
        const bytes = save(), after = world.s.slice()
        await step(input[0], input[1], input[2])
        return { ...result, frames, flash, moved: { word, input: [...input], bytes, rests: after.every((value, at) => value === world.s[at]) } }
      }
    }
    return { ...result, frames, flash, differs }
  } catch (error) {
    const failed = { error: error.message, tick: tape.length - 1, frames, flash, bytes: tape.length ? save() : undefined }
    world = shown = undefined // a trapped module cannot be trusted with another run
    return failed
  }
}

parentPort.on("message", async job => {
  try { parentPort.postMessage(await play(job)) } catch (error) { parentPort.postMessage({ broken: error.message }) }
})
