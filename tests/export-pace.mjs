import assert from "node:assert/strict"
import { test } from "node:test"
import { pacing } from "../benchmarks/export/web.mjs"

test("frame pacing counts intervals inside the measured window and reports both ends", () => {
  const p = pacing([0, 9, 15, 25, 50, 65, 92, 111], 10, 110)
  assert.deepEqual(p, {
    count: 5, perSecond: 50, p50Ms: 15, p95Ms: 27, p99Ms: 27, maxMs: 27,
    over25: 1, over25Percent: 25, leadMs: 5, tailMs: 18, intervalsMs: [10, 25, 15, 27],
  })
})

test("a single callback or a stopped loop cannot claim smooth pacing", () => {
  for (const times of [[], [500]]) {
    const p = pacing(times, 0, 1000)
    assert.equal(p.count, times.length)
    assert.equal(p.p95Ms, null)
    assert.equal(p.over25Percent, null)
    assert.equal(p.tailMs, times.length ? 500 : null)
  }
})
