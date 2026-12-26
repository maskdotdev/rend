// The three predictions, fixed before the first rating. For each one, higher means more wish to play again.
// None of them knows a game. They use the interface in bots.mjs and what is declared in variants.mjs.
import { BOTS, DECIDE, dice, mean, planner, play } from "./bots.mjs"

export const PREDICTIONS = {
  tension: "Share of the run in which the regular player's chance lies between 20% and 80%",
  lessons: "What a simple player trained on the first third of runs loses in the last third against one trained there",
  mastery: "How often the expert outscores the newcomer, from -1 for never to 1 for always",
}
/** What each prediction must beat. All of them come from the regular player's runs. */
export const BASELINES = { length: "run length", wins: "win rate", events: "events per minute" }

// ---- Tension ----
//
// From evenly spaced moments of a run, the regular plays on many times with fresh hands and, where the game
// allows it, a fresh unseen future. Success is a win. Where the regular wins less than RARE of its runs, it is
// a better score than its own median.
//
// Counting the moments between 20% and 80% would mostly measure noise: at a true 10%, sampling error alone puts
// many moments over the line. So this asks which spread of true chances makes all the counts together most
// likely (nonparametric maximum likelihood, by EM), and returns the part of that spread between the lines.
export const MOMENTS = 10, FUTURES = 24, TENSE_RUNS = 12
const RARE = 0.2, LOW = 0.2, HIGH = 0.8, STEPS = 50, ROUNDS = 2000

/** `counts` are [successes, tries] for every moment. */
export function openShare(counts) {
  const grid = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS)
  const likely = counts.map(([k, n]) => grid.map(p => p ** k * (1 - p) ** (n - k)))
  let weights = grid.map(() => 1 / grid.length)
  for (let round = 0; round < ROUNDS; round++) {
    const next = grid.map(() => 0)
    for (const row of likely) {
      const total = row.reduce((sum, v, i) => sum + v * weights[i], 0)
      for (let i = 0; i < row.length; i++) next[i] += row[i] * weights[i] / total / counts.length
    }
    weights = next
  }
  return grid.reduce((sum, p, i) => sum + (p > LOW - 1e-9 && p < HIGH + 1e-9 ? weights[i] : 0), 0)
}

const median = list => { const s = [...list].sort((a, b) => a - b), n = s.length >> 1; return s.length % 2 ? s[n] : (s[n - 1] + s[n]) / 2 }
export function tension(regular, moments) {
  const wins = mean(regular.map(r => Number(r.outcome === "win"))), typical = median(regular.map(r => r.score))
  const success = wins >= RARE ? ([, won]) => won : ([score]) => score > typical + 1e-9
  return openShare(moments.map(futures => [futures.filter(success).length, futures.length]))
}

/** Plays a recorded run again and calls `visit` before each of the given ticks. */
function retrace(game, { seed, masks }, stops, visit) {
  game.reset(seed)
  let at = 0
  const go = to => {
    while (at < to) {
      let n = 1
      while (at + n < to && masks[at + n] === masks[at]) n++
      game.hold(masks[at], n)
      at += n
    }
  }
  for (const stop of stops) { go(stop); visit(stop) }
}

/** For each moment, the [score, won] of every future. */
export function futures(game, keys, seed) {
  const run = play(game, BOTS.regular, keys, seed, { record: true }), delay = BOTS.regular.reaction + BOTS.regular.device
  const stops = Array.from({ length: MOMENTS }, (_, i) => Math.floor((i + 0.5) / MOMENTS * run.ticks)), starts = []
  retrace(game, run, stops, () => starts.push(game.save()))
  return stops.map((ticks, m) => Array.from({ length: FUTURES }, (_, f) => {
    const luck = 1 + f + FUTURES * (m + MOMENTS * seed)
    game.restore(starts[m])
    game.reroll?.(dice(luck + 77777).below)
    const end = play(game, BOTS.regular, keys, luck, { from: { state: game.save(), ticks, queue: run.masks.slice(ticks, ticks + delay) } })
    return [end.score, end.outcome === "win"]
  }))
}

// ---- New lessons ----
//
// The simple player remembers. It keeps moments from other runs: the picture seen with narrowed eyes, what moved
// since eight ticks before, and how well each key would have done. In a new moment it recalls the most similar
// ones and presses what did best there. One such player remembers only first thirds and one only last thirds.
// Both answer the same last-third moments of runs they have never met. A right answer earns more where more is
// at stake, and the scale runs from 0 for a random key to 1 for always the best one.
export const SAMPLES = 24
const LOOKS = 12, LOOK_AHEAD = 90, RECALL = 15

/** The picture and what moved, without overall brightness. A small movement weighs little. */
function sight(now, before) {
  const level = list => { const middle = mean(list); return list.map(v => v - middle) }
  const both = [...level(now), ...level(now.map((v, i) => v - before[i]))], size = Math.hypot(...both) || 1
  return both.map(v => Math.round(v / size * 10000))
}

