// No scenario rules in this worker. Drive the actual project's Snap policy,
// record through Rend's tape codec, then verify before presenting the run.
import { game } from "./common.mjs"
const limit = 14400
let players = []
function simulate(world, seed, record = false) {
  const profile = world.startProfile(0)
  const tape = record ? new world.codec.Tape(seed, profile) : null
  world.reset(seed, profile)
  let ticks = 0
  while (world.outcome() === "running" && ticks < limit) {
    const key = world.agent(0)
    tape?.append(key, 0, 0)
    world.tick(key)
    ticks++
  }
  const row = {
    seed,
    ticks,
    outcome: world.outcome(),
    hash: world.codec.worldHash(world.s),
    ...world.observe(),
  }
  if (tape) row.bytes = tape.encode(world.s)
  return row
}
async function play(data) {
  if (data.type === "run") {
    const world = await game("quiver", false, data.code)
    for (let seed = data.start; seed <= data.end; seed += 100) {
      const rows = []
      for (let n = seed; n <= Math.min(seed + 99, data.end); n++) rows.push(simulate(world, n))
      postMessage({ rows, done: seed + 100 > data.end })
    }
    return
  }
  if (data.type === "case") {
    players = await Promise.all(
      data.samples.map(async (sample) => {
        const world = await game("quiver", true, sample.code)
        const row = simulate(world, data.seed, true)
        if (
          row.hash !== sample.row.hash ||
          row.ticks !== sample.row.ticks ||
          row.outcome !== sample.row.outcome
        )
          throw Error("The replay diverged from the test run.")
        const tape = world.codec.openTape(row.bytes)
        world.reset(tape.seed, tape.profile, tape.version)
        const releases = []
        let prev = 0
        for (let i = 0; i < tape.length; i++) {
          const keys = tape.at(i)
          if (prev && !keys[0]) releases.push(i)
          prev = keys[0]
          world.tick(...keys)
        }
        if (world.codec.worldHash(world.s) !== row.hash) throw Error("Recorded inputs failed verification.")
        return { world, row, tape, releases, at: tape.length }
      }),
    )
    postMessage({ cases: players.map(({ row, releases }) => ({ row, releases })) })
    return
  }
  const frames = players.map((p) => {
    const { world, tape } = p,
      goal = Math.min(data.tick, tape.length)
    if (goal < p.at) {
      world.reset(tape.seed, tape.profile, tape.version)
      p.at = 0
    }
    while (p.at < goal) world.tick(...tape.at(p.at++))
    return world.draw().slice()
  })
  postMessage(
    { frames, tick: data.tick },
    frames.map((f) => f.buffer),
  )
}
onmessage = ({ data }) => play(data).catch((e) => postMessage({ error: e.message }))
