// Bots that know nothing about a game. They get its keys, tick, restore, outcome and one progress number.
// This list and every definition in METRICS were fixed before anyone rated anything. Changing either
// changes `definitions`, and the verdict refuses measurements made under other ones.
import { readFileSync } from "node:fs"
import { createGameSync } from "../../platform/web/game.mjs"
import { games } from "./variants.mjs"
import { pixelMachine, sha, stageModule } from "./build.mjs"

export const LIMIT = 7200 // ticks. Two minutes ends any run
export const SEEDS = 12
const MATTERS = 15 // progress, where a whole run is worth about 1000
const RESULT = { win: 500, loss: -500, running: 0 }

// Every bot but the first two imagines `width` plans for the next `horizon` ticks, follows the best one for
// `commit` ticks and thinks again. With `delay` it acts on a picture that old, although it remembers its own
// choices since. `late` spreads each change of keys over that many ticks, and `slip` is the chance to press
// something else. 15 ticks are 250 ms.
export const BOTS = {
  idle: { width: 0, idle: true },
  random: { width: 0, commit: 8 },
  hasty: { width: 8, horizon: 24, commit: 8 },
  tired: { width: 12, horizon: 90, commit: 24, delay: 24, late: 6, slip: 0.1 },
  human: { width: 24, horizon: 120, commit: 15, delay: 15, late: 3, slip: 0.04 },
  perfect: { width: 32, horizon: 120, commit: 8 },
}

/** What every variant is measured by. `m` holds the raw means. Nothing else may enter the verdict. */
export const METRICS = {
  skill: ["Score of the human-like bot above random play", m => m.ladder.human.score - m.ladder.random.score],
  precision: ["Score a perfect hand adds to the human-like bot", m => m.ladder.perfect.score - m.ladder.human.score],
  depth: ["Score that looking two seconds ahead adds to looking 0.4 seconds ahead", m => m.ladder.perfect.score - m.ladder.hasty.score],
  inputsNeeded: ["Average score lost when one input is removed", m => mean(Object.values(m.without).map(w => m.ladder.human.score - w.score))],
  heldKey: ["Best score from holding one input all run, relative to the human-like bot", m => Math.max(...Object.values(m.held).map(h => h.score)) - m.ladder.human.score],
  choices: ["Share of decisions where the best plan clearly beats the middle one", m => m.ladder.human.choices],
  variety: ["Bits of entropy in the keys held", m => m.ladder.human.variety],
  seeds: ["Spread of scores between seeds", m => m.ladder.human.spread],
  length: ["Seconds in a run", m => m.ladder.human.seconds],
  closeCalls: ["Times a minute when most plans lose ground and the chosen one does not", m => m.ladder.human.closeCalls],
  wins: ["Share of runs the human-like bot wins", m => m.ladder.human.wins],
}
export const definitions = sha(readFileSync(new URL(import.meta.url)) + JSON.stringify(Object.entries(games)
  .map(([name, { inputs, opening, progress }]) => [name, inputs, opening, String(progress)]))).slice(0, 16)

export const mean = list => list.reduce((a, b) => a + b, 0) / list.length

/** One interface for both kinds of game. `hold` stops when the run ends and returns the ticks it played. */
export async function open(variant) {
  const { host, progress, opening = [] } = games[variant.game]
  if (host === "pixels") {
    const g = await pixelMachine(variant)
    return {
      reset(seed) { g.reset(seed); for (const keys of opening) g.tick(keys) },
      save: () => g.s.slice(), restore: s => g.restore(s),
      hold(keys, ticks) {
        let t = 0
        while (t < ticks && g.outcome() === "running") { g.tick(keys); t++ }
        return t
      },
      outcome: () => g.outcome(), progress: () => progress(g.observe()),
    }
  }
  const g = createGameSync(await stageModule(variant), { largeAtlas: true })
  const input = new Uint32Array(40), s = input.subarray(8)
  const send = (ticks, op = 0, value = 0) => {
    input.set([2, ticks, op, value, 0, 0, s[1], 0])
    s.set(g.step(input).subarray(0, 32))
  }
  return {
    reset(seed) { s.fill(0); send(0, 4, seed) },
    save: () => s.slice(), restore: w => s.set(w),
    hold(keys, ticks) {
      const from = s[1]
      if (s[3] === 0 && s[29] !== keys) send(0, 14, keys)
      for (let left = ticks; left > 0 && s[3] === 0; left -= 8) send(Math.min(left, 8))
      return s[1] - from
    },
    outcome: () => ["running", "loss", "win"][s[3]],
    progress: () => progress({ distance: s[5], length: s[6], hearts: s[4] }),
  }
}

function dice(seed) {
  let r = Math.imul(seed, 2654435761) >>> 0 || 1
  const below = n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
  const chance = () => below(1 << 20) / (1 << 20)
  return { below, chance, bell: () => (chance() + chance() + chance() + chance() - 2) * Math.sqrt(3) }
}

