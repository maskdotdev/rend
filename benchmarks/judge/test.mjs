// node --test benchmarks/judge/test.mjs. Tests the verdict and the kit. Needs no compiler and reads no real rating.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { definitions } from "./bots.mjs"
import { applyPatch, root } from "./build.mjs"
import { DAYS, deal, fileNames, leaks } from "./kit.mjs"
import { BASELINES, METRICS, PREDICTIONS } from "./predictions.mjs"
import { games, variants } from "./variants.mjs"
import { consistency, explore, join3, judge } from "./verdict.mjs"

function dice(seed) {
  let r = Math.imul(seed + 1, 2654435761) >>> 0 || 1
  const unit = () => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) / 2 ** 32 }
  for (let i = 0; i < 8; i++) unit()
  return { unit, bell: () => (unit() + unit() + unit() + unit() - 2) * Math.sqrt(3) }
}
const clip = v => Math.max(1, Math.min(7, Math.round(v)))
const predictions = Object.keys(PREDICTIONS)

/** Invented measurements for the real list of variants. Part of each value belongs to the whole game. The
 *  predictions lean on run length, as real measurements would. */
function table(seed, leaning = 0.5) {
  const { bell } = dice(seed), shared = {}
  return variants.map(({ id, game }) => {
    shared[game] ??= Object.fromEntries(Object.keys(METRICS).map(n => [n, 0.6 * bell()]))
    const metrics = Object.fromEntries(Object.keys(METRICS).map(n => [n, shared[game][n] + bell()]))
    for (const n of predictions) metrics[n] = leaning * metrics.length + Math.sqrt(1 - leaning ** 2) * metrics[n]
    return { id, game, metrics }
  })
}
/** A rater whose liking is `how`, and who is off by `slack` points from day to day. */
const rate = (rows, seed, how, { slack = 0.7, days = 3 } = {}) => {
  const d = dice(seed + 5000)
  return rows.map(r => { const liking = how(r, d); return { ...r, days: Array.from({ length: 3 }, (_, i) => i < days ? { again: clip(liking + slack * d.bell()), enjoy: clip(liking + slack * d.bell()) } : null) } })
}
/** How often each verdict comes up over many invented raters. */
function survey(count, make) {
  const seen = { noisy: 0, fail: 0, open: 0, held: Object.fromEntries(predictions.map(p => [p, 0])), any: 0 }
  for (let seed = 0; seed < count; seed++) {
    const { verdict, predictions: found } = judge(make(seed), { shuffles: 600 })
    if (verdict === "too noisy to judge") seen.noisy++
    if (verdict === "the predictions fail") seen.fail++
    if (verdict === "no prediction holds, some are open") seen.open++
    const held = Object.keys(found).filter(p => found[p].verdict === "holds")
    for (const p of held) seen.held[p]++
    if (held.length) seen.any++
  }
  return seen
}

test("a rater who follows one prediction confirms that one", () => {
  for (const name of predictions) {
    const seen = survey(40, seed => rate(table(seed), seed, ({ metrics }) => 4 + 1.4 * metrics[name]))
    console.log(`follows ${name}: ${JSON.stringify(seen)}`)
    assert(seen.held[name] >= 24 && seen.fail <= 6)
    for (const other of predictions) if (other !== name) assert(seen.held[other] <= 2, other)
  }
  // For the README: how often a taste that a prediction only half explains is confirmed.
  console.log(`half follows: ${JSON.stringify(survey(100, seed => rate(table(seed), seed, ({ metrics }, { bell }) => 4 + metrics.tension + bell())))}`)
})

test("a direction is fixed, so the opposite taste confirms nothing", () => {
  const seen = survey(40, seed => rate(table(seed, 0), seed, ({ metrics }) => 4 - 1.4 * metrics.tension))
  assert.equal(seen.held.tension, 0)
})

