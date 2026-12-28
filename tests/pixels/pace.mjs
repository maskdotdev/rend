// node --test tests/pixels/pace.mjs
// The counting of ./rend pace, on rows whose answer is known. A browser measures nothing here.
import assert from "node:assert/strict"
import { test } from "node:test"
import { explain, summarize } from "../../tools/pixels/pace.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"

const row = (gap, tick = 1, draw = 2, show = 0.5, quads = 100000) => [gap, tick, draw, show, quads]
const beats = (count, gap) => Array.from({ length: count }, (_, i) => row(gap + (i % 2 ? 0.1 : -0.1)))

test("an even display has no late picture", () => {
  const found = summarize({ rows: beats(600, 1000 / 60) })
  assert.deepEqual([found.late, found.lateAt60, found.pictures], [0, 0, 600])
  assert.ok(Math.abs(found.rate - 60) < 0.1 && Math.abs(found.display - 60) < 1 && Math.abs(found.work.mean - 3.5) < 1e-9)
  assert.deepEqual([found.quads, found.card], [{ least: 100000, most: 100000 }, null])
})

test("every picture that a wait skips counts, not every wait", () => {
  const rows = beats(600, 1000 / 60)
  rows[100] = row(2000 / 60) // one is missing
  rows[200] = row(5000 / 60) // four are
  const { late, lateAt60, longest } = summarize({ rows })
  assert.deepEqual([late, lateAt60], [5, 5])
  assert.ok(Math.abs(longest - 5000 / 60) < 1e-9)
})

test("a fast display can miss its own rhythm and still keep 60 Hz", () => {
  const rows = beats(1200, 1000 / 120)
  for (let i = 10; i < 1200; i += 100) rows[i] = row(2000 / 120)
  const { late, lateAt60 } = summarize({ rows })
  assert.deepEqual([late, lateAt60], [12, 0])
})

test("a display that always shows every second picture is late for 60 Hz and not for itself", () => {
  const { late, lateAt60, rate } = summarize({ rows: beats(300, 1000 / 30) })
  assert.deepEqual([late, lateAt60], [0, 300])
  assert.ok(Math.abs(rate - 30) < 0.1)
})

test("a display that changes its rhythm is told apart from one that misses a picture", () => {
  const rows = [...beats(480, 1000 / 120), ...beats(600, 1000 / 60)], found = summarize({ rows }), text = extra => explain({ on: "page", size: [1, 1], gpu: "", hidden: false, ...found, ...extra })
  assert.deepEqual(found.rhythms.map(({ hz, seconds }) => [hz, Math.round(seconds)]), [[120, 4], [60, 10]])
  assert.match(text(), /changed its rhythm: 120 pictures a second for 4\.0 s, 60 pictures a second for 10\.0 s/)
  assert.match(text({ quick: true }), /A worker listened/)
  const steady = beats(1200, 1000 / 120)
  for (let i = 10; i < 1200; i += 100) steady[i] = row(2000 / 120)
  assert.deepEqual(summarize({ rows: steady }).rhythms.map(({ hz }) => hz), [120])
})

test("the difference of two pictures counts pixels and finds the one square that is wrong", () => {
  const wide = 100, picture = new Uint8Array(4 * wide * 100).fill(100), other = picture.slice(), set = (x, y, ...rgb) => other.set(rgb, 4 * (y * wide + x))
  assert.deepEqual(difference(picture, other, wide), { mean: 0, worst: 0, off: 0, square: 0, same: true })
  set(50, 50, 109, 109, 109)
  other[4 * 600 + 3] = 0 // alpha never shows
  const one = difference(picture, other, wide)
  assert.deepEqual([one.off, one.worst, one.same], [0.0001, 9, true])
  for (let i = 0; i < 10; i++) set(9 * i, 7, 91, 100, 100)
  assert.equal(difference(picture, other, wide).same, false, "eleven of ten thousand")

  // A thing of 5 x 5 is a 400th of this picture and much less of a screen.
  const large = new Uint8Array(4 * 1000 * 400).fill(100), missing = large.slice()
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) missing.set([160, 160, 160], 4 * ((203 + y) * 1000 + 995 + x))
  const found = difference(large, missing, 1000)
  assert.ok(found.off < 0.001 && found.mean < 1 && found.square > 3 && !found.same)
  const dim = picture.map((value, i) => i % 4 === 3 ? value : value - 2)
  assert.equal(difference(picture, dim, wide).same, false, "a picture that is off by two everywhere is another one")
  assert.throws(() => difference(picture, picture.slice(4), wide), /different sizes/)
})
