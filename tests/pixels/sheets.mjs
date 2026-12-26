// node --test tests/pixels/sheets.mjs
// Which moments a sheet shows and what it looks like. tests/pixels/agent.mjs runs the command itself.
import assert from "node:assert/strict"
import test from "node:test"
import { capture, layout, spread, story } from "../../tools/pixels/sheet.mjs"

const project = { name: "lamp", width: 40, height: 20, bindings: { Space: 8 } }
/** A world of one word that counts ticks, with a picture of a single color. */
const world = () => {
  const s = new Uint32Array(1)
  return { s, reset: seed => { s[0] = seed }, tick: keys => { s[0] += 1 + keys }, outcome: () => s[0] > 20 ? "win" : "running", observe: () => ({ sum: s[0] }), codec: { worldHash: ([sum]) => sum } }
}
const tape = { seed: 3, profile: 0, version: 1, length: 10, finalHash: 3 + 10 + 8, at: tick => [tick === 4 ? 8 : 0, 0, 0] }
const take = moments => {
  const w = world()
  return capture(w, tape, moments, () => Buffer.alloc(40 * 20 * 4, w.s[0] * 10))
}

test("the usual moments show the whole run and then its end from closer", () => {
  assert.deepEqual(story(3600), [0, 696, 1392, 2088, 2784, 3480, 3540, 3570, 3600].map((tick, i) => i < 5 ? Math.round(i * 3480 / 5) : tick).sort((a, b) => a - b))
  assert.deepEqual([story(80).length, story(80)[0], story(80).at(-1)], [9, 0, 80])
  assert.deepEqual([story(2), story(1)], [[0, 1, 2], [0, 1]], "a short run repeats nothing")
  assert.deepEqual([spread(10, 1), spread(10, 2), spread(10, 3)], [[10], [0, 10], [0, 5, 10]])
})

test("each shot is the world just before its input, and the end has none", () => {
  const { shots, outcome, hash } = take([10, 4, 5])
  assert.deepEqual(shots.map(({ pixels, ...shot }) => [shot.tick, shot.input?.[0], shot.outcome, shot.metrics.sum, pixels[0]]),
    [[4, 8, "running", 7, 70], [5, 0, "running", 16, 160], [10, undefined, "win", 21, 210]])
  assert.deepEqual([outcome, hash], ["win", 21])
  assert.throws(() => capture(world(), { ...tape, finalHash: 1 }, [0], () => Buffer.alloc(0)), /diverged/)
})

test("a sheet holds every shot, its label and nothing outside its edges", () => {
  for (const moments of [[10], [0, 10], [0, 1, 2, 3, 4], Array.from({ length: 11 }, (_, i) => i)]) {
    const report = take(moments), { width, height, data, channels } = layout(project, report)
    assert.equal(data.length, width * height * channels)
    assert.ok(width <= 1568)
    const gray = level => { let found = 0; for (let i = 0; i < data.length; i += 3) found += Number(data[i] === level && data[i + 1] === level && data[i + 2] === level); return found }
    const sizes = report.shots.map(({ pixels }) => gray(pixels[0]))
    assert.ok(sizes[0] >= 480 * 240 && new Set(sizes).size === 1, `${moments.length} shots cover ${sizes}`)
    let ink = 0
    for (let i = 0; i < data.length; i += 3) ink += Number(data[i] === 236 && data[i + 2] === 240)
    assert.ok(ink > 1000 * moments.length ** 0.5, "there are no labels")
  }
  const wide = { ...project, width: 1200, height: 600 }, report = take([10])
  const shot = layout(wide, { ...report, shots: [{ ...report.shots[0], pixels: Buffer.alloc(1200 * 600 * 4, 90) }] })
  assert.ok(shot.width === 1216 && shot.data.includes(Buffer.alloc(3600, 90)), "one shot keeps its size")
})

test("a smaller picture averages what it covers", () => {
  const wide = { ...project, width: 1024, height: 4 }, pixels = Buffer.alloc(1024 * 4 * 4)
  for (let i = 0; i < pixels.length; i += 8) pixels.fill(200, i, i + 4)
  const { shots, ...rest } = take([0, 1, 2, 3, 4, 5, 6, 7, 8]), { data } = layout(wide, { ...rest, shots: shots.map(shot => ({ ...shot, pixels })) })
  assert.ok(data.includes(Buffer.alloc(300, 100)), "white and black columns become gray")
})
