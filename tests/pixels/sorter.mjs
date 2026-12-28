// node --test tests/pixels/sorter.mjs
// The web renderer may draw a material before sprites and letters that came first, but only what it does not touch, and nothing else
// may change places.
import assert from "node:assert/strict"
import { test } from "node:test"
import { denseGlows, sorter } from "../../platform/web/quads.mjs"

const FIRST = 40, plan = sorter(kind => kind < 128 ? 0 : kind < 228 ? 1 : 2)

test("extra glow vertices require enough large particles at the actual screen size", () => {
  const words = new Uint32Array(FIRST + 128 * 8)
  const large = (w = 640, h = 360) => denseGlows(words, 128, 320, 180, w, h)
  for (let i = 0; i < 128; i++) {
    const at = FIRST + 8 * i
    words[at + 2] = 20 * 128 | 20 * 128 << 16
    words[at + 7] = i < 64 ? 3 : 3 | 0x100
  }
  assert.ok(large())
  assert.ok(!large(639, 360) && !large(640, 359))
  assert.ok(!denseGlows(words, 127, 320, 180, 640, 360))
  for (let i = 0; i < 64; i++) words[FIRST + 8 * i + 7] = 1
  assert.ok(large(), "additive glows count too")
  for (let i = 64; i < 128; i++) words[FIRST + 8 * i + 6] = 1 << 24
  assert.ok(!large(), "clips need all four corners")
  for (let i = 64; i < 128; i++) {
    const at = FIRST + 8 * i
    words[at + 6] = 0
    words[at + 7] |= 1 << 16
  }
  assert.ok(!large(), "turned quads keep their rectangle")
  for (let i = 64; i < 128; i++) {
    const at = FIRST + 8 * i
    words[at] = words[at + 1] = 1 << 24
    words[at + 2] = 0
    words[at + 7] = 3
  }
  assert.ok(large(64, 36), "high size bytes count on a reduced surface")
})

/** Quads as [kind, x, y, width, height, turn], in pixels. The color word carries the place in the list. */
function sorted(quads, parts = [quads.length]) {
  const words = new Uint32Array(FIRST + 8 * quads.length)
  quads.forEach(([kind, x, y, w, h, turn = 0], i) => {
    const wide = w * 128, high = h * 128
    words.set([(x * 256 & 0xffffff | wide >>> 16 << 24) >>> 0, (y * 256 & 0xffffff | high >>> 16 << 24) >>> 0, (wide & 65535 | (high & 65535) << 16) >>> 0, 0, 0, i, 0, (kind | turn << 16) >>> 0], FIRST + 8 * i)
  })
  plan.start(quads.length, 2)
  let from = 0
  for (const to of parts) { plan.part(words, from, to); from = to }
  return { order: Array.from({ length: quads.length }, (_, i) => plan.words[8 * i + 5]), runs: [...plan.runs] }
}
const box = ([, x, y, w, h, turn]) => { const a = (turn ? w + h : w) / 2, b = (turn ? w + h : h) / 2; return [x - a, y - b, x + a, y + b] }
const meet = (a, b) => { const [p, q] = [box(a), box(b)]; return p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1] }

test("plates side by side come before the words on them", () => {
  const list = [0, 1, 2].flatMap(i => [[128, i * 100, 0, 80, 40], [6, i * 100, 0, 10, 10], [6, i * 100 + 12, 0, 10, 10]])
  assert.deepEqual(sorted(list), { order: [0, 3, 6, 1, 2, 4, 5, 7, 8], runs: [1, 3, 0, 6] })
})
test("a plate over words waits for them, also at a soft edge, turned or far to the left", () => {
  assert.deepEqual(sorted([[128, 0, 0, 80, 40], [6, 0, 0, 10, 10], [129, 5, 0, 4, 4]]).runs, [1, 1, 0, 1, 1, 1])
  assert.deepEqual(sorted([[6, 0, 0, 10, 10], [129, 9.9, 0, 9, 9]]).order, [0, 1])
  assert.deepEqual(sorted([[6, 0, 0, 10, 10], [129, 11, 0, 10, 10]]).order, [1, 0])
  assert.deepEqual(sorted([[1, 0, 0, 100, 4, 16384], [129, 0, 40, 10, 10]]).order, [0, 1])
  assert.deepEqual(sorted([[1, -3000, -20, 700, 700], [129, -2700, 0, 10, 10]]).order, [0, 1])
})
test("two programs for materials, and parts that stay apart", () => {
  assert.deepEqual(sorted([[228, 0, 0, 500, 500], [1, 0, 0, 9, 9], [128, 50, 0, 9, 9], [229, 90, 0, 9, 9]]).runs, [2, 1, 0, 1, 1, 1, 2, 1])
  assert.deepEqual(sorted([[128, 0, 0, 9, 9], [6, 0, 0, 5, 5], [128, 50, 0, 9, 9], [6, 50, 0, 5, 5]], [2, 4]).runs, [1, 1, 0, 1, 1, 1, 0, 1])
})
test("in random lists nothing changes places with what it touches", () => {
  let seed = 7
  const random = most => (seed = seed * 48271 % 2147483647) % most
  for (let round = 0; round < 300; round++) {
    const list = Array.from({ length: 1 + random(180) }, () => [random(3) ? 1 + random(6) : 128 + random(2) * 100, random(400) - 200, random(400) - 200, 1 + random(60), 1 + random(60), random(4) ? 0 : 1 + random(65535)])
    const { order, runs } = sorted(list), at = []
    order.forEach((i, place) => { at[i] = place })
    assert.deepEqual([...order].sort((a, b) => a - b), list.map((_, i) => i))
    assert.equal(runs.reduce((sum, n, i) => i % 2 ? sum + n : sum, 0), list.length)
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (at[i] > at[j]) assert.ok(!meet(list[i], list[j]), `${i} and ${j} of round ${round}`)
    let place = 0
    for (let r = 0; r < runs.length; r += 2) for (let n = 0; n < runs[r + 1]; n++) { const kind = list[order[place++]][0]; assert.equal(kind < 128 ? 0 : kind < 228 ? 1 : 2, runs[r]) }
  }
})

test("a direct upload has the exact program runs and word order of the sorter", () => {
  const batch = (n, kind) => Array.from({ length: n }, () => kind)
  const shapes = batch(65, 0), water = batch(3, 128), flame = batch(2, 228)
  for (const [fast, kinds] of [
    [true, shapes], [true, batch(65, 128)], [true, [...water, ...shapes]],
    [true, [...shapes, ...water]], [true, [...shapes, 128, 129, ...shapes]],
    [true, [...shapes, ...flame, ...shapes]], [false, [...shapes, ...water, ...flame]],
    [false, [...shapes, ...water, 1, ...water]], [false, [...batch(64, 1), ...water]],
  ]) {
    const source = new Uint32Array(FIRST + 8 * kinds.length)
    kinds.forEach((kind, i) => {
      source[FIRST + 8 * i + 5] = i
      source[FIRST + 8 * i + 7] = 0x43210000 | kind
    })
    const expected = source.slice(FIRST)
    assert.equal(plan.direct(source, kinds.length), fast)
    if (!fast) continue
    const runs = plan.runs.slice()
    plan.start(kinds.length, 1)
    plan.part(source, 0, kinds.length)
    assert.deepEqual(plan.runs, runs)
    assert.deepEqual(plan.words.subarray(0, expected.length), expected)
    assert.deepEqual(source.subarray(FIRST), expected)
  }
})
