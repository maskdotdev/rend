// node --test tests/pixels/pace.mjs
// The counting of ./rend pace, on rows whose answer is known. A browser measures nothing here.
import assert from "node:assert/strict"
import { test } from "node:test"
import { explain, stopwatch, summarize } from "../../tools/pixels/pace.mjs"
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

test("a steady slowdown cannot lower the fixed target of a 120 Hz screen", () => {
  const rows = beats(300, 1000 / 30), refresh = 120
  const result = summarize({ rows, refresh })
  assert.deepEqual([result.late, result.lateAt60, result.lateAtMax], [0, 300, 900])
  assert.match(explain({ on: "mac", gpu: "test", size: [640, 360], refresh, ...result }), /900 at the 120 Hz screen maximum/)
  for (const value of [undefined, 0, -1, Infinity, "120"]) {
    assert.equal(summarize({ rows, refresh: value }).lateAtMax, undefined)
  }
})

test("the Mac separates time lost to the list and the display across retries", () => {
  const rows = [[...row(25), 12, 4, 6, 1, 1, 1], [...row(8), 2, 0, 2, 0, 0, 0]]
  const result = summarize({ rows })
  assert.equal(result.waiting.mean, 7)
  assert.equal(result.waiting.most, 12)
  assert.equal(result.stalls.list.mean, 2)
  assert.equal(result.stalls.drawable.mean, 5)
  assert.equal(result.stalls.longest, 6)
  assert.deepEqual([result.stalls.listMisses, result.stalls.drawableMisses, result.stalls.unusedLists], [1, 1, 1])
  assert.equal(result.work.mean, 3.5)
  const old = summarize({ rows: rows.map(r => r.slice(0, 6)) })
  assert.equal(old.waiting.mean, 7)
  assert.equal(old.stalls, undefined)
  assert.equal(summarize({ rows: beats(12, 8) }).stalls, undefined)
})

test("reported presentation gaps include dropped images and leave pending callbacks unknown", () => {
  const rows = beats(7, 8)
  // Each pair is a submission and its Metal presentation time. A pending middle receipt breaks the series.
  const receipts = [[0, 9], [8, -1], [17, 26], [25, null], [34, 60], [42, 68], [50, null]]
  const r = summarize({ rows, receipts, refresh: 120 })
  assert.equal(r.lateAtMax, 0)
  assert.deepEqual([r.presented.count, r.presented.dropped, r.presented.pending], [4, 1, 2])
  assert.deepEqual([r.presented.intervals, r.presented.longest, r.presented.lateAtMax, r.presented.lateAt60], [2, 17, 1, 0])
  assert.equal(r.presented.latency.mean, 17.5)
  const empty = summarize({ rows, receipts: rows.map(() => [0, null]) })
  assert.equal(empty.presented.latency, null)
  assert.equal(empty.presented.longest, null)
  assert.equal(empty.presented.lateAt60, null)
  assert.equal(summarize({ rows }).presented, undefined)
})

test("refresh to presentation includes the time before submission, even for a deferred frame", () => {
  const rows = beats(5, 8)
  const receipts = [[0, 8, -2], [8, -1, 6], [16, 24, 9], [24, null, 22], [32, 40, 31]]
  const run = summarize({ rows, receipts, refresh: 120 })
  assert.equal(run.presented.latency.mean, 8)
  assert.deepEqual(run.presented.fromRefresh, { mean: 34 / 3, p50: 10, p95: 15, p99: 15, most: 15 })
  assert.deepEqual([run.presented.count, run.presented.dropped, run.presented.pending], [3, 1, 1])
  // An earlier recording, or an incomplete clock, cannot establish the full interval.
  for (const start of [undefined, null, 17, NaN]) {
    receipts[2][2] = start
    assert.equal(summarize({ rows, receipts }).presented.fromRefresh, undefined)
  }
})

test("the Mac records changes to its surface limit, including a return to three", () => {
  const rows = beats(10, 1000 / 120)
  const report = surfaceChanges => summarize({ rows, surfaceChanges })
  const mixed = report([[0, 3], [5, 2], [7, 3]])
  assert.equal(mixed.allowedThree, 8)
  assert.equal(report([[0, 3]]).allowedThree, 10)
  assert.equal(report([[0, 2]]).allowedThree, 0)
  assert.equal(report().allowedThree, undefined)
  for (const bad of [[], [[1, 2]], [[0, 1]], [[0, 2], [0, 3]], [[0, 2], [10, 3]], [[0, 3], [1, 3]]])
    assert.throws(() => report(bad), /surface limit/)
  const details = explain({ on: "mac", gpu: "test", size: [640, 360], ...mixed })
  assert.match(details, /three surfaces on 8 of 10 submissions.*2 changes/)
})

test("the Mac report distinguishes using a panel mask from just drawing a crowded picture", () => {
  const timing = summarize({ rows: beats(6, 1000 / 60) })
  const report = mask => explain({ on: "mac", gpu: "test", size: [640, 360], ...timing, mask })
  assert.match(report({ pictures: 4, panels: 18 }), /Metal used the mask on 4 of 6 submissions with 18 opaque panels/)
  assert.match(report({ pictures: 0, panels: 0 }), /Metal used the mask on 0 of 6 submissions with 0 opaque panels/)
  assert.doesNotMatch(report(), /Metal used the mask on/)
})

