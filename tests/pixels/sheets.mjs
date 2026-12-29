// node --test tests/pixels/sheets.mjs
// Which moments a sheet shows and what it looks like. tests/pixels/agent.mjs runs the command itself.
import assert from "node:assert/strict"
import test from "node:test"
import { ahead } from "../../tools/pixels/camera.mjs"
import { closeUp, footage } from "../../tools/pixels/closeups.mjs"
import { capture, grid, layout, moments, shoot, spread, still, story, strip } from "../../tools/pixels/sheet.mjs"

const project = { name: "lamp", width: 40, height: 20, bindings: { Space: 8 } }
/** A world of one word that counts ticks, with a picture of a single color. Players blend its ticks up to 4. */
const world = () => {
  const s = new Uint32Array(1)
  return { s, get output() { return [s[0] < 9 ? 16 : 0] }, reset: seed => { s[0] = seed }, tick: keys => { s[0] += 1 + keys }, outcome: () => s[0] > 20 ? "win" : "running", observe: () => ({ sum: s[0] }), codec: { worldHash: ([sum]) => sum } }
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

test("a picture is averaged, repeated or kept, and never shifted", () => {
  // The same sums written plainly, for sizes that no whole number connects.
  for (const [w, h] of [[1027, 5], [700, 3], [320, 4], [200, 2]]) {
    const pixels = Buffer.from(Array.from({ length: w * h * 4 }, (_, i) => i * 37 + (i >> 5) & 255)), { shots, ...rest } = take([0, 1, 2, 3, 4, 5, 6, 7, 8])
    const page = layout({ ...project, width: w, height: h }, { ...rest, shots: shots.map(shot => ({ ...shot, pixels })) }), columns = 3
    const wide = (page.width - 8) / columns - 8, high = Math.max(1, Math.round(h * wide / w))
    const share = (i, at, size, count) => Math.max(0, Math.min(at + 1, (i + 1) * size / count) - Math.max(at, i * size / count)) * count / size
    let top = -1
    const expected = Buffer.from(Array.from({ length: 3 * Math.min(wide, 40) }, (_, n) => {
      const x = Math.floor(n / 3)
      let sum = 0
      for (let line = 0; line < h; line++) for (let at = 0; at < w; at++) sum += pixels[4 * (line * w + at) + n % 3] * share(0, line, h, high) * share(x, at, w, wide)
      return Math.round(sum)
    }))
    for (let y = 0; y < page.height && top < 0; y++) if (page.data.subarray(3 * (y * page.width + 8)).subarray(0, expected.length).equals(expected)) top = y
    assert.ok(top >= 0, `${w} x ${h} as ${wide} x ${high} is another picture`)
  }
})

test("a smaller picture averages what it covers", () => {
  const wide = { ...project, width: 1024, height: 4 }, pixels = Buffer.alloc(1024 * 4 * 4)
  for (let i = 0; i < pixels.length; i += 8) pixels.fill(200, i, i + 4)
  const { shots, ...rest } = take([0, 1, 2, 3, 4, 5, 6, 7, 8]), { data } = layout(wide, { ...rest, shots: shots.map(shot => ({ ...shot, pixels })) })
  assert.ok(data.includes(Buffer.alloc(300, 100)), "white and black columns become gray")
})

test("ranges, steps and single moments mix in any order and repeat nothing", () => {
  assert.deepEqual(moments("7,2-4, 0 ,3", 10), [0, 2, 3, 4, 7])
  assert.deepEqual([moments("0-10/4", 10), moments("5-5", 10), moments("9-10/3", 10)], [[0, 4, 8], [5], [9]])
  for (const [text, message] of [["", /--at must be/], ["1-", /--at must be/], ["1-2-3", /--at must be/], ["8-11", /from 0 to 10/], ["1-4/", /--at must be/],
    ["4-1", /names no moments/], ["1-4/0", /names no moments/], ["-1", /--at must be/], ["1.5", /--at must be/]]) assert.throws(() => moments(text, 10), message, text)
})

/** All shots as [tick, whole, input, blend that was asked for]. */
function shots(list, options) {
  const w = world(), play = shoot(w, tape, list, blend => Buffer.of(blend & 255, blend >> 8, 0, 0), options), found = []
  for (;;) {
    const { value, done } = play.next()
    if (done) return found
    found.push([value.tick, !!value.whole, value.input?.[0], value.pixels.readUInt16LE(0)])
  }
}

test("pictures between two ticks lead up to the tick, and only where players show them", () => {
  assert.deepEqual(shots([2, 3], { between: 4 }), [[1.25, false, undefined, 64], [1.5, false, undefined, 128], [1.75, false, undefined, 192], [2, false, 0, 256],
    [2.25, false, undefined, 64], [2.5, false, undefined, 128], [2.75, false, undefined, 192], [3, false, 0, 256]])
  // Nothing comes before the first moment, and a world that players do not blend has whole ticks.
  assert.deepEqual(shots([0, 4, 5], { between: 2 }), [[0, true, 0, 256], [3.5, false, undefined, 128], [4, false, 8, 256], [5, true, 0, 256]])
  assert.deepEqual(shots([6], { between: 2, fill: true }), [[5.5, true, undefined, 256], [6, true, 0, 256]], "a video keeps its time")
  assert.deepEqual(shots([2, 6], {}), [[2, false, 0, 256], [6, false, 0, 256]])
  assert.deepEqual(shots([0, 1], { between: 2, fill: true }), [[0, true, 0, 256], [0.5, false, undefined, 128], [1, false, 0, 256]], "a video has nothing before the start either")
})

test("close-ups keep their size, fill the sheet from the left and say how many fit", () => {
  const report = { seed: 3, inputs: 10, outcome: "win" }, picture = (tick, level, w = 100, h = 50) => ({ tick, pixels: Buffer.alloc(w * h * 4, level), input: [8, 0, 0] })
  const has = ({ data, width, height }, level, x, y, w, h) => {
    let found = 0
    for (let i = 0; i < width * height; i++) if (data[3 * i] === level) {
      found++
      assert.ok(i % width >= x && i % width < x + w && i >= y * width && i < (y + h) * width, `${level} is at ${i % width},${Math.floor(i / width)}`)
    }
    assert.equal(found, w * h, `${level} covers ${found}`)
  }
  assert.ok(grid(99, 100, 50).columns === 14 && grid(3, 100, 50).columns === 3 && grid(3, 20, 20).cell === 96 && grid(1, 2000, 50).most === 0)
  for (const rows of [1, 2]) {
    const { most } = grid(1, 100, 50, rows), full = strip(project, report, Array(most).fill(Array(rows).fill(picture(1, 200))), { width: 100, height: 50, names: rows > 1 ? ["a", "b"] : [] })
    assert.ok(full.width <= 1568 && full.height <= 3136 && full.height > 2800, `${most} moments make ${full.width} x ${full.height}`)
  }
  const one = strip(project, report, Array.from({ length: 16 }, (_, i) => [picture(i, 200 + i)]), { width: 100, height: 50 }), { tall } = grid(16, 100, 50)
  const top = one.height - 2 * tall
  has(one, 200, 8, top, 100, 50)
  has(one, 213, 8 + 13 * 108, top, 100, 50)
  has(one, 215, 116, top + tall, 100, 50)
  const two = strip(project, report, [[picture(1, 200), picture(1, 201)], [picture(2, 202), picture(2, 203)]], { width: 100, height: 50, names: ["build one", "against two"] })
  const pair = grid(2, 100, 50, 2), high = two.height - 2 * pair.tall + pair.above
  has(two, 202, 116, high, 100, 50)
  has(two, 201, 8, high + pair.tall, 100, 50)
  has(two, 203, 116, high + pair.tall, 100, 50)
  const film = still(project, [picture(1.25, 200, 75, 33), picture(1.25, 201, 75, 33)], { width: 75, height: 33, names: ["one", "two"] })
  assert.deepEqual([film.width % 2, film.height % 2, film.data.length], [0, 0, film.width * film.height * 3])
  has(film, 201, 8 + 104, 28, 75, 33)
  assert.equal(still(project, [], { width: 75, height: 33, versions: 2 }).width, film.width)
})

test("pictures on their way at once arrive in order, and the first failure ends them", async () => {
  let open = 0, most = 0
  const work = fail => async i => {
    most = Math.max(most, ++open)
    await new Promise(resolve => setTimeout(resolve, 9 - 3 * (i % 4)))
    open--
    if (fail.includes(i)) throw Error("picture " + i)
    return i
  }
  for (const count of [0, 1, 3, 11]) {
    const seen = []
    await ahead(count, work([]), i => { seen.push(i) })
    assert.deepEqual(seen, Array.from({ length: count }, (_, i) => i))
  }
  assert.deepEqual([open, most], [0, 4])
  const seen = []
  await assert.rejects(ahead(9, work([5, 6]), i => { seen.push(i) }), /picture 5/)
  assert.deepEqual(seen, [0, 1, 2, 3, 4])
  await assert.rejects(ahead(9, work([]), () => { throw Error("full") }), /full/)
  await new Promise(resolve => setTimeout(resolve, 30)) // a late failure must not end the process
})

test("options that do nothing here are refused", () => {
  const png = "a.png", mp4 = "a.MP4"
  assert.equal(closeUp({ sheet: png }), undefined)
  assert.deepEqual(closeUp({ sheet: png, crop: "1, 2,3,4" }), { video: false, between: 1, slow: 1, view: { x: 1, y: 2, w: 3, h: 4, zoom: 1 } })
  assert.deepEqual(closeUp({ sheet: mp4, slow: "4", between: "2" }), { video: true, between: 2, slow: 4 })
  for (const [options, message] of [[{ zoom: "2" }, /Add --crop/], [{ slow: "2" }, /ends in .mp4/], [{ crop: "1,2,3" }, /X,Y,WIDTH,HEIGHT/], [{ crop: "1,2,0,4" }, /crop width must be .* from 1/],
    [{ crop: "-1,2,3,4" }, /crop X must be/], [{ crop: "0,0,9,9", zoom: "9" }, /--zoom must be .* 1 to 8/], [{ between: "0" }, /--between must be/], [{ between: "9" }, /--between must be/]]) {
    assert.throws(() => closeUp({ sheet: png, ...options }), message, JSON.stringify(options))
  }
  assert.deepEqual([footage(undefined, 2, 1), footage([4, 5], 9, 8)], [[0, 1, 2], [4, 5]])
  assert.throws(() => footage([1, 3], 9, 1), /without gaps/)
  assert.throws(() => footage(undefined, 3600, 1), /up to 3600 pictures, and these are 3601/)
  assert.equal(footage(undefined, 514, 7).length, 515, "the start has no picture before it")
  assert.throws(() => footage([1, 2, 3], 9, 1201), /these are 3603/)
})
