// Bots that know nothing about a game. They get its keys, tick, restore, outcome and one progress number, and
// variants.mjs says how far ahead a player of each game can see. They read the world, not the picture.
// This file, predictions.mjs and the games' declarations were fixed before anyone rated anything. Changing one
// changes `definitions`, and the verdict refuses measurements made under other ones.
import { readFileSync } from "node:fs"
import { createGameSync, readEvents } from "../../platform/web/game.mjs"
import { games, variants } from "./variants.mjs"
import { pixelMachine, sha, stageModule } from "./build.mjs"

export const LIMIT = 7200 // ticks. Two minutes ends any run
export const SEEDS = 24
export const DECIDE = 8
const MATTERS = 15 // progress, where a whole run is worth about 1000
const RESULT = { win: 500, loss: -500, running: 0 }

// Every number that makes a bot human-like, for a newcomer, a regular and an expert. A tick is 1/60 s.
// "Spec" is section 6 of docs/research/3-humanlike-bots.md, which names the study behind each value.
const HUMAN = [
  // Hands
  ["reaction", [18, 15, 13], "ticks from picture to press. 300, 250 and 222 ms. Spec, Atari play and 11% faster experts"],
  ["device", [2, 2, 2], "ticks that screen and keyboard add. 30 ms. Spec, measured on one setup"],
  ["scatter", [2.4, 2.4, 2.4], "ticks of spread in a reaction. 40 ms, Woods 2015. Leaning late is judgement"],
  ["commit", [DECIDE, DECIDE, DECIDE], "ticks between decisions. 133 ms. Spec, a 2026 workshop paper gives 120 to 150"],
  ["precision", [0.11, 0.085, 0.058], "c of the timing equation. Click model, measured for others and gamers. Regular is between"],
  ["uptake", [25, 25, 25], "nu of the timing equation. Click model"],
  ["floor", [0.34, 0.34, 0.34], "delta of the timing equation. Click model"],
  ["gap", [9, 9, 9], "least ticks between two presses of a key. 150 ms. Spec, Hubel and Isaksen"],
  ["rapid", [12, 12, 12], "a press this soon after the last one can fail. 200 ms. Judgement"],
  ["miss", [0.04, 0.04, 0.04], "chance that such a press fails. Hubel, near the fastest rate"],
  ["wrong", [0.1, 0.05, 0.02], "chance of pressing another key. Spec, 5% measured with four choices. The rest is judgement"],
  ["tap", [3, 3, 3], "shortest hold in ticks. 50 ms. Judgement"],
  // Knowledge
  ["horizon", [60, 90, 120], "ticks planned ahead, or less where the game shows less. Judgement"],
  ["width", [8, 16, 24], "plans compared at each decision. Judgement"],
  ["misjudge", [0.6, 0.3, 0.1], "error in judging a plan, relative to how much the plans differ. Judgement"],
]
export const PRESETS = ["newcomer", "regular", "expert"]
/** What the specification asks for and this interface cannot give, because nothing says what is drawn where. */
export const NOT_MODELLED = ["time to tell similar things apart", "how many things are tracked", "crowding, contrast and gaze",
  "errors in judging speed", "aiming early in a window", "learning each attack by meeting it"]

// The others are for the exploratory measurements. A planner without hands presses at once and exactly.
export const BOTS = {
  idle: { width: 0, idle: true },
  random: { width: 0, commit: 8 },
  hasty: { width: 8, horizon: 24, commit: 8 },
  ...Object.fromEntries(PRESETS.map((name, i) => [name, Object.fromEntries(HUMAN.map(([value, of]) => [value, of[i]]))])),
  perfect: { width: 32, horizon: 120, commit: 8 },
}

