#!/usr/bin/env node
// Asks whether the three predictions hold for one person's ratings.
//   node benchmarks/judge/verdict.mjs RATINGS.json [--json]
//
// 1. How far does the rater agree with themselves from day to day? Too little, and it stops there.
// 2. Each prediction alone, in its fixed direction, against every baseline. Inside games first, then for a game
//    that was left out. Testing three allows three chances of luck, so each one needs three times the evidence.
// 3. Everything else is exploratory, a ridge regression on all metrics at once included.
import { readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { definitions, mean } from "./bots.mjs"
import { BASELINES, METRICS, PREDICTIONS } from "./predictions.mjs"
import { copy, root, work } from "./build.mjs"
import { variants } from "./variants.mjs"

export const STEADY = 0.4 // the least agreement between days. Judgement, from docs/research/1-enjoyment.md
const LEVEL = 0.05, SHUFFLES = 10000
const LEAST = 15, LEAST_GAMES = 3 // rated variants, and games they come from
const sum = list => list.reduce((a, b) => a + b, 0)

function random(seed) {
  let r = seed >>> 0 || 1
  return n => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) % n }
}
/** Correlation, or null when a side never changes. */
export function correlation(a, b) {
  const p = mean(a), q = mean(b), x = a.map(v => v - p), y = b.map(v => v - q), size = Math.hypot(...x) * Math.hypot(...y)
  return size > 1e-9 ? sum(x.map((v, i) => v * y[i])) / size : null
}
const groups = rows => [...new Set(rows.map(r => r.game))].map(g => rows.flatMap((r, i) => r.game === g ? [i] : []))
/** Values with the average of their own game taken out. */
function inside(values, members) {
  const out = Array(values.length)
  for (const m of members) { const middle = mean(m.map(i => values[i])); for (const i of m) out[i] = values[i] - middle }
  return out
}
/** What is left of `y` once `x` has explained what it can. Both are centered. */
function without(y, x) {
  const size = sum(x.map(v => v * v)), slope = size > 1e-12 ? sum(x.map((v, i) => v * y[i])) / size : 0
  return y.map((v, i) => v - slope * x[i])
}

// ---- The rater ----

/** `rows` hold { id, game, days }, where days has one { again, enjoy } or null for every day. */
export function consistency(rows, what = "again") {
  const days = Math.max(...rows.map(r => r.days.length))
  // Averages the correlation of each pair of days that share enough ratings.
  const agree = (list, least, center) => {
    const found = []
    for (let a = 0; a < days; a++) for (let b = a + 1; b < days; b++) {
      const both = list.filter(r => r.days[a]?.[what] && r.days[b]?.[what])
      if (both.length < least) continue
      let [x, y] = [a, b].map(d => both.map(r => r.days[d][what]))
      if (center) { const members = groups(both); x = inside(x, members); y = inside(y, members) }
      // A day of equal ratings agrees with nothing. It counts as no agreement unless both days are flat.
      const flat = [x, y].filter(v => Math.max(...v) - Math.min(...v) < 1e-9).length
      if (flat < 2) found.push(flat ? 0 : correlation(x, y))
    }
    return found.length ? mean(found) : null
  }
  const games = [...new Set(rows.map(r => r.game))]
  return { overall: agree(rows, LEAST), inside: agree(rows, LEAST, true),
    games: Object.fromEntries(games.map(g => [g, agree(rows.filter(r => r.game === g), 3)])),
    days: Array.from({ length: days }, (_, d) => { const of = rows.flatMap(r => r.days[d]?.[what] ?? []); return { ratings: of.length, average: of.length ? mean(of) : null } }) }
}

// ---- One prediction ----

/** Predicts a game from the others with a line through `x`. With `rising`, the line may not fall. */
function heldOut(x, y, members, rising) {
  const out = Array(y.length)
  for (const test of members) {
    const train = y.map((_, i) => i).filter(i => !test.includes(i)), a = train.map(i => x[i]), b = train.map(i => y[i])
    const p = mean(a), q = mean(b), size = sum(a.map(v => (v - p) ** 2)), low = Math.min(...a), high = Math.max(...a)
    let slope = size > 1e-12 ? sum(a.map((v, i) => (v - p) * (b[i] - q))) / size : 0
    if (rising) slope = Math.max(0, slope)
    for (const i of test) out[i] = q + slope * (Math.max(low, Math.min(high, x[i])) - p) // no guess beyond what was seen
  }
  return Math.sqrt(mean(y.map((v, i) => (v - out[i]) ** 2)))
}