test("two late resources can recover the same picture without missing its refresh", () => {
  const rows = [[...row(8.333), 0.002, 0.001, 0.001, 1, 1, 0, 1], [...row(8.333), 0, 0, 0, 0, 0, 0, 0]]
  const result = summarize({ rows, refresh: 120 })
  assert.equal(result.stalls.resumed, 1)
  assert.equal(result.stalls.listMisses + result.stalls.drawableMisses, 2)
  assert.equal(result.lateAtMax, 0)
  const report = explain({ on: "mac", gpu: "test", size: [1920, 1080], refresh: 120, footprint: 512, peak: 1024, ...result })
  assert.match(report, /1 resumed in the same refresh/)
  assert.equal(summarize({ rows: rows.map(r => r.slice(0, 11)) }).stalls.resumed, undefined)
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

test("the report has the middle, the late end and each end of a long run", () => {
  const rows = beats(1000, 1000 / 60)
  for (let i = 0; i < 60; i++) rows[i * 16] = row(2000 / 60)
  rows[500] = row(150)
  const found = summarize({ rows })
  assert.ok(Math.abs(found.typical - 1000 / 60) < 0.2 && Math.abs(found.p95 - 2000 / 60) < 1e-9)
  assert.deepEqual([found.over100, found.resources, found.response], [1, undefined, undefined])
  // A sample a second: time, processor time, bytes, millijoules and thermal state. The second half works twice as hard.
  const samples = Array.from({ length: 1201 }, (_, i) => [i * 1000, i * 100 + Math.max(0, i - 600) * 100, 1e6 + i, i * 50, i > 1100 ? 1 : 0])
  const { all, first, last } = summarize({ rows, samples }).resources
  assert.deepEqual([first.processorPercent, last.processorPercent, all.processorPercent], [10, 20, 15])
  assert.deepEqual([first.thermal, last.thermal, first.milliwatts], ["nominal", "fair", 50])
  assert.deepEqual([first.memory, last.memory], [1000120, 1001200])
  assert.equal(summarize({ rows, samples: samples.slice(0, 60) }).resources.last, undefined, "a minute has no first and last two minutes")
  const quick = summarize({ rows, receipts: [[0, 10], [16, 26], [33, 43]] })
  assert.ok(quick.response.estimate && Math.abs(quick.response.mean - 10 - 1000 / 120) < 1e-9)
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

test("a measurement from a device belongs to one package and never makes a simulator real", () => {
  const id = "ab".repeat(16), content = "cd".repeat(32), sha256 = "ef".repeat(32)
  const receipts = { [id]: { target: "android", content, sha256, pace: { id, seconds: 10 } } }
  const find = asked => receipts[asked] ?? assert.fail("unknown package")
  const good = { format: "rend.stopwatch.1", id, content, gpu: "Mali", model: "Maker Phone", os: "Android 11", simulated: false, hidden: false, size: [1600, 720], refresh: 60, cores: 8, ticks: 600,
    startup: { firstPicture: 700, clock: "start" }, rows: Array.from({ length: 601 }, () => [1000 / 60, 1, 2, 3, 40, 9]), samples: [[0, 5, 1e7, null, null], [1000, 105, 3e7, null, 1], [2000, 205, 2e7, null, 0]] }
  const read = (change, options = { hardware: "physical", power: "battery" }, text = JSON.stringify({ ...good, ...change })) => stopwatch(text, find, options)
  const found = read({})
  assert.deepEqual([found.target, found.build, found.host.model, found.host.physical, found.power.source, found.footprint, found.peak], ["android", sha256, "Maker Phone", true, "battery", 2e7, 3e7])
  const all = summarize({ ...found, card: [] })
  assert.deepEqual([all.lateAt60, all.work.mean, all.waiting.mean, all.resources.all.milliwatts], [0, 6, 9, null])
  assert.doesNotMatch(explain({ on: "android", ...found, ...all }), /NaN|null|undefined/)
  assert.equal(read({ simulated: true }, { hardware: "simulator" }).host.physical, false)
  assert.deepEqual([found.loads, read({ loads: [2.5, 56] }).loads], [[], [2.5, 56]])
  assert.throws(() => read({ loads: [2, null] }), /incomplete/)
  assert.throws(() => read({ loads: null }), /incomplete/)
  assert.equal(read({ model: "" }, { hardware: "physical", device: "Bench 3" }).host.model, "Bench 3")

  assert.throws(() => read({ simulated: true }), /emulator or a simulator/)
  assert.throws(() => read({}, {}), /--hardware/)
  assert.throws(() => read({ content: "00".repeat(32) }), /different content/)
  assert.throws(() => read({ id: "00".repeat(16) }), /unknown package/)
  assert.throws(() => read({ rows: good.rows.slice(0, 300) }), /lasted 5.0 of 10 seconds/)
  assert.throws(() => read({ rows: good.rows.map(([gap, ...rest], i) => [i ? gap : null, ...rest]) }), /incomplete/)
  assert.throws(() => read({ ticks: undefined }), /incomplete/)
  assert.throws(() => read({ format: "rend.pace.1" }), /no measurement/)
  assert.throws(() => read({}, { hardware: "physical" }, JSON.stringify(good).slice(0, -20)), /cut off/)
})