const text = file => readFileSync(new URL(file, import.meta.url), "utf8")
export const definitions = sha(text("bots.mjs") + text("predictions.mjs") + JSON.stringify([Object.entries(games)
  .map(([name, { inputs, opening, progress, position, ahead, reroll }]) => [name, inputs, opening, String(progress), String(position), ahead, String(reroll)]),
  variants.map(v => [v.id, v.ahead])])).slice(0, 16)

export const mean = list => list.reduce((a, b) => a + b, 0) / list.length

const COLUMNS = 16, ROWS = 9
/** Average brightness of 16 by 9 parts of the screen, as if seen with narrowed eyes. */
function squint(pixels, width, height) {
  const cells = new Float64Array(COLUMNS * ROWS), counts = new Float64Array(COLUMNS * ROWS)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4, cell = Math.floor(y * ROWS / height) * COLUMNS + Math.floor(x * COLUMNS / width)
    cells[cell] += 0.3 * pixels[at] + 0.6 * pixels[at + 1] + 0.1 * pixels[at + 2]
    counts[cell]++
  }
  return Array.from(cells, (v, i) => v / counts[i])
}
/** The same from a list of draws. A sprite counts as a plain rectangle of its color. The backdrop is left out. */
function squintDraws(output) {
  const cells = Array(COLUMNS * ROWS).fill(0), wide = output[36] / COLUMNS, high = output[37] / ROWS
  for (let at = 40; at < 40 + output[32] * 12; at += 12) {
    if (output[at] === 2) continue
    const x = output[at + 1] - 4096, y = output[at + 2] - 4096, right = x + output[at + 3], bottom = y + output[at + 4], c = output[at + 9]
    const light = (0.3 * (c >>> 24) + 0.6 * (c >>> 16 & 255) + 0.1 * (c >>> 8 & 255)) * (c & 255) / 255
    for (let row = Math.max(0, Math.floor(y / high)); row < ROWS && row * high < bottom; row++) {
      for (let column = Math.max(0, Math.floor(x / wide)); column < COLUMNS && column * wide < right; column++) {
        const covered = (Math.min(right, (column + 1) * wide) - Math.max(x, column * wide)) * (Math.min(bottom, (row + 1) * high) - Math.max(y, row * high))
        cells[row * COLUMNS + column] += light * covered / (wide * high)
      }
    }
  }
  return cells
}

/** One interface for both kinds of game. `hold` returns the ticks it played. It stops when the run ends, and
 *  after `see()` also where the picture of that moment ends. `reroll` changes only what nobody can see yet. */
export async function open(variant, { visual = false } = {}) {
  const { host, progress, opening = [], position, reroll } = games[variant.game], ahead = variant.ahead ?? games[variant.game].ahead
  let limit = Infinity
  const shared = s => ({
    see() { if (position) limit = position(s) + ahead },
    unsee() { limit = Infinity },
    reroll: reroll && (below => { reroll(s, below) }),
  })
  if (host === "pixels") {
    const g = await pixelMachine(variant, visual), { width, height, metrics } = g.project
    const counted = Object.keys(metrics).filter(name => metrics[name] === "sum")
    return {
      ...shared(g.s),
      reset(seed) { limit = Infinity; g.reset(seed); for (const keys of opening) g.tick(keys) },
      save: () => g.s.slice(), restore: s => visual ? g.s.set(s) : g.restore(s),
      hold(keys, ticks) {
        let t = 0
        while (t < ticks && g.outcome() === "running" && !(position && position(g.s) >= limit)) { g.tick(keys); t++ }
        return t
      },
      outcome: () => g.outcome(), progress: () => progress(g.observe()),
      /** Totals that the game keeps, for games that report no events. */
      totals() { const now = g.observe(); return counted.map(name => now[name]) },
      picture: () => squint(g.draw(), width, height),
    }
  }
  const g = createGameSync(await stageModule(variant), { largeAtlas: true })
  const input = new Uint32Array(40), s = input.subarray(8)
  let reported = 0
  const send = (ticks, op = 0, value = 0) => {
    input.set([2, ticks, op, value, 0, 0, s[1], 0])
    const output = g.step(input)
    if (output[38]) reported += readEvents(output).length
    s.set(output.subarray(0, 32))
  }
  return {
    ...shared(s),
    reset(seed) { limit = Infinity; s.fill(0); send(0, 4, seed) },
    save: () => s.slice(), restore: w => s.set(w),
    hold(keys, ticks) {
      const from = s[1]
      if (s[3] === 0 && s[29] !== keys) send(0, 14, keys)
      // Near the edge of the picture it goes tick by tick, as one tick covers up to 20 units.
      for (let left = ticks; left > 0 && s[3] === 0 && position(s) < limit;) {
        const step = Math.min(left, limit - position(s) > 160 ? 8 : 1)
        send(step)
        left -= step
      }
      return s[1] - from
    },
    outcome: () => ["running", "loss", "win"][s[3]],
    progress: () => progress({ distance: s[5], length: s[6], hearts: s[4] }),
    events() { const n = reported; reported = 0; return n },
    picture() { input.set([2, 0, 0, 0, 0, 0, s[1], 0]); return squintDraws(g.frame(input)) },
  }
}