function examine(name, rows, y, members, shuffles) {
  const column = n => rows.map(r => r.metrics[n]), x = inside(column(name), members), target = inside(y, members)
  const fit = correlation(x, target) ?? 0
  // Shuffling the ratings inside each game keeps how much a whole game was liked out of the evidence.
  const below = random(20261225), order = y.map((_, i) => i)
  // How well it still explains the ratings once a baseline has had its turn. Stronger only if it adds something.
  const added = [null, ...Object.keys(BASELINES)].map(b => {
    const base = b && inside(column(b), members)
    return { b, base, x: base ? without(x, base) : x, beats: 0 }
  })
  for (const a of added) a.actual = correlation(a.x, a.base ? without(target, a.base) : target) ?? 0
  for (let s = 0; s < shuffles; s++) {
    for (const m of members) for (let i = m.length - 1; i > 0; i--) { const j = below(i + 1); [order[m[i]], order[m[j]]] = [order[m[j]], order[m[i]]] }
    const mixed = order.map(i => target[i])
    for (const a of added) if ((correlation(a.x, a.base ? without(mixed, a.base) : mixed) ?? 0) >= a.actual - 1e-12) a.beats++
  }
  const p = added.map(a => a.actual > 0 ? (1 + a.beats) / (1 + shuffles) : 1)
  const rivals = Object.fromEntries(Object.keys(BASELINES).map((b, i) => [b, { fit: correlation(inside(column(b), members), target) ?? 0, p: p[i + 1] }]))
  const error = heldOut(column(name), y, members, true)
  const others = { mean: heldOut(y.map(() => 0), y, members), ...Object.fromEntries(Object.keys(BASELINES).map(b => [b, heldOut(column(b), y, members)])) }
  // It has to fit better than each baseline and to add to it. The weakest of these decides.
  const chance = Math.max(...p), fits = Object.values(rivals).every(r => fit > Math.abs(r.fit)), needed = LEVEL / Object.keys(PREDICTIONS).length
  const within = fits && chance < needed, beyond = Object.values(others).every(e => error < e - 1e-9)
  return { verdict: within && beyond ? "holds" : within ? "holds inside games only" : fits && chance < LEVEL ? "too close to call" : "fails",
    fit, chance, needed, plain: p[0], rivals, heldOut: { error, others } }
}

/** `rows` hold { id, game, days, metrics }. Pure, so the synthetic tests use exactly this. */
export function judge(rows, { shuffles = SHUFFLES } = {}) {
  for (const r of rows) for (const n of Object.keys(METRICS)) if (!Number.isFinite(r.metrics[n])) throw Error(`${r.id} has no ${n}`)
  const rated = rows.filter(r => r.days.some(d => d?.again)), twice = rows.filter(r => r.days.filter(d => d?.again).length > 1)
  if (twice.length < LEAST || new Set(twice.map(r => r.game)).size < LEAST_GAMES) {
    return { verdict: "not enough ratings", reason: `This needs ${LEAST} variants from ${LEAST_GAMES} games that were rated on at least two days, and has ${twice.length}.`, predictions: {} }
  }
  const all = rated.flatMap(r => r.days.flatMap(d => d?.again ?? []))
  if (Math.max(...all) === Math.min(...all)) {
    return { verdict: "nothing to predict", reason: "Every rating is the same.", predictions: {} }
  }
  const rater = consistency(rated)
  if (rater.overall === null || rater.overall < STEADY) {
    return { verdict: "too noisy to judge", reason: `The days agree by ${(rater.overall ?? 0).toFixed(2)} and need ${STEADY}. This says nothing about the predictions.`, rater, predictions: {} }
  }
  // A day may be stricter than another, and an unfinished one covers only some variants. So take out what each
  // day adds before averaging.
  const days = rater.days.map((_, d) => {
    const own = rated.filter(r => r.days[d]?.again)
    return own.length ? mean(own.map(r => r.days[d].again - mean(r.days.flatMap(v => v?.again ?? [])))) : 0
  })
  const y = rated.map(r => mean(r.days.flatMap((d, i) => d?.again ? [d.again - days[i]] : []))), members = groups(rated)
  const predictions = Object.fromEntries(Object.keys(PREDICTIONS).map(name => [name, examine(name, rated, y, members, shuffles)]))
  const held = Object.keys(predictions).filter(n => predictions[n].verdict === "holds"), partly = Object.keys(predictions).filter(n => /only|close/.test(predictions[n].verdict))
  return {
    verdict: held.length ? `${held.join(" and ")} ${held.length > 1 ? "hold" : "holds"}` : partly.length ? "no prediction holds, some are open" : "the predictions fail",
    reason: held.length ? "It beats run length, win rate and events per minute, inside games and for games left out. This describes one person."
      : partly.length ? "Nothing passed every test. Do not rely on them."
        : "None of the three says more about these ratings than run length, win rate and events per minute do.",
    rater, predictions, rows: rated.map((r, i) => ({ ...r, rating: y[i] })) }
}

