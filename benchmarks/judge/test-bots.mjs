// node --test benchmarks/judge/test-bots.mjs. Tests the bots and the predictions on tiny invented games.
import assert from "node:assert/strict"
import test from "node:test"
import { BOTS, dice, hands, mean, play } from "./bots.mjs"
import { lessons, mastery, newLessons, openShare, tension } from "./predictions.mjs"
import { games } from "./variants.mjs"

/** A game made of a few numbers. `rule` changes the state for one tick, and `position` with `ahead` limits plans. */
function tiny({ words, rule, outcome, progress, position, ahead, picture }) {
  let s = Array(words).fill(0), limit = Infinity
  return {
    reset(seed) { s = Array(words).fill(0); s[0] = seed; limit = Infinity },
    save: () => [...s], restore: w => { s = [...w] },
    see() { if (position) limit = position(s) + ahead }, unsee() { limit = Infinity },
    hold(keys, ticks) { let t = 0; while (t < ticks && outcome(s) === "running" && !(position && position(s) >= limit)) { rule(s, keys); t++ } return t },
    outcome: () => outcome(s), progress: () => progress(s), totals: () => [], picture: () => picture(s),
  }
}
const coin = (seed, n) => dice(seed * 7919 + n * 104729 + 13).below(1000) >> 4 & 1

// Every 60 ticks a wall closes one of two lanes. Key 1 goes to the left lane and key 2 to the right one.
// The player sees which lane only `warning` ticks before.
const walls = (warning, honest = true) => tiny({ words: 4, position: honest ? s => s[1] : null, ahead: warning,
  rule(s, keys) {
    s[1]++
    if (keys === 1) s[2] = 0; else if (keys === 2) s[2] = 1
    if (s[1] % 60 === 0 && coin(s[0], s[1] / 60) === s[2]) s[3]++
  },
  outcome: s => s[1] >= 1800 ? "win" : "running", progress: s => -100 * s[3] })
const hits = game => mean(Array.from({ length: 12 }, (_, i) => -play(game, BOTS.regular, [1, 2], i + 1).score * 10 + 5)) / 30

test("the regular bot cannot dodge what it could not have seen", () => {
  const late = hits(walls(12)), early = hits(walls(60)), cheat = hits(walls(12, false))
  console.log(`share of walls hit: ${late.toFixed(2)} with 0.2 s of warning, ${early.toFixed(2)} with 1 s, ${cheat.toFixed(2)} if plans may use the hidden future`)
  assert(late > 0.35 && late < 0.65, "too little warning leaves chance")
  assert(early < 0.15 && cheat < 0.15)
})

test("hands are late, keep their distance between presses, slip and correct themselves", () => {
  const bot = BOTS.regular, delay = bot.reaction + bot.device
  const run = (presses, own = bot, planned = true, seed = 3) => {
    const hand = hands(own, [1, 2], dice(seed)), out = []
    for (const [at, pressing] of presses) hand.intend(0, at, 1, pressing, planned)
    for (let t = 0; t < 400; t++) out.push(hand.at(t))
    return out
  }
  const first = (list, key) => list.findIndex(mask => mask & key)
  const times = planned => Array.from({ length: 400 }, (_, i) => first(run([[100, true], [150, false]], { ...bot, wrong: 0 }, planned, i + 1), 1) - 100)
  const spread = list => Math.sqrt(mean(list.map(v => (v - mean(list)) ** 2)))
  const planned = times(true), reacted = times(false)
  assert(Math.abs(mean(planned)) < 0.3 && spread(planned) > 1.2 && spread(planned) < 2.3, `planned ${mean(planned)} ${spread(planned)}`)
  assert(Math.abs(mean(reacted)) < 0.4 && spread(reacted) > spread(planned), `reacted ${mean(reacted)} ${spread(reacted)}`)

  const fast = run([[20, true], [22, false], [24, true], [40, false]], { ...bot, wrong: 0, miss: 0 })
  const starts = fast.flatMap((mask, t) => mask & 1 && !(fast[t - 1] & 1) ? [t] : [])
  assert(starts.length === 2 && starts[1] - starts[0] >= bot.gap, String(starts))
  const slipped = run([[20, true], [90, false]], { ...bot, wrong: 1 })
  assert.equal(first(slipped, 1) - first(slipped, 2), delay, "a wrong key is put right one reaction later")
  assert.equal(slipped[300], 0, "nothing stays held")
  const missed = run([[20, true], [30, false], [34, true], [90, false]], { ...bot, wrong: 0, miss: 1, rapid: 40 })
  assert(missed.slice(60, 80).some(Boolean) && missed[300] === 0, "a failed press is repeated")
})

