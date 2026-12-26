// node --test benchmarks/judge/test-games.mjs. Builds the real games to prove that the regular bot knows nothing
// about them that is not on screen yet. Prints no score.
import assert from "node:assert/strict"
import test from "node:test"
import { BOTS, dice, open, play } from "./bots.mjs"
import { games, variants } from "./variants.mjs"

const delay = BOTS.regular.reaction + BOTS.regular.device
const original = game => variants.find(v => v.id === game + "-asis")
const keysOf = game => Object.values(games[game].inputs)

// Three games fix their course by the seed. Each has a twin here whose course changes from some point on.
const twins = {
  embers: { patch: ["", "rend.below(seed, n, 304)", "rend.below(if n >= 100 { seed + 1000 } else { seed }, n, 304)"],
    file: "examples/embers/src/embers.blood", shown: 60 + 100 * 7 },
  foxfire: { patch: ["", "rend.deal(seed, s * 8 + slot - lessons, 8)", "rend.deal(if index >= 6 { seed + 1000 } else { seed }, s * 8 + slot - lessons, 8)"],
    file: "examples/foxfire/src/trail.blood", shown: 6 * 24 * 6 * 7 - 698 },
  driftline: { patch: ["", "    let place = index % 3\n", "    let place = index % 3\n    if beat >= 10 { return rival_of(seed + 1000, index) }\n    rival_of(seed, index)\n}\nfn rival_of(seed: u32, index: u32) -> Option<Rival> {\n    let beat = index / 3\n    let place = index % 3\n"],
    file: "examples/driftline/src/road.blood", shown: 1900 + 10 * 1250 - 6000 },
}
for (const [game, { patch: [, from, to], file, shown }] of Object.entries(twins)) test(`${game}: the keys stay the same until the changed course is on screen`, async () => {
  const { position } = games[game], keys = keysOf(game)
  const one = await open(original(game)), two = await open({ id: game + "-twin", game, patch: [[file, from, to]] })
  // `far` lets the bot see further than a player can, to show that this test would notice.
  const far = [original(game), { id: game + "-twin", game, patch: [[file, from, to]] }].map(v => ({ ...v, ahead: 1e9 }))
  const [farOne, farTwo] = [await open(far[0]), await open(far[1])]
  let compared = 0, parted = 0, cheated = 0
  for (let seed = 1; seed <= 10; seed++) {
    const a = play(one, BOTS.regular, keys, seed, { record: true }), b = play(two, BOTS.regular, keys, seed, { record: true })
    // The tick at which the change comes on screen
    one.reset(seed)
    let seen = 0
    while (seen < a.ticks && position(one.save()) < shown) one.hold(a.masks[seen++], 1)
    if (seen === a.ticks) continue
    compared++
    const differ = (x, y) => { for (let i = 0; i < Math.max(x.masks.length, y.masks.length); i++) if (x.masks[i] !== y.masks[i]) return i; return Infinity }
    const at = differ(a, b)
    assert(at >= seen + delay, `seed ${seed} differs at ${at}, but the change shows at ${seen}`)
    if (at < Infinity) parted++
    // Compared at the first tick where anything could follow from the picture that shows the change
    const c = play(farOne, { ...BOTS.regular, horizon: 700 }, keys, seed, { record: true }), d = play(farTwo, { ...BOTS.regular, horizon: 700 }, keys, seed, { record: true })
    if (differ(c, d) < seen) cheated++
  }
  console.log(`${game}: ${compared} runs reached the change. ${parted} differ after it shows, none before. ${cheated} would differ before it with unlimited sight.`)
  assert(compared >= 3 && parted > 0 && cheated > 0)
})

for (const game of ["quiver", "riftfall"]) test(`${game}: drawing the future again changes nothing on screen and nothing the bot does`, async () => {
  const variant = original(game), one = await open(variant), screen = await open(variant, { visual: true }), keys = keysOf(game)
  let futures = 0, moments = 0
  for (let seed = 1; seed <= 4; seed++) {
    const run = play(one, BOTS.regular, keys, seed, { record: true })
    for (const share of [0.1, 0.35, 0.6, 0.85]) {
      const stop = Math.floor(run.ticks * share)
      one.reset(seed)
      for (const mask of run.masks.slice(0, stop)) one.hold(mask, 1)
      const real = one.save()
      one.reroll(dice(seed * 100 + stop).below)
      const other = one.save()
      const picture = state => { screen.reset(1); screen.restore(state); return screen.picture() }
      assert.deepEqual(picture(other), picture(real))
      const queue = run.masks.slice(stop, stop + delay)
      const [a, b] = [real, other].map(state => play(one, BOTS.regular, keys, 7, { record: true, from: { state, ticks: stop, queue } }))
      assert.deepEqual(a.masks.slice(0, delay + 8), b.masks.slice(0, delay + 8))
      moments++
      if (a.score !== b.score) futures++
    }
  }
  console.log(`${game}: ${moments} moments look the same and get the same answer. ${futures} end differently.`)
  assert(futures > 0)
})
