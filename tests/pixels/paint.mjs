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

function particleFrame(player, policy) {
  player.reset(1)
  for (let t = 0; t < 120; t++) player.tick(player.agent(policy))
  const hash = player.codec.worldHash(player.s)
  const words = player.frame(128).slice()
  assert.equal(player.codec.worldHash(player.s), hash)
  return words
}

test("the particle benchmark culls behind an opaque gate and keeps every glow behind the veil", async () => {
  const game = readGame("particles"), world = await machine(game, true)
  const [covered, veil, open, tiny, overload, panels, joined] = [0, 1, 2, 3, 4, 5, 6].map(policy => particleFrame(world, policy))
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
  assert.equal(joined[32], overload[32] + 5)
  assert.equal(cuts(joined), cuts(overload))
  assert.equal(glows(joined), glows(overload))
  assert.ok(panels[32] > overload[32] && panels[32] < 3500)
  assert.ok(cuts(panels) > 2000)
  // Assemble an independent unculled reference. Draw a translucent gate so
  // the world must submit every glow, then restore its opacity on the copy.
  const file = "benchmarks/particles/src/particles.blood"
  const source = readFileSync(join(root, file), "utf8").replaceAll("0x112330ff", "0x112330fe")
  const loose = await machine({ ...game, edits: new Map([[file, source]]) }, true)
  const unculled = (policy, walls) => {
    const list = particleFrame(loose, policy)
    let restored = 0
    for (let i = 40; i < 40 + list[32] * 8; i += 8) {
      if (list[i + 7] === 0 && list[i + 5] === 0x112330fe) { list[i + 5] = 0x112330ff; restored++ }
    }
    assert.equal(restored, walls)
    assert.equal(cuts(list), 0)
    return list
  }
  const allPanels = unculled(5, 4), allJoined = unculled(6, 6)
  assert.ok(allPanels[32] > panels[32] && allJoined[32] > joined[32])
  const draw = await quadCamera(game)
  for (const [w, h] of [[320, 180], [517, 291]]) {
    const original = Buffer.from(draw(overload, w, h))
    assert.ok(original.equals(draw(joined, w, h)))
    assert.ok(original.equals(draw(allJoined, w, h)))
    const staggered = Buffer.from(draw(panels, w, h))
    assert.ok(!original.equals(staggered))
    assert.ok(staggered.equals(draw(allPanels, w, h)))
  }
})

test("offset shutters hide a full stream and keep the light in a one-pixel gap", async () => {
  const game = readGame("particles"), draw = await quadCamera(game)
  const file = "benchmarks/particles/src/particles.blood", source = readFileSync(file, "utf8")
  const doors = readFileSync("benchmarks/particles/shutters.blood.in", "utf8")
  const build = body => {
    const start = source.indexOf("    fn draw("), end = source.indexOf("    fn keep(")
    assert.ok(start >= 0 && end > start)
    const code = source.slice(0, start) + body + "\n" + source.slice(end)
    return machine({ ...game, edits: new Map([[file, code]]) }, true)
  }
  const world = await build(doors)
  // Keep both panels translucent until the session finishes the list. Restore their opacity
  // before drawing so the reference shades every particle in the original order.
  const loose = await build(doors.replace("0x112330ff", "0x112330fe").replace("0x284367ff", "0x284367fe"))
  for (const [policy, closed] of [[5, true], [6, false], [4, false]]) {
    const list = particleFrame(world, policy), all = particleFrame(loose, policy)
    assert.ok(all[32] > 5000)
    const wall = 40 + 8 * (all[32] - 4)
    assert.equal(all[wall + 5], 0x112330fe)
    assert.equal(all[wall + 13], 0x284367fe)
    all[wall + 5]++
    all[wall + 13]++
    // The background, two shutters and two foreground effects survive a complete cover.
    if (closed) assert.equal(list[32], 5)
    else assert.ok(list[32] > 5)
    const pixels = Buffer.from(draw(list, 640, 360))
    assert.ok(pixels.equals(draw(all, 640, 360)), "policy " + policy + " changed a visible pixel")
    all.copyWithin(48, wall, wall + 32)
    all[32] = 5
    assert.equal(pixels.equals(draw(all, 640, 360)), closed)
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
