// node tests/games/fingers.mjs [--browser] [--portable]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/pixels/build.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/fingers-"))
const load = file => import(pathToFileURL(join(dir, file)))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8" }))
const words = (...data) => new Uint32Array(data)
const point = (id, x, y, phase = 0) => id << 24 | y << 12 | x | phase << 28
const list = (...points) => words(2, points.length, ...points)

async function check() {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib",
    "tools/shade", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/quads", "platform/course"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/pinch", join(dir, "examples/pinch"), { recursive: true })
  const config = join(dir, "examples/pinch/export.json"), raw = JSON.parse(readFileSync(config))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const build = await load("tools/pixels/build.mjs")
  function project(change) {
    writeFileSync(config, JSON.stringify({ ...raw, ...change }))
    return readGame("pinch")
  }
  for (const fingers of [0, 11, 1.5, "2", null]) assert.throws(() => project({ fingers }), /fingers/)
  assert.throws(() => project({ words: 2, screen: undefined, reader: undefined }), /typed world for fingers/)
  assert.equal(project({ fingers: 10 }).history, 54)
  const fixed = project({ renderer: "pixels", screen: undefined, reader: undefined })
  const online = project({ messages: { words: 1, queue: 1 } })
  const game = project({})
  assert.equal(game.history, 46)
  const world = await machine(game), { Tape, openTape, worldHash } = world.codec
  const a = point(0, 100, 100), b = point(1, 200, 100), down = point(0, 90, 100, 1)
  const phone = words(1, 6, 390, 844, 0, 0, 0, 0)
  const tape = new Tape(7, 0)
  world.reset(7, 0, 1, phone)
  function tick(batch) {
    world.tick(0, 0, 0, batch)
    tape.append(0, 0, 0, batch)
  }
  tick(words(...list(a, b), ...phone))
  assert.equal(world.s[15], 0)
  tick()
  tick(list(down, point(1, 240, 100, 1)))
  assert.equal(world.s[11], 150)
  tick(list(down, point(1, 240, 100, 2)))
  tick(list(point(0, 90, 160, 2)))
  tick(list(a))
  tick(list(point(0, 100, 100, 2)))
  assert.deepEqual(world.observe(), { spread: 150, taps: 1, drag: 110, calls: 6 })
  assert.equal(world.s[15], 6)
  const bytes = tape.encode(world.s), hash = worldHash(world.s)
  assert.equal(replay(world, openTape(bytes)).hash, hash)
  const server = await machine(online)
  assert.throws(() => server.reset(1, 0, 1, list(a)), /refused/)
  server.reset(1)
  function refused(batch) {
    const before = server.s.slice(), output = server.output.slice()
    assert.throws(() => server.tick(0, 0, 0, words(16, 1, 42, ...batch)), /refused/)
    assert.deepEqual(server.s, before)
    assert.deepEqual(server.output, output)
  }
  for (const bad of [list(), list(a, b, 0), list(a, a), list(point(2, 10, 10)), list(point(0, 640, 1)),
    list(point(0, 1, 360)), list(down), list(a | 1 << 30), words(...list(a), ...list(b)),
    words(...list(point(0, 390, 100)), ...phone)]) refused(bad)
  server.tick(0, 0, 0, list(a, b))
  for (const bad of [list(a, b), list(down), list(down, down), phone]) refused(bad)
  server.tick(0, 0, 0, words(16, 1, 42, ...list(down, point(1, 200, 100, 3))))
  assert.deepEqual([server.s[10], server.s[14]], [1, 1])
  const pixels = await machine(fixed)
  pixels.reset(1)
  pixels.tick(0, 0, 0, list(a))
  assert.throws(() => pixels.tick(0, 0, 0, list(point(0, 640, 50, 1))), /refused/)
  assert.equal(pixels.s[8], 1)
  const steps = [{ fingers: [[0, 100, 500], [1, 200, 500]], ticks: 2 },
    { fingers: [[1, 300, 500], [0, 50, 500]] }, {}, { fingers: [[0, 50, 500]] }, { fingers: [] }]
  writeFileSync(join(dir, "steps"), JSON.stringify(steps.map(step => ({ ...step, keys: "none" }))))
  const result = cli("playtest", "pinch", "--screen", "390x844", "--inputs", "steps", "--save", "run")
  assert.deepEqual(result.metrics, { spread: 250, taps: 0, drag: 150, calls: 4 })
  assert.equal(cli("replay", "pinch", "run").hash, result.hash)
  assert.equal(openTape(readFileSync(join(dir, "run"))).at(1)[3], undefined)
  console.log("Finger settings, pinch, swipe, tap, fixed pixels, screen, adapter, refusals, script and replay passed")
}
try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }
