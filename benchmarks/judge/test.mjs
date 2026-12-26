// node --test benchmarks/judge/test.mjs. Needs no compiler and reads no real rating.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { METRICS, definitions, play } from "./bots.mjs"
import { applyPatch, root } from "./build.mjs"
import { deal, leaks } from "./kit.mjs"
import { games, variants } from "./variants.mjs"
import { join3, judge } from "./verdict.mjs"

function dice(seed) {
  let r = Math.imul(seed + 1, 2654435761) >>> 0 || 1
  const unit = () => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return (r >>> 0) / 2 ** 32 }
  for (let i = 0; i < 8; i++) unit()
  return { unit, bell: () => (unit() + unit() + unit() + unit() - 2) * Math.sqrt(3) }
}
const names = Object.keys(METRICS)
const clip = v => Math.max(1, Math.min(7, Math.round(v)))

/** Invented measurements for the real list of variants. Part of each value belongs to the whole game. */
function table(seed) {
  const { bell } = dice(seed), shared = {}
  return variants.map(({ id, game }) => {
    shared[game] ??= names.map(() => 0.6 * bell())
    return { id, game, metrics: Object.fromEntries(names.map((n, i) => [n, shared[game][i] + bell()])) }
  })
}
const rate = (rows, seed, how) => { const d = dice(seed + 5000); return rows.map(r => ({ ...r, rating: clip(how(r, d)) })) }

test("ratings that follow metrics are predicted", () => {
  // Two metrics decide the rating, as a real effect would hardly line up with one.
  let found = 0, denied = 0
  for (let seed = 0; seed < 20; seed++) {
    const rows = rate(table(seed), seed, ({ metrics }, { bell }) => 4 + 1.1 * metrics.skill + 1.1 * metrics.choices + 0.3 * bell())
    const { verdict } = judge(rows, { shuffles: 200, draws: 1000 })
    if (verdict === "the metrics predict the ratings") found++
    if (verdict === "the metrics do not predict the ratings") denied++
  }
  console.log(`clear signal: ${found} of 20 predicted, ${denied} denied`)
  assert(found >= 10 && denied <= 4, `${found} found, ${denied} denied`)
})

test("random ratings are not predicted, even when whole games are liked or disliked", () => {
  for (const liking of [0, 1.5]) {
    let wrong = 0, denied = 0
    for (let seed = 0; seed < 100; seed++) {
      const { bell } = dice(seed + 900), taste = Object.fromEntries(Object.keys(games).map(g => [g, liking * bell()]))
      const rows = rate(table(seed), seed, ({ game }, { bell }) => 4 + taste[game] + 1.5 * bell())
      const { verdict } = judge(rows, { shuffles: 100, draws: 1000 })
      if (verdict === "the metrics predict the ratings") wrong++
      if (verdict === "the metrics do not predict the ratings") denied++
    }
    console.log(`random, liking ${liking}: ${wrong} of 100 predicted, ${denied} denied`)
    assert(wrong <= 5 && denied >= 75, `${wrong} wrong, ${denied} denied`)
  }
})

test("constant and too few ratings give no prediction", () => {
  const rows = rate(table(1), 1, () => 4)
  assert.equal(judge(rows).verdict, "the metrics do not predict the ratings")
  assert.equal(judge(rows.slice(0, 10)).verdict, "not enough ratings")
})

test("ratings that follow run length alone give the other metrics no credit", () => {
  for (let seed = 0; seed < 10; seed++) {
    const rows = rate(table(seed), seed, ({ metrics }, { bell }) => 4 + 1.6 * metrics.length + 0.3 * bell())
    assert.notEqual(judge(rows, { shuffles: 100, draws: 1000 }).verdict, "the metrics predict the ratings")
  }
})

test("the verdict refuses files that do not belong together", () => {
  const rows = table(3), key = { kit: "k", names: Object.fromEntries(rows.map((r, i) => ["n" + i, { id: r.id, source: r.id + "-1" }])) }
  const measured = { definitions, variants: Object.fromEntries(rows.map(r => [r.id, { game: r.game, source: r.id + "-1", metrics: r.metrics }])) }
  const ratings = { format: "rend.judge.ratings.1", kit: "k", ratings: rows.map((_, i) => ({ name: "n" + i, rating: i ? 1 + i % 7 : null })) }
  assert.equal(join3(ratings, key, measured).length, rows.length - 1)
  assert.throws(() => join3({ ...ratings, kit: "other" }, key, measured), /another kit/)
  assert.throws(() => join3(ratings, key, { ...measured, definitions: "old" }), /other definitions/)
  measured.variants[rows[1].id].source = "changed"
  assert.throws(() => join3(ratings, key, measured), /different sources/)
})

test("every patch matches the games as they are, and a stale one fails", () => {
  assert(variants.length >= 20 && variants.length <= 24)
  assert.equal(new Set(variants.map(v => v.id)).size, variants.length)
  const read = path => readFileSync(join(root, path.replace("examples/embers", "benchmarks/judge/embers")), "utf8")
  for (const variant of variants) {
    const paths = [...games[variant.game].fix ?? [], ...variant.patch].map(([path]) => path)
    const files = new Map(paths.map(path => [path, read(path)]))
    applyPatch(files, variant)
  }
  const stale = { id: "stale", game: "quiver", patch: [["a", "gone", "new"]] }
  assert.throws(() => applyPatch(new Map([["a", "text"]]), stale), /found it 0 times/)
  assert.throws(() => applyPatch(new Map([["a", "gone gone"]]), stale), /found it 2 times/)
})

test("the order is repeatable, complete and nameless, and the leak search finds a leak", () => {
  const flat = seed => deal(seed).flatMap(s => s.entries.map(e => e.name + "=" + e.variant.id))
  assert.deepEqual(flat(7), flat(7))
  assert.notDeepEqual(flat(7), flat(8))
  assert.equal(new Set(flat(7).map(e => e.split("=")[1])).size, variants.length)
  for (const { entries } of deal(7)) for (const { name } of entries) assert.match(name, /^[1-5][A-E]$/)
  assert.deepEqual(leaks(new Map([["page", "<p>Play</p>"]])), [])
  assert.equal(leaks(new Map([["page", "<!-- quiver-barn -->"]])).length, 1)
})

test("a bot plays an unknown game through its few public functions, and repeats itself", () => {
  // Move a marker to 40 before time runs out. Only one key helps.
  let s = [0, 0]
  const game = {
    reset() { s = [0, 0] }, save: () => [...s], restore: w => { s = [...w] },
    hold(keys, ticks) { let t = 0; while (t < ticks && game.outcome() === "running") { s[0]++; s[1] += keys === 1 ? 1 : keys === 2 ? -1 : 0; t++ } return t },
    outcome: () => s[1] >= 40 ? "win" : s[0] >= 300 ? "loss" : "running", progress: () => s[1] * 25,
  }
  const bot = { width: 16, horizon: 40, commit: 8 }
  const a = play(game, bot, [1, 2], 5)
  assert.equal(a.outcome, "win")
  assert.deepEqual(play(game, bot, [1, 2], 5), a)
  assert.equal(play(game, bot, [2], 5).outcome, "loss")
})