export function dice(seed) {
  let r = Math.imul(seed, 2654435761) >>> 0 || 1
  const below = n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
  const chance = () => below(1 << 20) / (1 << 20)
  return { below, chance, bell: () => (chance() + chance() + chance() + chance() - 2) * Math.sqrt(3) }
}

/** The worth of the world as it stands. */
export const worth = game => game.progress() + RESULT[game.outcome()]

/** Plans are lists of [keys, ticks]. */
export function planner(game, keys, horizon, { below }) {
  const press = () => {
    if (!keys.length || below(4) === 0) return 0
    const key = keys[below(keys.length)]
    return below(3) ? key : key | keys[below(keys.length)]
  }
  const piece = () => [press(), 2 + below(1 << (3 + below(5)))]
  return {
    press, piece,
    extend(plan) { // until it covers the horizon
      let covered = plan.reduce((sum, [, ticks]) => sum + ticks, 0)
      while (covered < horizon) { const next = piece(); plan.push(next); covered += next[1] }
      return plan
    },
    skip(plan, ticks) {
      const rest = []
      for (const [mask, length] of plan) {
        if (ticks >= length) ticks -= length
        else { rest.push([mask, length - ticks]); ticks = 0 }
      }
      return rest
    },
    run(plan) {
      let left = horizon
      for (const [mask, ticks] of plan) {
        if (left <= 0 || game.hold(mask, Math.min(ticks, left)) < Math.min(ticks, left)) break
        left -= ticks
      }
      return worth(game)
    },
  }
}

