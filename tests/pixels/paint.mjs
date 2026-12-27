// node --test tests/pixels/paint.mjs
// How often a list paints its own screen, and a game whose clock stands still.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { readGame } from "../../tools/export/project.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { quadShader } from "../../tools/pixels/packet-art.mjs"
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
test("a game without outlines hears that it pays for them, and one that left them out cannot draw one", async () => {
  const swarm = readGame("swarm"), file = "benchmarks/swarm/src/swarm.blood", source = readFileSync(join(root, file), "utf8"), loop = "        for i in 0..BIRDS {\n            let b = w.birds[i]\n            let was = before"
  assert.equal(source.split(loop).length, 2)
  const lined = { edits: new Map([[file, source.replace(loop, "        c.sprite(rend.area(0, 0, 512, 512), rend.Rect { x: 8, y: 8, w: 32, h: 32 }, 0xffffffff, 0, 500)\n" + loop)]]) }
  const plain = { presentation: { ...swarm.presentation, outlines: false } }
  assert.match(explain(await survey(swarm)), /"outlines": false/)
  assert.doesNotMatch(explain(await survey({ ...swarm, ...lined })), /outlines/)
  assert.doesNotMatch(explain(await survey({ ...swarm, ...plain })), /outlines/)
  await assert.rejects(survey({ ...swarm, ...plain, ...lined }), /Take outlines out of presentation/)
  assert.doesNotMatch(quadShader(readFileSync(join(root, "engine/shaders/quads.frag"), "utf8"), 14, false, false), /near\(/)
})
