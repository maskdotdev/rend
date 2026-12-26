#!/usr/bin/env node
// Asks whether the measurements predict one person's ratings.
//   node benchmarks/judge/verdict.mjs RATINGS.json [--json]
//
// The model is ridge regression on every metric at once, so nobody can pick the metric that happened to fit.
// Its one setting is chosen inside each training set. It has to predict a variant it never saw, first with the
// rest of that game in the training set and then without the game at all.
import { readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { METRICS, definitions } from "./bots.mjs"
import { copy, root, work } from "./build.mjs"
import { variants } from "./variants.mjs"

const STRENGTHS = [0.01, 0.03, 0.1, 0.3, 1, 3] // ridge penalty per training point. The last is close to the plain mean
const SHUFFLES = 2000, LEAST = 15, LEAST_GAMES = 3
const mean = list => list.reduce((a, b) => a + b, 0) / list.length
const sum = list => list.reduce((a, b) => a + b, 0)

/** Solves the symmetric system a x = b for every column of b. */
function solve(a, b) {
  const n = a.length, m = a.map((row, i) => [...row, ...b[i]])
  for (let i = 0; i < n; i++) {
    let p = i
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r
    ;[m[i], m[p]] = [m[p], m[i]]
    for (let r = 0; r < n; r++) {
      if (r === i) continue
      const f = m[r][i] / m[i][i]
      if (f) for (let c = i; c < m[r].length; c++) m[r][c] -= f * m[i][c]
    }
  }
  return m.map((row, i) => row.slice(n).map(v => v / row[i]))
}

/** Weights that turn training ratings into predictions, for `test` and for each training row left out in
 *  turn. For fixed metrics a ridge prediction is linear in the ratings, so shuffled ratings can reuse them. */
function weights(train, test, strength) {
  const n = train.length, k = train[0].length, columns = [...Array(k).keys()]
  const center = columns.map(j => mean(train.map(r => r[j])))
  const scale = columns.map(j => Math.sqrt(mean(train.map(r => (r[j] - center[j]) ** 2))) || Infinity)
  const clipped = rows => rows.map(r => r.map((v, j) => Math.max(-3, Math.min(3, (v - center[j]) / scale[j]))))
  const rows = clipped(train), middle = columns.map(j => mean(rows.map(r => r[j])))
  const a = rows.map(r => r.map((v, j) => v - middle[j])), t = clipped(test).map(r => r.map((v, j) => v - middle[j]))
  const dot = (r, q) => sum(r.map((v, c) => v * q[c])) / k
  // The dual form: predictions are mean + t aᵀ (a aᵀ + penalty)⁻¹ (y - mean).
  const inverse = solve(a.map((r, i) => a.map((q, j) => dot(r, q) + (i === j ? strength * n : 0))), a.map((_, i) => a.map((_, j) => Number(i === j))))
  const through = points => points.map(p => {
    const cross = a.map(q => dot(p, q)), w = a.map((_, j) => sum(cross.map((v, i) => v * inverse[i][j]))), rest = (1 - sum(w)) / n
    return w.map(v => v + rest)
  })
  // Leaving out row i changes its own prediction by a known factor, so no second fit is needed.
  const inner = through(a).map((w, i) => w.map((v, j) => j === i ? 0 : v / (1 - w[i])))
  return { outer: through(t), inner }
}
const apply = (w, y) => w.map(row => {
  let total = 0
  for (let i = 0; i < y.length; i++) total += row[i] * y[i]
  return total
})
const squares = (a, b) => sum(a.map((v, i) => (v - b[i]) ** 2))

/** Prepares held-out prediction. `folds` lists the held-out indices. The result maps ratings to predictions. */
function predictor(x, folds) {
  const parts = folds.map(test => {
    const train = x.map((_, i) => i).filter(i => !test.includes(i)), rows = train.map(i => x[i])
    return { test, train, options: STRENGTHS.map(strength => weights(rows, test.map(i => x[i]), strength)) }
  })
  return y => {
    const out = Array(x.length)
    for (const { test, train, options } of parts) {
      const known = train.map(i => y[i])
      let best, least = Infinity
      for (const { outer, inner } of options) {
        const error = squares(known, apply(inner, known))
        if (error <= least + 1e-12) { least = Math.min(error, least); best = outer } // a tie takes the stronger penalty
      }
      apply(best, known).forEach((v, i) => { out[test[i]] = v })
    }
    return out
  }
}

function random(seed) {
  let r = seed >>> 0 || 1
  return n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
}

/** `rows` hold { id, game, rating, metrics }. Pure, so the synthetic tests use exactly this. */
export function judge(rows, { shuffles = SHUFFLES, draws: resamples = 4000 } = {}) {
  const names = Object.keys(METRICS), y = rows.map(r => r.rating), games = [...new Set(rows.map(r => r.game))]
  if (rows.length < LEAST || games.length < LEAST_GAMES) {
    return { verdict: "not enough ratings", reason: `This needs at least ${LEAST} ratings from ${LEAST_GAMES} games and got ${rows.length} from ${games.length}.`, schemes: {} }
  }
  for (const r of rows) for (const n of names) if (!Number.isFinite(r.metrics[n])) throw Error(`${r.id} has no ${n}`)
  if (Math.max(...y) === Math.min(...y)) {
    return { verdict: "the metrics do not predict the ratings", reason: "Every variant got the same rating, so there is nothing to predict.", schemes: {} }
  }
  const x = rows.map(r => names.map(n => r.metrics[n])), length = rows.map(r => [r.metrics.length])
  const members = games.map(g => rows.flatMap((r, i) => r.game === g ? [i] : []))
  const plans = { variant: rows.map((_, i) => [i]), game: members }

  // Shuffles stay inside a game. Otherwise a game everybody likes would look like twenty agreeing data points.
  const below = random(20261225)
  const shuffled = Array.from({ length: shuffles }, () => {
    const copy = y.slice()
    for (const m of members) for (let i = m.length - 1; i > 0; i--) {
      const j = below(i + 1)
      ;[copy[m[i]], copy[m[j]]] = [copy[m[j]], copy[m[i]]]
    }
    return copy
  })
  const schemes = {}
  for (const [scheme, folds] of Object.entries(plans)) {
    const model = predictor(x, folds), predicted = model(y)
    const rest = test => y.filter((_, i) => !test.includes(i))
    const baselines = { mean: Array(y.length), length: predictor(length, folds)(y) }
    for (const test of folds) for (const i of test) baselines.mean[i] = mean(rest(test))
    // Knowing only which game it is. It has no answer for a game nobody rated.
    if (scheme === "variant") baselines.game = y.map((_, i) => {
      const others = members.find(m => m.includes(i)).filter(j => j !== i)
      return others.length ? mean(others.map(j => y[j])) : baselines.mean[i]
    })
    const errors = p => p.map((v, i) => (v - y[i]) ** 2)
    const own = errors(predicted)
    const against = Object.fromEntries(Object.entries(baselines).map(([name, p]) => {
      const theirs = errors(p), gains = members.map(m => [sum(m.map(i => theirs[i] - own[i])), m.length])
      // Whole games are drawn again, because the variants of one game are not independent.
      const draws = Array.from({ length: resamples }, () => {
        const d = Array.from(gains, () => gains[below(gains.length)])
        return sum(d.map(g => g[0])) / sum(d.map(g => g[1]))
      }).sort((a, b) => a - b)
      return [name, { error: Math.sqrt(mean(theirs)), gain: mean(theirs) - mean(own), low: draws[Math.floor(resamples * 0.05)], high: draws[Math.ceil(resamples * 0.95) - 1] }]
    }))
    const actual = squares(predicted, y)
    const p = (1 + shuffled.filter(s => squares(model(s), s) <= actual + 1e-9).length) / (1 + shuffles)
    let agree = 0, pairs = 0
    for (const m of members) for (const i of m) for (const j of m) if (y[i] > y[j]) {
      pairs++
      agree += predicted[i] > predicted[j] ? 1 : predicted[i] === predicted[j] ? 0.5 : 0
    }
    schemes[scheme] = { error: Math.sqrt(mean(own)), against, p, order: pairs ? agree / pairs : null, pairs, predicted }
  }
  const all = Object.values(schemes), rivals = all.flatMap(s => Object.values(s.against))
  const passes = all.every(s => s.p < 0.05) && rivals.every(r => r.low > 0)
  const leans = rivals.every(r => r.gain > 0) && all.some(s => s.p < 0.2)
  return {
    verdict: passes ? "the metrics predict the ratings" : leans ? "too close to call" : "the metrics do not predict the ratings",
    reason: passes ? "They beat every baseline on held-out variants and on held-out games, by more than chance explains."
      : leans ? "They beat every baseline here, but by less than this few ratings can confirm. Do not rely on them."
        : "They fail to beat a baseline that knows nothing about how a variant plays, or do no better than shuffled ratings.",
    schemes,
  }
}

/** Joins the three files and refuses any that do not belong together. */
export function join3(ratings, key, measured) {
  if (ratings.format !== "rend.judge.ratings.1") throw Error("This is not a ratings file from the page")
  if (ratings.kit !== key.kit) throw Error("These ratings come from another kit than the key")
  if (measured.definitions !== definitions) throw Error("The measurements used other definitions. Run measure.mjs again, but never to improve a verdict")
  return ratings.ratings.filter(r => r.rating !== null).map(({ name, rating }) => {
    const own = key.names[name]
    if (!own) throw Error(`The key has no ${name}`)
    if (!Number.isInteger(rating) || rating < 1 || rating > 7) throw Error(`${name} has the rating ${rating}`)
    const found = measured.variants[own.id]
    if (found?.source !== own.source) throw Error(`${name} was played and measured from different sources`)
    return { id: own.id, name, game: found.game, rating, metrics: found.metrics }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2]
  if (!file || file.startsWith("--")) { console.error("Usage: node benchmarks/judge/verdict.mjs RATINGS.json [--json]"); process.exit(2) }
  const read = path => JSON.parse(readFileSync(path, "utf8"))
  const ratings = read(file), measured = read(join(work, "measurements.json"))
  const rows = join3(ratings, read(join(root, ".rend/ranking/DO-NOT-OPEN-key.json")), measured)
  const stale = variants.filter(v => measured.variants[v.id]?.source !== basename(copy(v))).length
  const late = ratings.ratings.some(r => r.ratedAt && r.ratedAt < measured.measuredAt)
  const result = judge(rows)
  if (process.argv.includes("--json")) console.log(JSON.stringify({ ...result, rows, late, stale }, null, 1))
  else {
    console.log(`Verdict: ${result.verdict}.\n${result.reason}\n`)
    const title = { mean: "the average rating", length: "run length alone", game: "the average of the same game" }
    for (const [scheme, s] of Object.entries(result.schemes)) {
      console.log(`Holding out one ${scheme} at a time, the metrics miss by ${s.error.toFixed(2)} points (root mean square).`)
      for (const [name, b] of Object.entries(s.against)) {
        console.log(`  ${title[name]} misses by ${b.error.toFixed(2)}. Squared error saved ${b.gain.toFixed(2)}, 90% interval ${b.low.toFixed(2)} to ${b.high.toFixed(2)}`)
      }
      console.log(`  Shuffled ratings do as well ${(100 * s.p).toFixed(1)}% of the time. ${s.order === null ? "" : `Order right in ${Math.round(100 * s.order)}% of ${s.pairs} pairs within a game.`}`)
    }
    console.log(`\n${rows.length} ratings by one person. Five games are few to resample, so read the intervals as rough.`)
    if (late) console.log("Some ratings are older than the measurements. The definitions are fixed in code, but measure first next time.")
    if (stale) console.log(`${stale} variants have changed since they were measured. The verdict covers what was played.`)
  }
}