/** Moments of one run: { late, sight, worth }, where worth has one entry for no key and one for each key. */
export function lessons(game, screen, keys, seed) {
  const run = play(game, BOTS.regular, keys, seed, { record: true }), actions = [0, ...keys]
  const stops = [0, 2].flatMap(third => Array.from({ length: SAMPLES }, (_, i) =>
    DECIDE + Math.floor((third + (i + 0.5) / SAMPLES) / 3 * Math.max(0, run.ticks - DECIDE))))
  const pictures = new Map(), wanted = [...new Set(stops.flatMap(t => [t - DECIDE, t]))].sort((a, b) => a - b)
  retrace(screen, run, wanted, t => pictures.set(t, screen.picture()))
  const found = []
  retrace(game, run, stops, t => {
    const here = game.save(), luck = dice(seed * 100000 + t), { extend, run: value } = planner(game, keys, LOOK_AHEAD, luck)
    game.see()
    game.reroll?.(luck.below)
    const then = game.save()
    // Every key is tried with the same sequels, so luck in the sequels does not favor one.
    const sequels = Array.from({ length: LOOKS }, () => extend([]))
    const worth = actions.map(mask => Math.max(...sequels.map(plan => { game.restore(then); return value([[mask, DECIDE], ...plan]) })))
    game.unsee()
    game.restore(here)
    found.push({ late: found.length >= SAMPLES, worth: worth.map(v => Math.round(v * 100) / 100),
      sight: sight(pictures.get(t), pictures.get(t - DECIDE)) })
  })
  return found
}

/** `runs` holds the moments of each run. Also says how well the player trained on last thirds does at all. */
export function newLessons(runs) {
  let early = 0, late = 0, most = 0
  const gains = worth => { const middle = mean(worth); return worth.map(v => v - middle) }
  const answer = (memories, sight) => {
    const near = memories.map(m => { let dot = 0; for (let i = 0; i < sight.length; i++) dot += sight[i] * m.sight[i]; return [dot, m.gains] })
      .sort((a, b) => b[0] - a[0]).slice(0, RECALL)
    const hopes = near[0][1].map((_, a) => mean(near.map(([, g]) => g[a])))
    return hopes.indexOf(Math.max(...hopes))
  }
  const known = runs.map(moments => moments.map(m => ({ ...m, gains: gains(m.worth) })))
  known.forEach((own, r) => {
    const others = known.flatMap((moments, i) => i === r ? [] : moments)
    const [first, last] = [false, true].map(which => others.filter(m => m.late === which))
    for (const m of own) if (m.late) {
      early += m.gains[answer(first, m.sight)]
      late += m.gains[answer(last, m.sight)]
      most += Math.max(...m.gains)
    }
  })
  return most > 0 ? { lessons: (late - early) / most, learned: late / most } : { lessons: 0, learned: 0 }
}

// ---- Mastery ----
//
// Scores of different games have different units, so this compares only order: over every pair of an expert run
// and a newcomer run, the share that the expert wins minus the share it loses (Cliff's delta).
export function mastery(expert, newcomer) {
  return mean(expert.flatMap(a => newcomer.map(b => Math.sign(a.score - b.score))))
}

// ---- Everything measured ----

/** What every variant is measured by. `m` holds the summaries of each bot's runs and the raw material of the
 *  predictions. All but the three predictions and their baselines are exploratory. */
export const METRICS = {
  tension: [PREDICTIONS.tension, m => tension(m.runs.regular, m.futures)],
  lessons: [PREDICTIONS.lessons, m => newLessons(m.lessons).lessons],
  mastery: [PREDICTIONS.mastery, m => mastery(m.runs.expert, m.runs.newcomer)],
  length: ["Seconds in a run", m => m.ladder.regular.seconds],
  wins: ["Share of runs the regular bot wins", m => m.ladder.regular.wins],
  events: ["Events a minute that the game reports. For Quiver, Embers and Riftfall, the ticks a minute on which one of its totals rises", m => m.ladder.regular.events],
  skill: ["Score of the regular bot above random play", m => m.ladder.regular.score - m.ladder.random.score],
  precision: ["Score a perfect hand adds to the regular bot", m => m.ladder.perfect.score - m.ladder.regular.score],
  depth: ["Score that looking two seconds ahead adds to looking 0.4 seconds ahead", m => m.ladder.perfect.score - m.ladder.hasty.score],
  inputsNeeded: ["Average score lost when one input is removed", m => mean(Object.values(m.without).map(w => m.ladder.regular.score - w.score))],
  heldKey: ["Best score from holding one input all run, relative to the regular bot", m => Math.max(...Object.values(m.held).map(h => h.score)) - m.ladder.regular.score],
  choices: ["Share of decisions where the best plan clearly beats the middle one", m => m.ladder.regular.choices],
  variety: ["Bits of entropy in the keys held", m => m.ladder.regular.variety],
  seeds: ["Spread of scores between seeds", m => m.ladder.regular.spread],
  closeCalls: ["Times a minute when most plans lose ground and the chosen one does not", m => m.ladder.regular.closeCalls],
}