/** Turns intended keys into real presses. It never tells the planner what it got wrong. */
export function hands(bot, keys, { below, chance, bell }) {
  const { reaction, device, scatter, precision, uptake, floor, gap, rapid, miss, wrong, tap } = bot, notice = reaction + device
  const events = [], held = new Map(keys.map(k => [k, 0])), last = new Map(), down = new Map(), presses = []
  const add = (at, key, change) => { const e = { at, key, change }; events.push(e); return e }
  // The click model: the eye alone, or the eye and a rhythm after three regular gaps.
  const spread = seen => {
    const eye = precision * (1 / (Math.exp(uptake * seen / 60) - 1) + floor), [a, b, c, d] = presses.slice(-4)
    const gaps = [b - a, c - b, d - c], beat = (d - a) / 3
    if (!(Math.max(...gaps) - Math.min(...gaps) <= beat / 5)) return eye * 60
    const rhythm = precision * beat / 60
    return 60 * rhythm * eye / Math.hypot(rhythm, eye)
  }
  return {
    /** The press or release of a key that was already under way when this player took over. */
    follow(at, key, pressing) {
      add(at, key, pressing ? 1 : -1)
      if (pressing) { last.set(key, at); presses.push(at); down.set(key, { from: at, actual: key, fix: [] }) }
      else if (down.has(key)) down.get(key).until = at
    },
    /** `key` should change at tick `at`. A change that was planned before is timed, a new one is a reaction. */
    intend(now, at, key, pressing, planned) {
      const error = planned ? bell() * spread(at - now) : scatter * (-Math.log(1 - chance()) - 1)
      let when = Math.max(now, at + Math.round(error))
      if (pressing) {
        const before = last.get(key) ?? -Infinity
        when = Math.max(when, before + gap, (down.get(key)?.until ?? -Infinity) + 1)
        const others = keys.filter(k => k !== key)
        const actual = when - before < rapid && chance() < miss ? null : others.length && chance() < wrong ? others[below(others.length)] : key
        last.set(key, when)
        presses.push(when)
        const own = { from: when, actual, fix: [] }
        if (actual !== null) add(when, actual, 1)
        // A slip is noticed one reaction later, and put right if the key is still wanted.
        if (actual !== key) own.fix = [...(actual === null ? [] : [add(when + notice, actual, -1)]), add(when + notice, key, 1)]
        down.set(key, own)
      } else {
        const own = down.get(key)
        if (!own) return
        when = Math.max(when, own.from + tap)
        if (own.fix.length && when <= own.from + notice) {
          for (const e of own.fix) events.splice(events.indexOf(e), 1)
          if (own.actual !== null) add(when, own.actual, -1)
        } else add(when, key, -1)
        own.until = when
      }
    },
    /** The keys that are really down at tick `now`. */
    at(now) {
      for (let i = 0; i < events.length;) {
        if (events[i].at > now) { i++; continue }
        held.set(events[i].key, held.get(events[i].key) + events[i].change)
        events.splice(i, 1)
      }
      let mask = 0
      for (const [key, count] of held) if (count > 0) mask |= key
      return mask
    },
  }
}

/** Plays one run. `keys` are the masks this bot may use. With `from`, it takes over a run in progress: its
 *  `state`, and in `queue` the keys that were already on their way. */
