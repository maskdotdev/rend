// The public site runs a campaign on the visitor's computer. The browser
// receives only seeds and policy names. All decisions and rules live in Blood.
import { game } from "./runtime.mjs"
let player
onmessage = async ({ data }) => {
  try {
    const world = await (player ??= game("riftfall", false))
    const policy = world.project.policies.indexOf(data.policy)
    if (policy < 0) throw Error("Unknown Riftfall strategy.")
    const profile = world.startProfile(policy),
      rows = []
    for (let seed = data.start; seed < data.end; seed++) {
      world.reset(seed, profile)
      let inputs = 0
      while (inputs < 14400 && world.outcome() === "running") {
        world.tick(world.agent(policy))
        inputs++
      }
      const { kills, perfectDodges } = world.observe()
      rows.push({
        seed,
        inputs,
        outcome: world.outcome(),
        hash: world.codec.worldHash(world.s),
        dodges: perfectDodges,
        kills,
      })
    }
    postMessage({ rows })
  } catch (e) {
    postMessage({ error: e.message })
  }
}
