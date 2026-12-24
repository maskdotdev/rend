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

test("equal crowds in distant rows keep the most centered circle in each region", () => {
  const guards = [[197, 160, 1], [196, 704, 1], [580, 385, 1], [580, 608, 1], [1508, 703, 1]]
  const beasts = [[195, 160, 1], [196, 704, 1], [579, 608, 1], [580, 384, 1], [1508, 608, 1]]
  const field = [...guards, ...beasts]
  const run = makeSurvey({ ...layout, guards: guards.length, count: field.length }, 0)
  const expected = { guards: reference(guards, 150), beasts: reference(beasts, 105) }
  assert.deepEqual(run(field).crowds, expected)
  assert.deepEqual(run(field.map(([x, y]) => [x, y, 0])).crowds, { guards: [], beasts: [] })
  assert.deepEqual(run(field).crowds, expected)
})

test("padded aim rows handle both edges, empty ranges and off-field troops", () => {
  let key = 0x7af3
  function roll(n) {
    key = (Math.imul(1664525, key) + 1013904223) >>> 0
    return (key >>> 8) % n
  }
  const run = makeSurvey({ ...layout, count: 26, guards: 13 }, 0)
  for (let trial = 0; trial < 64; trial++) {
    const team = radius => {
      const x = 196 + 32 * roll(42), y = 160 + 32 * roll(18)
      const field = [[196 - radius, y, 1], [1508 + radius, y, 1], [x + 1, 160 - radius, 1],
        [x, 704 + radius, 1], [0, -1, 1], [1900, 539, 1], [x, y, 0]]
      while (field.length < 13) field.push([roll(1840) - 100, roll(1024) - 80, roll(4)])
      return field
    }
    const guards = team(150), beasts = team(105)
    const result = run([...guards, ...beasts])
    assert.deepEqual(result.living, { guards: guards.filter(p => p[2]).length, beasts: beasts.filter(p => p[2]).length })
    assert.deepEqual(result.crowds, { guards: reference(guards, 150), beasts: reference(beasts, 105) })
  }
})

test("every pixel offset within an aim cell preserves both circle sizes", () => {
  const run = makeSurvey({ ...layout, count: 6, guards: 3 }, 0)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const rank = [[180 + x, 144 + y, 1], [740 + x, 352 + y, 1], [1479 + x, 683 + y, 1]]
    const result = run([...rank, ...rank])
    assert.deepEqual(result.crowds, { guards: reference(rank, 150), beasts: reference(rank, 105) })
  }
})

test("a sector with 60,000 coincident invaders breaks score ties exactly", () => {
  const run = makeSurvey({ ...layout, count: 100000, guards: 40000 }, 0)
  const army = Array(100000).fill([1508, 704, 1])
  const { living, crowds } = run(army)
  assert.deepEqual(living, { guards: 40000, beasts: 60000 })
  assert.deepEqual(crowds, { guards: [[1508, 704, 40000]], beasts: [[1508, 704, 60000]] })
})