export function play(game, bot, keys, seed, { from, record = false } = {}) {
  const { width, horizon = 0, commit = 8, reaction = 0, device = 0, misjudge = 0, idle = false } = bot
  const chances = dice(seed), { bell } = chances, delay = reaction + device
  const { press, piece, extend, skip, run } = planner(game, keys, horizon, chances)
  const hand = reaction ? hands(bot, keys, chances) : null
  const spread = (plan, ticks) => plan.flatMap(([mask, length]) => Array(length).fill(mask)).slice(0, ticks)

  if (from) { game.unsee(); game.restore(from.state) }
  else game.reset(seed)
  let ticks = 0, decisions = 0, mattered = 0, close = 0, best = null, events = 0
  const start = from?.ticks ?? 0
  // What the bot means to hold, by tick. The hand may do something else.
  const intended = from?.queue?.slice(0, delay) ?? []
  while (intended.length < delay) intended.push(0)
  const masks = [], used = new Map()
  let wanted = 0
  const pass = (mask, change) => {
    for (const key of keys) if ((mask ^ wanted) & key) change(key, (mask & key) !== 0)
    wanted = mask
  }
  if (hand) intended.forEach((mask, at) => pass(mask, (key, pressing) => hand.follow(at, key, pressing)))
  let totals = record ? game.totals?.() : undefined
  const rises = totals?.map(() => 0)
  while (start + ticks < LIMIT && game.outcome() === "running") {
    let next, planned
    if (!width) next = Array(commit).fill(idle ? 0 : press())
    else {
      const now = game.save()
      game.see()
      game.reroll?.(chances.below)
      for (let i = ticks; i < ticks + delay;) {
        let j = i
        while (j < ticks + delay && intended[j] === intended[i]) j++
        game.hold(intended[i], j - i)
        i = j
      }
      const then = game.save(), before = worth(game), plans = [], values = []
      for (let i = 0; i < width; i++) {
        let plan
        if (best && i === 0) plan = best
        else if (best && i % 2) { // change one part of the plan it already has
          plan = best.slice()
          plan[chances.below(plan.length)] = piece()
          extend(plan)
        } else plan = extend([])
        if (i) game.restore(then)
        plans.push(plan)
        values.push(run(plan))
      }
      game.unsee()
      game.restore(now)
      let pick = 0
      if (misjudge) {
        const middle = mean(values), error = misjudge * Math.sqrt(mean(values.map(v => (v - middle) ** 2)))
        const judged = values.map(v => v + error * bell())
        for (let i = 1; i < width; i++) if (judged[i] > judged[pick]) pick = i
      } else for (let i = 1; i < width; i++) if (values[i] > values[pick]) pick = i
      const chosen = plans[pick], sorted = values.slice().sort((a, b) => a - b), middle = sorted[width >> 1]
      decisions++
      if (sorted[width - 1] - middle > MATTERS) mattered++
      if (middle < before - MATTERS && values[pick] >= before - MATTERS) close++
      next = spread(chosen, commit)
      if (hand) { // which keys the last plan already meant to change now
        planned = new Set()
        let was = wanted
        for (const mask of best ? spread(best, commit) : []) {
          for (const key of keys) if ((mask ^ was) & key) planned.add(key)
          was = mask
        }
      }
      best = extend(skip(chosen, commit))
    }
    if (hand) next.forEach((mask, i) => pass(mask, (key, pressing) => hand.intend(ticks, ticks + delay + i, key, pressing, planned.has(key))))
    intended.push(...next)
    for (let i = 0; i < commit;) {
      const mask = hand ? hand.at(ticks) : intended[ticks]
      let n = 1
      if (!hand && !record) while (i + n < commit && intended[ticks + n] === mask) n++
      if (record) game.events?.()
      const done = game.hold(mask, n)
      if (record) {
        if (game.events) events += game.events()
        for (let k = 0; k < done; k++) masks.push(mask)
        if (totals) { const now = game.totals(); now.forEach((v, k) => { if (v > totals[k]) rises[k]++ }); totals = now }
      }
      used.set(mask, (used.get(mask) ?? 0) + done)
      ticks += done
      i += n
      if (done < n || start + ticks >= LIMIT) break
    }
  }
  // A total that rises on most ticks is a clock, not an event.
  if (rises) events = rises.reduce((sum, n) => sum + (n > ticks / 2 ? 0 : n), 0)
  let variety = 0
  for (const n of used.values()) if (n) variety -= n / ticks * Math.log2(n / ticks)
  return { seed, score: worth(game) / 1000, outcome: game.outcome(), ticks: start + ticks, variety, events: events * 3600 / Math.max(ticks, 1),
    choices: decisions ? mattered / decisions : 0, closeCalls: close * 3600 / Math.max(ticks, 1), ...(record && { masks }) }
}

/** Means over runs, with the spread between seeds and the standard error of the score. */
export function summarize(runs) {
  const score = mean(runs.map(r => r.score))
  const spread = Math.sqrt(runs.reduce((sum, r) => sum + (r.score - score) ** 2, 0) / Math.max(1, runs.length - 1))
  return { runs: runs.length, score, error: spread / Math.sqrt(runs.length), spread, seconds: mean(runs.map(r => r.ticks)) / 60,
    wins: runs.filter(r => r.outcome === "win").length / runs.length, losses: runs.filter(r => r.outcome === "loss").length / runs.length,
    events: mean(runs.map(r => r.events)), variety: mean(runs.map(r => r.variety)), choices: mean(runs.map(r => r.choices)),
    closeCalls: mean(runs.map(r => r.closeCalls)), scores: runs.map(r => r.score) }
}
