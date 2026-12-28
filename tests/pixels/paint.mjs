// node --test tests/pixels/paint.mjs
// How often a list paints its own screen, and a game whose clock stands still.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { readGame } from "../../tools/export/project.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { quadCamera } from "../../tools/pixels/camera.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { explain, painted, survey } from "../../tools/pixels/paint.mjs"

process.chdir(root)
/** A quad of `kind` around x and y, in pixels of the stage. */
const quad = (kind, x, y, w, h, { turn = 0, box = 0 } = {}) => {
  const wide = w * 128, high = h * 128
  return [x * 256 & 0xffffff | wide >>> 16 << 24, y * 256 & 0xffffff | high >>> 16 << 24, wide & 65535 | (high & 65535) << 16, 0, 0, 0, box << 24, turn << 16 | kind].map(n => n >>> 0)
}
function list(quads, boxes = []) {
  const head = new Array(40).fill(0)
  Object.assign(head, { 0: 5, 32: quads.length, 36: 200, 37: 100, 38: boxes.length })
  return Uint32Array.from([...head, ...quads.flat(), ...boxes.flat().map(n => n * 256)])
}

test("each kind and each material counts by itself, as far as it is on the screen", () => {
  const sums = painted(list([quad(0, 100, 50, 200, 100), quad(1, 0, 0, 100, 100), quad(1, 100, 50, 20, 10), quad(6, -50, 50, 20, 20), quad(131, 100, 50, 1000, 1000)]))
  assert.deepEqual([...sums], [["solids", 1], ["sprites", 0.125 + 0.01], ["letters", 0], ["material 3", 1]])
})
test("a clip box cuts, and what is turned counts whole", () => {
  const sums = painted(list([quad(1, 100, 50, 200, 100, { box: 2 }), quad(3, 100, 50, 40, 50, { turn: 8192 })], [[0, 0, 1, 1], [50, 25, 100, 75]]))
  assert.deepEqual([...sums], [["sprites", 0.125], ["glows", 0.1]])
})

test("the particle benchmark culls behind an opaque gate and keeps every glow behind the veil", async () => {
  const game = readGame("particles"), world = await machine(game, true)
  const sample = policy => {
    world.reset(1)
    for (let t = 0; t < 120; t++) world.tick(world.agent(policy))
    const hash = world.codec.worldHash(world.s)
    const words = world.frame(128).slice()
    assert.equal(world.codec.worldHash(world.s), hash)
    return words
  }
  const [covered, veil, open, tiny, overload, panels, joined] = [0, 1, 2, 3, 4, 5, 6].map(sample)
  assert.ok(open[32] > 2000 && covered[32] < open[32] / 2)
  assert.equal(veil[32], open[32] + 2)
  const end = 40 + open[32] * 8
  assert.deepEqual(veil.subarray(40, end), open.subarray(40, end))
  assert.equal(veil[end + 5] & 255, 254)
  const cuts = words => {
    let total = 0
    for (let i = 40; i < 40 + 8 * words[32]; i += 8) {
      if ((words[i + 7] & 255) !== 3 || !words[i + 3]) continue
      assert.notEqual((words[i + 3] & 65535) === 0, (words[i + 3] >>> 16) === 0)
      total++
    }
    return total
  }
  assert.equal(cuts(veil) + cuts(open) + cuts(tiny), 0)
  assert.ok(cuts(covered) > 0 && cuts(overload) > 0)
  const glows = words => painted(words).get("glows")
  assert.ok(glows(covered) > 0 && glows(covered) < glows(open) / 2)
  assert.ok(glows(tiny) > 0 && glows(tiny) < 1 && glows(overload) > 30)
  // Six overlapping pieces make the same opaque gate. Four separated ones
  // leave gaps through which we must still see the stream.
  const draw = await quadCamera(game)
  for (const [w, h] of [[320, 180], [517, 291]]) {
    const original = Buffer.from(draw(overload, w, h))
    assert.ok(original.equals(draw(joined, w, h)))
    assert.ok(!original.equals(draw(panels, w, h)))
  }
})

test("a timing survey rejects a readable tape with a different final world", async () => {
  const game = readGame("particles"), world = await machine(game)
  world.reset(1)
  const tape = new world.codec.Tape(1, 0)
  for (let i = 0; i < 360; i++) tape.append(8, 0, 0)
  await assert.rejects(survey(game, tape.encode(world.s)), /Replay diverged/)
})

test("a clock that stands still is named, and one that runs is not", async () => {
  const swarm = readGame("swarm"), file = "benchmarks/swarm/src/swarm.blood", source = readFileSync(join(root, file), "utf8")
  const still = { ...swarm, edits: new Map([[file, source.replace("clock: w.tick", "clock: 0")]]) }
  assert.ok(source.includes("clock: w.tick"))
  const [good, bad] = [await survey(swarm), await survey(still)]
  assert.ok(good.jumps < 0.1 && bad.jumps > 0.9) // the first tick of all begins a scene
  assert.doesNotMatch(explain(good), /clock/)
  assert.match(explain(bad), /clock that does not grow/)
  assert.ok(good.times > 1 && good.parts[0][0] === "sprites")
  assert.equal(await survey(readGame("foxfire")), null)
})