test("a bot plays an unknown game, repeats itself and can take over a run", () => {
  // Move a marker to 40 before time runs out. Only one key helps.
  const game = tiny({ words: 3, rule(s, keys) { s[1]++; s[2] += keys === 1 ? 1 : keys === 2 ? -1 : 0 },
    outcome: s => s[2] >= 40 ? "win" : s[1] >= 300 ? "loss" : "running", progress: s => s[2] * 25 })
  for (const name of ["newcomer", "regular", "expert", "perfect"]) {
    const a = play(game, BOTS[name], [1, 2], 5)
    assert.equal(a.outcome, "win", name)
    assert.deepEqual(play(game, BOTS[name], [1, 2], 5), a)
  }
  assert.equal(play(game, BOTS.regular, [2], 5).outcome, "loss")
  const full = play(game, BOTS.regular, [1, 2], 5, { record: true })
  assert.equal(full.masks.length, full.ticks)
  game.reset(5)
  for (const mask of full.masks.slice(0, 30)) game.hold(mask, 1)
  const rest = play(game, BOTS.regular, [1, 2], 9, { from: { state: game.save(), ticks: 30, queue: full.masks.slice(30, 47) } })
  assert(rest.outcome === "win" && rest.ticks > 40 && rest.ticks < 150)
})

test("tension reads true chances through sampling noise", () => {
  const { chance } = dice(11)
  const sample = (list, tries = 24) => list.map(p => [Array.from({ length: tries }, chance).filter(v => v < p).length, tries])
  const raw = counts => mean(counts.map(([k, n]) => Number(k / n >= 0.2 && k / n <= 0.8)))
  const check = (name, list, truth) => {
    const counts = sample(list), found = openShare(counts)
    console.log(`${name}: true ${truth}, plain count ${raw(counts).toFixed(2)}, corrected ${found.toFixed(2)}`)
    assert(Math.abs(found - truth) < 0.12, name)
  }
  check("always 12%", Array(120).fill(0.12), 0)
  check("always 50%", Array(120).fill(0.5), 1)
  check("a third open", Array.from({ length: 120 }, (_, i) => [0.1, 0.5, 0.92][i % 3]), 0.33)
  check("evenly spread", Array.from({ length: 120 }, (_, i) => (i + 0.5) / 120), 0.6)
  check("decided", Array.from({ length: 120 }, (_, i) => i % 2), 0)

  const run = (score, outcome) => ({ score, outcome }), always = Array(5).fill([0.5, true])
  assert(tension([run(0.5, "win"), run(0.5, "win")], [always]) < 0.4, "a sure win has no tension")
  // Nobody wins here, so half of the futures beating the median is an open run.
  const rare = [1, 2, 3].map(s => run(s, "loss")), half = Array.from({ length: 24 }, (_, i) => [i % 2 ? 2.5 : 1.5, false])
  assert(tension(rare, [half, half, half]) > 0.95)
})

// A light appears on the left or right for 40 ticks. One key scores, the other loses. In the plain game the key
// under the light is right all along. In the other, the right key changes sides for the last half.
// The sky brightens all the time, a clock runs, and a decoration drifts by, none of which matters.
const lights = turns => tiny({ words: 4,
  rule(s, keys) {
    const side = coin(s[0], Math.floor(s[1] / 40)), flipped = turns && s[1] >= 600
    s[1]++
    if (keys === 1 || keys === 2) s[2] += (keys === (side ? 2 : 1)) !== flipped ? 1 : -1
  },
  outcome: s => s[1] >= 1200 ? "win" : "running", progress: s => s[2],
  picture(s) {
    const cells = Array(144).fill(20 + s[1] / 12), side = coin(s[0], Math.floor(s[1] / 40))
    for (const at of [50, 51, 66, 67]) cells[at + (side ? 8 : 0)] += 120
    cells[Math.floor(s[1] / 10) % 16] += 40
    return cells
  } })

test("new lessons are near zero when nothing new is asked and clear when the right answer changes", () => {
  const score = turns => newLessons(Array.from({ length: 8 }, (_, i) => lessons(lights(turns), lights(turns), [1, 2], i + 1)))
  const same = score(false), changed = score(true)
  console.log(`nothing new ${same.lessons.toFixed(2)}, the answer changes ${changed.lessons.toFixed(2)}. Learned ${same.learned.toFixed(2)} and ${changed.learned.toFixed(2)}`)
  assert(Math.abs(same.lessons) < 0.08 && same.learned > 0.7)
  assert(changed.lessons > 0.5 && changed.learned > 0.7)
})

test("mastery compares order only", () => {
  const runs = (...scores) => scores.map(score => ({ score }))
  assert.equal(mastery(runs(5, 6), runs(1, 2)), 1)
  assert.equal(mastery(runs(500, 6), runs(1, 2)), 1)
  assert.equal(mastery(runs(1, 2), runs(1, 2)), 0)
  assert.equal(mastery(runs(1), runs(1)), 0)
})

test("another seed for Quiver keeps the ring on screen", () => {
  const { below } = dice(4), s = new Uint32Array(18)
  const mix = (seed, n) => { let h = Math.imul(seed + Math.imul(n, 0x9e3779b9), 0x85ebca6b); h = Math.imul(h ^ h >>> 15, 0xc2b2ae35); return (h ^ h >>> 16) >>> 0 }
  const seen = (seed, n) => { const roll = mix(seed, n); return [roll % 33, (roll >>> 8) % 17, roll >>> 16 & 255].join() }
  let moved = 0
  for (let i = 0; i < 300; i++) {
    const seed = below(2 ** 31), n = i % 3
    s[0] = seed; s[7] = n; s[9] = 0
    games.quiver.reroll(s, below)
    assert.equal(seen(s[0], n), seen(seed, n))
    if (seen(s[0], n + 1) !== seen(seed, n + 1)) moved++
  }
  assert(moved > 290)
})
