// The players of tools/pixels/worker/src/press.blood, for a run in Wasm. Both files must press the same keys.
// `./rend check` compares them on every run it plays in both.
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

function scramble(seed, n) {
  let h = Math.imul(seed + Math.imul(n, 0x9e3779b9) >>> 0, 0x85ebca6b) >>> 0
  h = Math.imul(h ^ h >>> 15, 0xc2b2ae35) >>> 0
  return (h ^ h >>> 16) >>> 0
}

const edge = (side, any, size) => side === 0 ? 0 : side === 1 ? size - 1 : any % size

function spread(index, keys) {
  let held = 0
  for (let bit = 0; bit < 31; bit++) {
    if (!(keys >>> bit & 1)) continue
    held |= (index & 1) << bit
    index >>>= 1
  }
  return held
}

/** [keys, x, y] for this tick, or nothing when the game's own policy decides. */
export function press(number, seed, tick, { keys, width, height }) {
  if (number < RANDOM) return
  if (number >= HOLD) return [number - HOLD, 0, 0]
  if (number >= STUMBLE && scramble((seed ^ 0x57ab1e) >>> 0, tick >>> 5) % 4) return
  const slot = number === SWEEP ? tick : tick >>> seed % 6
  const place = scramble((seed ^ 0x9013) >>> 0, slot)
  let held
  if (number === SWEEP) held = spread(Math.imul(Math.imul(seed, STRIDE) + tick, 0x9e3779b1) >>> 0, keys)
  else {
    const all = scramble((seed ^ 0x5eed) >>> 0, slot)
    held = keys & (all >>> 31 ? all & scramble(all, 1) & scramble(all, 2) : all)
  }
  return [held, edge(place & 3, place >>> 8, width), edge(place >>> 2 & 3, place >>> 18, height)]
}
