// Independent Wasm reference. Deliberately replay the prefix from the start
// to check the native branch worker, which restores a snapshot instead.
import { defaultTicks, maxTicks, record, replay } from "../../tools/pixels/agent.mjs"

function whole(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`${name} must be a whole number from ${min} to ${max}.`)
  }
}

// Verifies the recording, repeats its exact inputs before `at`, replaces that one input
// and lets the policy finish. The branch keeps the seed, profile and rules it came from.
export function fork(world, parent, { at, input, policy = 0, recorded = false,
  limit = recorded ? parent.length : Math.min(at + defaultTicks, maxTicks) }) {
  const original = replay(world, parent, at)
  whole("The tick limit", limit, at + 1, recorded ? parent.length : maxTicks)
  // The messages at this tick arrived before the key we are replacing.
  if (original.at.input[3]) input = [...input.slice(0, 3), original.at.input[3]]
  const branch = record(world, parent, tick => {
    if (tick < at) return parent.at(tick)
    // Opening the branch cleared the bot's notes and a recorded input never touches them.
    if (tick > at && recorded) return tick < limit && parent.at(tick)
    if (tick > at) return tick < limit && world.outcome() === "running" && [world.agent(policy), 0, 0]
    if (world.codec.worldHash(world.s) !== original.at.hash) throw Error("The recorded prefix changed.")
    return input
  }, recorded ? limit : at + 1)
  return { ...branch, parent: original.hash, at: { ...original.at, replacement: input } }
}
