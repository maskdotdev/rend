// Independent Wasm reference for the practice checks.
// Practice for typed worlds: a disposable branch of a verified recording, from any of its inputs.
//
// It plays on a machine of its own that exists only while somebody practices. The caller hands over the bytes of a
// recording and never a running world, so no try can reach a live run, its bot's notes, its waiting input or a save.
// Every input goes through the same rend_advance as a script's, which never asks a host to save.
import { defaultTicks, maxTicks, replay } from "../../tools/pixels/agent.mjs"
import { machine } from "../../tools/pixels/machine.mjs"

// A try that sends its own size, fingers, wheel or line replaces the recorded one. Blood takes one of each per tick.
function join(recorded, own) {
  if (!recorded || !own) return own ?? recorded
  const kinds = new Set(), words = []
  for (let at = 0; at < own.length; at += 2 + own[at + 1]) if (own[at] < 16) kinds.add(own[at])
  for (let at = 0; at < recorded.length; at += 2 + recorded[at + 1]) {
    if (!kinds.has(recorded[at])) words.push(...recorded.subarray(at, at + 2 + recorded[at + 1]))
  }
  return Uint32Array.of(...words, ...own)
}

/**
 * Verifies the whole recording in `bytes`, then opens the world just before input `at`. `dir` names the folder of
 * an earlier build. As in a fork, a bot starts without notes and what a server sent with input `at` arrives again.
 */
export async function practice(project, bytes, { at, dir } = {}) {
  if (!project.typed) throw Error(`${project.title} has a world of words. Practice from any input needs a typed world`)
  if (!Number.isInteger(at)) throw Error("Practice needs the input to start from")
  let world = await machine(project, false, false, dir), start, inputs, failed
  const tape = world.codec.openTape(bytes)
  const parent = replay(world, tape, at, () => { start = [world.s.slice(), world.output.slice(), world.places?.slice()] })
  if (parent.at.outcome !== "running") throw Error(`The run was already over before input ${at}. Practice from an earlier one`)
  const recorded = parent.at.input[3]

  function open() {
    if (!world) throw Error("This practice was cancelled")
    return world
  }
  function sound() {
    if (failed) throw Error("The last input failed. Retry or cancel")
    return open()
  }
  function retry() {
    open().restore(...start) // this also clears the notes and the inbox
    inputs = []
    failed = false
  }
  retry()

  return {
    parent,
    /** Ticks of this try. */
    get ticks() { return open() && inputs.length },
    /** What a policy would hold now. Its notes belong to this try. */
    agent: policy => sound().agent(policy),
    /** Plays one input and returns the outcome. A try that is over takes no more. */
    tick(keys, x = 0, y = 0, own) {
      const world = sound()
      if (world.outcome() !== "running") throw Error("This try is over. Retry or cancel")
      if (at + inputs.length >= maxTicks) throw Error("This try reached the one-hour recording limit")
      const batch = join(inputs.length ? world.arrivals() : recorded, own)?.slice()
      failed = true // until the rules accepted it, since a trap can leave half a tick behind
      world.tick(keys, x, y, batch)
      failed = false
      inputs.push([keys, x, y, batch])
      return world.outcome()
    },
    /** The try so far, in the words of a replay. */
    look() {
      const world = sound()
      return { inputs: at + inputs.length, outcome: world.outcome(), metrics: world.observe(), hash: world.codec.worldHash(world.s) }
    },
    /** Goes back to the first moment and forgets this try. */
    retry,
    /** Drops the machine with everything in it. */
    cancel() { world = start = inputs = undefined },
    /** This try as an ordinary recording, from the first input of its parent. */
    encode() {
      const world = sound(), branch = new world.codec.Tape(tape.seed, tape.profile, tape.version)
      if (!inputs.length) throw Error("Play at least one input before keeping a try")
      for (let tick = 0; tick < at + inputs.length; tick++) {
        if (!branch.append(...tick < at ? tape.at(tick) : inputs[tick - at])) throw Error("The try exceeds the recording limit")
      }
      return branch.encode(world.s)
    },
  }
}

/** One whole try from the first moment: the steps of a script, then a policy if there is one. It stops when the try is over. */
export function attempt(branch, steps, policy, limit = defaultTicks) {
  branch.retry()
  let outcome = "running"
  for (const { input, ticks } of steps) for (let i = 0; i < ticks && outcome === "running"; i++) outcome = branch.tick(...input)
  const last = Math.min(limit, maxTicks - branch.parent.at.tick)
  while (policy !== undefined && outcome === "running" && branch.ticks < last) outcome = branch.tick(branch.agent(policy))
  return { practiced: branch.ticks, ...branch.look() }
}
