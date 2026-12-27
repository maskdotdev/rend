// Plays, verifies and branches runs of any game. Every result comes from public
// inputs and the measurements the game names in its project.
import { playTrials } from "./worker.mjs"

export const maxTicks = 216000 // one hour at 60 ticks per second
export const defaultTicks = 14400

function whole(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`${name} must be a whole number from ${min} to ${max}.`)
  }
}

const observe = world => ({
  outcome: world.outcome(), metrics: world.observe(), hash: world.codec.worldHash(world.s),
})

// `next` returns [keys, x, y] with an optional fourth field of packed messages, or nothing to stop.
function record(world, { seed, profile, version, first }, next, recorded = 0) {
  world.reset(seed, profile, version, first)
  const tape = new world.codec.Tape(seed, profile, version)
  for (let input; (input = next(tape.length));) {
    if (world.places && tape.length >= recorded) {
      const ready = world.arrivals()
      if (ready) input = [...input.slice(0, 3), input[3] ? Uint32Array.of(...input[3], ...ready) : ready]
    }
    world.tick(...input)
    if (!tape.append(...input)) throw Error("The run exceeds the one-hour recording limit.")
  }
  return { seed, inputs: tape.length, ...observe(world), bytes: tape.encode(world.s) }
}

// Manual play uses the same normalized input, run limit and tape codec as an agent.
// A script may intentionally play past an outcome (for instance to start another round).
export function scripted(world, seed, steps) {
  let index = 0, until = 0, input
  return record(world, { seed, profile: 0 }, tick => {
    if (tick === until) {
      if (index === steps.length) return
      const step = steps[index++]
      input = step.input
      until += step.ticks
    }
    return input
  })
}

export function playtest(world, { seed = 1, policy = 0, limit = defaultTicks } = {}) {
  whole("The tick limit", limit, 1, maxTicks)
  return record(world, { seed, profile: world.startProfile(policy) }, tick =>
    tick < limit && world.outcome() === "running" && [world.agent(policy), 0, 0])
}

// Repeats the whole recording and requires its final world. `at` also reports the
// world just before that input. `see` runs at that moment, or on the verified final world
// without `at`. Anything it takes from an earlier moment is unverified until this returns.
export function replay(world, tape, at, see) {
  if (at !== undefined) whole("The input index", at, 0, tape.length - 1)
  let moment
  verifyTape(world, tape, at, (tick, input) => {
    moment = { tick, input, ...observe(world) }
    see?.()
  })
  const end = observe(world)
  if (at === undefined) see?.()
  return { seed: tape.seed, inputs: tape.length, ...end, ...(moment && { at: moment }) }
}

// Live clients verify against the exact module that was built for their
// revision. The ordinary player module does not need agent or metric exports.
export function verifyTape(world, tape, at, before) {
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  for (let tick = 0; tick < tape.length; tick++) {
    const input = tape.at(tick)
    if (tick === at) before(tick, input)
    world.tick(input[0], input[1], input[2], input[3], false)
  }
  const hash = world.codec.worldHash(world.s)
  if (hash !== tape.finalHash) throw Error("Replay diverged from the recorded state.")
  return hash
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

export async function batch(project, { seed, count, jobs, policy, limit }) {
  const { wallNs, cpuNs, ...result } = await playTrials(project, {
    seed, count, jobs, policy: project.policies[policy], ticks: limit,
  })
  return { ...result, wallMs: wallNs / 1e6, cpuMs: cpuNs / 1e6,
    inputsPerSecond: Math.round(result.inputs * 1e9 / Math.max(wallNs, 1)) }
}