/** Plays one run. `keys` are the masks this bot may use. */
export function play(game, bot, keys, seed) {
  const { width, horizon = 0, commit = 8, delay = 0, late = 0, slip = 0, idle = false } = bot
  const { below, chance, bell } = dice(seed)
  const press = () => {
    if (!keys.length || below(4) === 0) return 0
    const key = keys[below(keys.length)]
    return below(3) ? key : key | keys[below(keys.length)]
  }
  const piece = () => [press(), 2 + below(1 << (3 + below(5)))]
  // A plan is a list of [keys, ticks] that covers the horizon.
  const extend = plan => {
    let covered = plan.reduce((sum, [, ticks]) => sum + ticks, 0)
    while (covered < horizon) { const next = piece(); plan.push(next); covered += next[1] }
    return plan
  }
  const skip = (plan, ticks) => {
    const rest = []
    for (const [mask, length] of plan) {
      if (ticks >= length) ticks -= length
      else { rest.push([mask, length - ticks]); ticks = 0 }
    }
    return rest
  }
  const spread = (plan, ticks) => plan.flatMap(([mask, length]) => Array(length).fill(mask)).slice(0, ticks)
  const value = () => game.progress() + RESULT[game.outcome()]
  const run = plan => {
    let left = horizon
    for (const [mask, ticks] of plan) {
      if (left <= 0 || game.hold(mask, Math.min(ticks, left)) < Math.min(ticks, left)) break
      left -= ticks
    }
    return value()
  }
  // Holds equal neighbors in one call.
  const perform = masks => {
    let done = 0
    for (let i = 0; i < masks.length;) {
      let j = i
      while (j < masks.length && masks[j] === masks[i]) j++
      done += game.hold(masks[i], j - i)
      i = j
    }
    return done
  }

  game.reset(seed)
  let ticks = 0, decisions = 0, mattered = 0, close = 0, best = null
  let queue = Array(delay).fill(0), hand = 0, wanted = 0, aim = 0, lag = 0
  const used = new Map()
  while (ticks < LIMIT && game.outcome() === "running") {
    let next
    if (!width) next = Array(commit).fill(idle ? 0 : press())
    else {
      const now = game.save()
      if (delay) perform(queue)
      const then = game.save(), before = value(), values = []
      let top = -Infinity, chosen
      for (let i = 0; i < width; i++) {
        let plan
        if (best && i === 0) plan = best
        else if (best && i % 2) { // change one part of the plan it already has
          plan = best.slice()
          plan[below(plan.length)] = piece()
          extend(plan)
        } else plan = extend([])
        if (i) game.restore(then)
        const v = run(plan)
        values.push(v)
        if (v > top) { top = v; chosen = plan }
      }
      game.restore(now)
      const middle = values.sort((a, b) => a - b)[width >> 1]
      decisions++
      if (top - middle > MATTERS) mattered++
      if (middle < before - MATTERS && top >= before - MATTERS) close++
      next = spread(chosen, commit)
      best = extend(skip(chosen, commit))
    }
    queue.push(...next)
    const intended = queue.splice(0, commit)
    // The hand follows each change of plan a little late, and sometimes finds the wrong keys until the next one.
    const done = intended.map(mask => {
      if (mask !== wanted) {
        wanted = mask
        aim = chance() < slip ? press() : mask
        lag = Math.round(Math.abs(bell()) * late)
      }
      if (lag > 0) lag--
      else hand = aim
      return hand
    })
    for (const mask of done) used.set(mask, (used.get(mask) ?? 0) + 1)
    ticks += perform(done)
  }
  const total = [...used.values()].reduce((a, b) => a + b, 0)
  let variety = 0
  for (const n of used.values()) variety -= n / total * Math.log2(n / total)
  return { seed, score: value() / 1000, outcome: game.outcome(), ticks, variety,
    choices: decisions ? mattered / decisions : 0, closeCalls: close * 3600 / Math.max(ticks, 1) }
}

/** Means over runs, with the spread between seeds and the standard error of the score. */
export function summarize(runs) {
  const score = mean(runs.map(r => r.score))
  const spread = Math.sqrt(runs.reduce((sum, r) => sum + (r.score - score) ** 2, 0) / Math.max(1, runs.length - 1))
  return { runs: runs.length, score, error: spread / Math.sqrt(runs.length), spread, seconds: mean(runs.map(r => r.ticks)) / 60,
    wins: runs.filter(r => r.outcome === "win").length / runs.length, losses: runs.filter(r => r.outcome === "loss").length / runs.length,
    variety: mean(runs.map(r => r.variety)), choices: mean(runs.map(r => r.choices)), closeCalls: mean(runs.map(r => r.closeCalls)) }
}