// ---- Exploratory ----
//
// Ridge regression on every metric at once, so nobody can pick the metric that happened to fit. Its one setting is
// chosen inside each training set. It predicts variants it never saw, first with the rest of that game in the
// training set and then without the game at all.
const STRENGTHS = [0.01, 0.03, 0.1, 0.3, 1, 3] // ridge penalty per training point. The last is close to the plain mean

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

/** `rows` hold { id, game, rating, metrics }. */
export function explore(rows, { shuffles = 500, draws: resamples = 4000 } = {}) {
  const names = Object.keys(METRICS), y = rows.map(r => r.rating), games = [...new Set(rows.map(r => r.game))]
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
  return schemes
}

// ---- Files ----

/** Joins the three files and refuses any that do not belong together. */
export function join3(ratings, key, measured) {
  if (ratings.format !== "rend.judge.ratings.2") throw Error("This is not a ratings file from the page")
  if (ratings.kit !== key.kit) throw Error("These ratings come from another kit than the key")
  if (measured.definitions !== definitions) throw Error("The measurements used other definitions. Run measure.mjs again, but never to improve a verdict")
  const name = (day, own) => key.days[day]?.[own] ?? (() => { throw Error(`The key has no ${own} on day ${day + 1}`) })()
  const rows = Object.entries(key.variants).map(([id, { source }]) => {
    const found = measured.variants[id]
    if (found?.source !== source) throw Error(`${id} was played and measured from different sources`)
    return { id, game: found.game, metrics: found.metrics, days: key.days.map(() => null), places: key.days.map(() => null), picked: 0 }
  })
  const row = id => rows.find(r => r.id === id)
  ratings.days.forEach((day, d) => {
    for (const { name: own, again, enjoy, dull, note } of day.plays) {
      const r = row(name(d, own))
      for (const v of [again, enjoy]) if (v !== null && (!Number.isInteger(v) || v < 1 || v > 7)) throw Error(`${own} on day ${d + 1} has the rating ${v}`)
      if (again || enjoy) r.days[d] = { again, enjoy, dull, note }
    }
    for (const order of day.ranks) order.forEach((own, i) => { row(name(d, own)).places[d] = i })
    for (const { name: own, seconds } of day.free?.picks ?? []) row(name(d, own)).picked += seconds
  })
  return rows
}