test("a random rater is too noisy, and a steady one with other tastes makes the predictions fail", () => {
  const random = survey(200, seed => rate(table(seed), seed, () => 4, { slack: 2 }))
  const steady = survey(200, seed => rate(table(seed), seed, (_, { bell }) => 4 + 1.6 * bell()))
  const loyal = survey(200, seed => { const { bell } = dice(seed + 900), taste = Object.fromEntries(Object.keys(games).map(g => [g, 1.5 * bell()])); return rate(table(seed), seed, ({ game }, d) => 4 + taste[game] + 0.8 * d.bell()) })
  console.log(`random ${JSON.stringify(random)}\nsteady ${JSON.stringify(steady)}\nlikes whole games ${JSON.stringify(loyal)}`)
  assert(random.noisy >= 190 && random.any <= 2)
  assert(steady.any <= 10 && steady.fail >= 160)
  assert(loyal.any <= 10 && loyal.fail >= 160)
})

test("a constant rater gives nothing to predict", () => {
  assert.equal(judge(rate(table(1), 1, () => 4, { slack: 0 })).verdict, "nothing to predict")
})

test("an inconsistent rater is stopped before any prediction, even one who follows it on average", () => {
  const seen = survey(40, seed => rate(table(seed), seed, ({ metrics }) => 4 + 0.7 * metrics.tension, { slack: 2.5 }))
  console.log(`inconsistent: ${JSON.stringify(seen)}`)
  assert(seen.noisy >= 34)
  const result = judge(rate(table(2), 2, ({ metrics }) => 4 + 0.3 * metrics.tension, { slack: 3 }))
  assert.equal(result.verdict, "too noisy to judge")
  assert.deepEqual(result.predictions, {})
  assert.equal(result.rows, undefined)
})

test("a rater who only prefers longer runs, or another baseline, gives the predictions no credit", () => {
  for (const name of Object.keys(BASELINES)) {
    const seen = survey(60, seed => rate(table(seed, 0.7), seed, ({ metrics }) => 4 + 1.6 * metrics[name]))
    console.log(`prefers ${BASELINES[name]}: ${JSON.stringify(seen)}`)
    assert(seen.any <= 3)
  }
})

test("two days are enough, one is not, and an unfinished third day counts", () => {
  const make = days => rate(table(4), 4, ({ metrics }) => 4 + 1.5 * metrics.mastery, { days, slack: 0.4 })
  assert.equal(judge(make(1)).verdict, "not enough ratings")
  assert.equal(judge(make(2), { shuffles: 600 }).predictions.mastery.verdict, "holds")
  const partial = make(3)
  partial.forEach((r, i) => { if (i > 8) r.days[2] = null })
  assert.equal(judge(partial, { shuffles: 600 }).predictions.mastery.verdict, "holds")
  // A stricter day must not look like a difference between variants.
  const strict = structuredClone(partial)
  for (const r of strict) if (r.days[2]) r.days[2].again = Math.max(1, r.days[2].again - 2)
  assert.equal(judge(strict, { shuffles: 600 }).predictions.mastery.verdict, "holds")
})

test("agreement between days is one for the same order and near zero for none", () => {
  const same = rate(table(1), 1, (_, { unit }) => 1 + 6 * unit(), { slack: 0 }), { overall, inside } = consistency(same)
  assert(Math.abs(overall - 1) < 1e-9 && Math.abs(inside - 1) < 1e-9)
  assert(Math.abs(consistency(rate(table(1), 1, () => 4, { slack: 2 })).overall) < 0.3)
})

test("the exploratory regression finds a clear signal and no more", () => {
  const rows = (seed, how) => rate(table(seed, 0), seed, how).map(r => ({ ...r, rating: r.days[0].again }))
  let found = 0, wrong = 0
  for (let seed = 0; seed < 10; seed++) {
    if (explore(rows(seed, ({ metrics }) => 4 + 1.2 * metrics.skill + 1.2 * metrics.choices), { shuffles: 60, draws: 200 }).variant.p < 0.05) found++
    if (explore(rows(seed, (_, { bell }) => 4 + 1.5 * bell()), { shuffles: 60, draws: 200 }).variant.p < 0.05) wrong++
  }
  console.log(`regression: ${found} of 10 clear signals, ${wrong} of 10 random ones`)
  assert(found >= 6 && wrong <= 2)
})

