import assert from "node:assert/strict"
import { test } from "node:test"
import { makeSurvey } from "../../tools/siege/aim.mjs"

// A deliberately plain roster and an independent, exhaustive circle test.
const layout = { guards: 4000, count: 10000, stride: 1,
  hp: (s, i) => s[i][2], x: (s, i) => s[i][0], y: (s, i) => s[i][1] }
const survey = makeSurvey(layout, 0)

function reference(team, radius) {
  const living = team.filter(([, , hp]) => hp)
  const best = [null, null, null]
  for (let y = 160; y <= 704; y += 32) {
    for (let x = 196; x <= 1508; x += 32) {
      let n = 0, distance = 0
      for (let k = 0; k < living.length; ++k) {
        const d = (living[k][0] - x) ** 2 + (living[k][1] - y) ** 2
        if (d <= radius ** 2) { n++; distance += d }
      }
      if (!n) continue
      const sector = x < 420 ? 0 : x < 960 ? 1 : 2
      const prev = best[sector]
      if (!prev || n > prev.n || (n === prev.n && distance < prev.distance)) {
        best[sector] = { x, y, n, distance }
      }
    }
  }
  return best.filter(Boolean).map(({ x, y, n }) => [x, y, n])
}

test("a large crowd never counts its distance tie-break as extra fighters", () => {
  const rank = Array(10000).fill([1284, 576, 12])
  assert.deepEqual(survey(rank), {
    living: { guards: 4000, beasts: 6000 },
    crowds: { guards: [[1284, 576, 4000]], beasts: [[1284, 576, 6000]] },
  })
  assert.deepEqual(survey(rank.fill([1284, 576, 0])).crowds, { guards: [], beasts: [] })
})

test("a tie uses the earliest centre and the spell includes the exact boundary", () => {
  const field = Array(10000).fill([0, 0, 0])
  field[0] = [212, 176, 1] // same squared distance to the first four targets
  field[4000] = [1508, 352, 1]
  field[4001] = [1508, 457, 1]
  field[4002] = [1508, 247, 1]
  assert.deepEqual(survey(field).crowds, { guards: [[196, 160, 1]], beasts: [[1508, 352, 3]] })
})

test("both armies agree with all 7,560,000 range tests including edges and deaths", () => {
  let key = 55
  function roll(n) {
    key = (Math.imul(key, 1664525) + 1013904223) >>> 0
    return (key >>> 8) % n
  }
  const roster = Array.from({ length: 10000 }, () => [180 + roll(1331), 144 + roll(571), roll(8)])
  const result = survey(roster)
  assert.deepEqual(result.crowds.guards, reference(roster.slice(0, 4000), 150))
  assert.deepEqual(result.crowds.beasts, reference(roster.slice(4000), 105))
})