const show = v => v === null || v === undefined ? "none" : v.toFixed(2)
function report(result, { late, stale }) {
  const { rater, rows } = result
  console.log(`Verdict: ${result.verdict}.\n${result.reason}`)
  if (rater) {
    console.log(`\nThe rater. 1 means every day gave the same order, 0 means no relation.`)
    console.log(`  Agreement between days: ${show(rater.overall)} overall, ${show(rater.inside)} inside games (needs ${STEADY} overall)`)
    for (const [game, v] of Object.entries(rater.games)) console.log(`  ${game.padEnd(10)} ${show(v)}, from very few variants`)
    console.log("  Average rating by day: " + rater.days.map(d => `${show(d.average)} (${d.ratings})`).join(", "))
    if (rater.overall >= STEADY && (rater.inside ?? 0) < STEADY) console.log("  The days agree mostly about whole games. Inside games the ratings are noisy, so a failure below says little.")
  }
  for (const [name, p] of Object.entries(result.predictions)) {
    console.log(`\n${name}: ${p.verdict}. ${PREDICTIONS[name]}.`)
    console.log(`  Inside games, its correlation with the ratings is ${show(p.fit)}. ${Object.entries(p.rivals).map(([b, r]) => `${BASELINES[b]} ${show(r.fit)}`).join(", ")}.`)
    console.log(`  Luck does as well ${(100 * p.plain).toFixed(1)}% of the time, and ${(100 * p.chance).toFixed(1)}% against its toughest baseline. Needed: under ${(100 * p.needed).toFixed(1)}%.`)
    console.log(`  For a game left out it misses by ${show(p.heldOut.error)} points. ${Object.entries(p.heldOut.others).map(([b, e]) => `${b === "mean" ? "the average rating" : BASELINES[b]} ${show(e)}`).join(", ")}.`)
  }
  if (!rows) return
  console.log("\n---- Exploratory. Nothing below can confirm anything, because it looks in many places. ----")
  const members = groups(rows), target = inside(rows.map(r => r.rating), members)
  const enjoyed = inside(rows.map(r => { const of = r.days.flatMap(d => d?.enjoy ?? []); return of.length ? mean(of) : r.rating }), members)
  console.log("Correlation inside games with wanting to play again, and with enjoyment:")
  for (const n of Object.keys(METRICS)) { const x = inside(rows.map(r => r.metrics[n]), members); console.log(`  ${n.padEnd(13)} ${show(correlation(x, target)).padStart(5)} ${show(correlation(x, enjoyed)).padStart(5)}`) }
  console.log("All metrics together:")
  const title = { mean: "the average rating", length: "run length alone", game: "the average of the same game" }
  for (const [scheme, s] of Object.entries(explore(rows))) {
    console.log(`  Holding out one ${scheme} at a time they miss by ${show(s.error)}. ${Object.entries(s.against).map(([n, b]) => `${title[n]} ${show(b.error)}`).join(", ")}. Luck does as well ${(100 * s.p).toFixed(0)}% of the time.`)
  }
  const placed = rows.filter(r => r.places.some(p => p !== null))
  if (placed.length) {
    const pairs = members.flatMap(m => m.flatMap(i => m.flatMap(j => rows[i].places.flatMap((p, d) => p !== null && rows[j].places[d] !== null && p < rows[j].places[d] ? [Math.sign(rows[i].rating - rows[j].rating)] : []))))
    console.log(`Rankings agree with the ratings in ${Math.round(100 * mean(pairs.map(s => (s + 1) / 2)))}% of ${pairs.length} pairs.`)
  }
  const picked = rows.filter(r => r.picked).sort((a, b) => b.picked - a.picked)
  console.log("Played by choice: " + (picked.map(r => `${r.id} ${r.picked} s`).join(", ") || "nothing"))
  const dull = rows.map(r => [r.id, r.days.filter(d => d?.dull === "soon").length]).filter(([, n]) => n)
  if (dull.length) console.log("Got dull soon: " + dull.map(([id, n]) => `${id} ${n}x`).join(", "))
  console.log("\nOne person rated. The bots read the world, not the picture. Only new lessons looks at a coarse picture, so the other metrics cannot explain a change to the picture alone.")
  if (late) console.log("Some ratings are older than the measurements. The definitions are fixed in code, but measure first next time.")
  if (stale) console.log(`${stale} variants have changed since they were measured. The verdict covers what was played.`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2]
  if (!file || file.startsWith("--")) { console.error("Usage: node benchmarks/judge/verdict.mjs RATINGS.json [--json]"); process.exit(2) }
  const read = path => JSON.parse(readFileSync(path, "utf8"))
  const ratings = read(file), measured = read(join(work, "measurements.json"))
  const result = judge(join3(ratings, read(join(root, ".rend/ranking/DO-NOT-OPEN-key.json")), measured))
  const stale = variants.filter(v => measured.variants[v.id]?.source !== basename(copy(v))).length
  const late = ratings.days.some(d => d.plays.some(p => p.ratedAt && p.ratedAt < measured.measuredAt))
  if (process.argv.includes("--json")) console.log(JSON.stringify({ ...result, late, stale }, null, 1))
  else report(result, { late, stale })
}
