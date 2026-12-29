// The names and numbers of the players in tools/pixels/worker/src/press.blood. Only that file decides what they press,
// in the campaign worker and, through `press` of machine.mjs, in Wasm.
//
// Their names start with a plus, which no game can use: +hold0 presses nothing, +hold5 holds the keys in mask 5,
// +random and +sweep press on their own, and +stumble-NAME interrupts the game's policy NAME.
const HOLD = 0x80000000, STUMBLE = 0x40000000, RANDOM = 0x20000000, SWEEP = 0x20000001
export const STRIDE = 64

/** The number a worker knows this player by, or -1. */
export function policyNumber(policies, name) {
  const [, kind, rest] = name.match(/^\+(hold|stumble-|random$|sweep$)(.*)$/) ?? []
  if (!kind) return policies.indexOf(name)
  if (kind === "hold") return /^\d+$/.test(rest) && Number(rest) < HOLD ? HOLD + Number(rest) : -1
  if (kind === "stumble-") return policies.includes(rest) ? STUMBLE + policies.indexOf(rest) : -1
  return kind === "random" ? RANDOM : SWEEP
}

/** The number of the game's own policy that takes part, or -1. */
export const ownPolicy = number => number < RANDOM ? number : number >= STUMBLE && number < HOLD ? number - STUMBLE : -1

/** Ticks that a random player holds each press. */
export const pace = seed => 1 << seed % 6