test("the verdict refuses files that do not belong together", () => {
  const rows = table(3), days = [0, 1, 2].map(d => Object.fromEntries(rows.map((r, i) => ["n" + (i + d) % rows.length, r.id])))
  const key = { kit: "k", days, variants: Object.fromEntries(rows.map(r => [r.id, { source: r.id + "-1" }])) }
  const measured = { definitions, variants: Object.fromEntries(rows.map(r => [r.id, { game: r.game, source: r.id + "-1", metrics: r.metrics }])) }
  const play = (name, again) => ({ name, again, enjoy: again, dull: "", note: "" })
  const ratings = { format: "rend.judge.ratings.2", kit: "k", days: [
    { plays: rows.map((_, i) => play("n" + i, 1 + i % 7)), ranks: [["n1", "n0"]], free: { picks: [{ name: "n2", seconds: 9 }, { name: "n2", seconds: 4 }] } },
    { plays: rows.map((_, i) => play("n" + i, i ? 2 : null)), ranks: [], free: null }] }
  const joined = join3(ratings, key, measured)
  assert.equal(joined.length, rows.length)
  assert.deepEqual(joined[0].days, [{ again: 1, enjoy: 1, dull: "", note: "" }, { again: 2, enjoy: 2, dull: "", note: "" }, null])
  assert.deepEqual([joined[0].places[0], joined[1].places[0], joined[2].picked, joined[0].days[2]], [1, 0, 13, null])
  assert.equal(joined.at(-1).days[1], null)
  assert.throws(() => join3({ ...ratings, kit: "other" }, key, measured), /another kit/)
  assert.throws(() => join3(ratings, key, { ...measured, definitions: "old" }), /other definitions/)
  assert.throws(() => join3({ ...ratings, days: [{ plays: [play("n1", 9)], ranks: [] }] }, key, measured), /rating 9/)
  measured.variants[rows[1].id].source = "changed"
  assert.throws(() => join3(ratings, key, measured), /different sources/)
})

test("every patch matches the games as they are, and a stale one fails", () => {
  assert(variants.length >= 20 && variants.length <= 24)
  assert.equal(new Set(variants.map(v => v.id)).size, variants.length)
  const read = path => readFileSync(join(root, path.replace("examples/embers", "benchmarks/judge/embers")), "utf8")
  for (const variant of variants) {
    const paths = variant.patch.map(([path]) => path)
    const files = new Map(paths.map(path => [path, read(path)]))
    applyPatch(files, variant)
  }
  const stale = { id: "stale", game: "quiver", patch: [["a", "gone", "new"]] }
  assert.throws(() => applyPatch(new Map([["a", "text"]]), stale), /found it 0 times/)
  assert.throws(() => applyPatch(new Map([["a", "gone gone"]]), stale), /found it 2 times/)
})

test("the days are repeatable, complete, nameless and all different, and the leak search finds a leak", () => {
  const flat = seed => deal(seed).map(sets => sets.flatMap(s => s.entries.map(e => e.name + "=" + e.variant.id)))
  assert.deepEqual(flat(7), flat(7))
  assert.notDeepEqual(flat(7), flat(8))
  for (let seed = 0; seed < 50; seed++) {
    const days = deal(seed)
    assert.equal(days.length, DAYS)
    for (const day of flat(seed)) assert.equal(new Set(day.map(e => e.split("=")[1])).size, variants.length)
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
      days[a].forEach((set, i) => assert.notEqual(set.game, days[b][i].game))
      for (const set of days[a]) days[b].find(s => s.game === set.game).entries.forEach((e, i) => assert.notEqual(e.variant.id, set.entries[i].variant.id))
    }
    for (const { name } of days[0].flatMap(s => s.entries)) assert.match(name, /^[1-5][A-E]$/)
  }
  const files = [...fileNames(7).values()]
  assert(new Set(files).size === variants.length && files.every(f => /^[0-9]{2}$/.test(f)))
  assert.deepEqual(leaks(new Map([["page", "<p>Play</p>"]])), [])
  assert.equal(leaks(new Map([["page", "<!-- quiver-barn -->"]])).length, 1)
  assert.equal(leaks(new Map([["index.html", "You played the same game yesterday"]])).length, 2)
  assert.deepEqual(leaks(new Map([["index.html", readFileSync(join(root, "benchmarks/judge/page.html"), "utf8")]])), [])
})
