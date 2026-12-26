// The editor owns a disposable, seeded Rend pixel session. Pass its buffers
// intact to the production preview adopter, never read private game offsets.
import { game, binary } from "./common.mjs"
import { load, adopt } from "./pixel-preview.mjs"
let session, moduleBytes, fields, metrics
const world = ["run", "history", "previous"]
function view(s, name) {
  return new Uint32Array(s.game.memory.buffer, s.at[name], s.size[name])
}
const args = (...names) => names.flatMap((n) => [session.at[n], session.size[n]])
function call(fn, ...values) {
  if (session.game["rend_" + fn](...values) !== 1) throw Error("Rend refused " + fn)
}
const start = () => call("open", 2, 0, 1, 0, ...args(...world, "output"))
onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      const { project } = await (await fetch("/quiver.json")).json()
      moduleBytes = data.bytes || (await binary("/quiver.wasm"))
      session = await load(project, moduleBytes, [])
      if (data.previous) {
        // A candidate worker may be killed at any point without losing the old round.
        const old = await load(project, data.oldBytes || (await binary("/quiver.wasm")), [])
        const live = { game: old.game, seed: 2, profile: 0, version: 1, access: 0 }
        for (const key of [...world, "output"]) {
          live[key] = view(old, key)
          live[key].set(data.previous[key])
        }
        adopt(session, live)
      } else {
        call("prepare", ...args("art", "wall"))
        start()
      }
      fields = Object.keys(project.metrics)
      metrics = session.game.blood_alloc(fields.length * 4, 16)
    } else if (data.type === "test") {
      const sim = await game("quiver", false, moduleBytes),
        totals = []
      for (const policy of [0, 1]) {
        let wins = 0,
          idle = 0
        for (let seed = 1; seed <= 100; seed++) {
          sim.reset(seed, sim.startProfile(policy))
          for (let n = 0; n < 14400 && sim.outcome() === "running"; n++) sim.tick(sim.agent(policy))
          if (sim.outcome() === "win") wins++
          if (sim.outcome() === "running") idle++
        }
        totals.push({ wins, idle })
      }
      postMessage({ totals })
      return
    } else if (data.type === "reset") start()
    else
      for (let i = 0; i < data.steps; i++) {
        const input = data.agent ? session.game.rend_agent(...args("run"), 1, ...args("history")) : data.keys
        call("advance", input, 0, 0, 3, ...args(...world, "output"))
      }
    call("draw", ...args(...world, "art", "wall"), 256, ...args("pixels", "output"))
    const pixels = new Uint8ClampedArray(
      session.game.memory.buffer,
      session.at.pixels,
      session.size.pixels * 4,
    ).slice()
    if (session.game.rend_observe(...args("run"), metrics, fields.length) !== fields.length)
      throw Error("Observation refused")
    const values = new Uint32Array(session.game.memory.buffer, metrics, fields.length)
    const stats = Object.fromEntries(fields.map((key, i) => [key, values[i]]))
    const snapshot = Object.fromEntries([...world, "output"].map((n) => [n, view(session, n).slice()]))
    const outcome = ["running", "win", "loss"][session.game.rend_outcome(...args("run"))]
    postMessage({ pixels, stats, snapshot, outcome }, [pixels.buffer])
  } catch (e) {
    postMessage({ error: e.message })
  }
}
