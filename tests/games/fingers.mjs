// node tests/games/fingers.mjs [--browser] [--portable]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { portable } from "./portable-replay.mjs"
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
  const build = await load("tools/pixels/build.mjs")
  if (process.argv.includes("--browser")) await browser(build.web, game, world, replay)
  if (process.argv.includes("--portable")) await portable(dir, build, game, bytes)
}
try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

async function browser(web, game, world, replay) {
  const require = createRequire(import.meta.url)
  const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const chrome = await chromium.launch()
  try {
    const page = await chrome.newPage({ viewport: { width: 640, height: 360 }, hasTouch: true })
    await page.addInitScript(() => {
      let next, now = 0
      window.requestAnimationFrame = fn => { next = fn; return 1 }
      window.advance = n => { while (n-- > 0) next(now += 17) }
    })
    const advance = (n = 1) => page.evaluate(n => {
      advance(n)
      if (!failure.hidden) throw Error(failure.textContent)
      return rendTest.snapshot()
    }, n)
    await page.goto(pathToFileURL(await web(game)).href + "?test&seed=7")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    await advance()
    const device = await page.context().newCDPSession(page)
    const touch = (type, ...points) => device.send("Input.dispatchTouchEvent", {
      type: "touch" + type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })),
    })
    const a = [11, 150, 150], b = [22, 350, 150], c = [33, 450, 150]
    await touch("Start", a, b)
    let s = await advance()
    assert.deepEqual([s[7], s[8], s[11]], [1, 2, 200])
    await touch("Move", [11, 110, 150], [22, 390, 150])
    s = await advance(3)
    assert.deepEqual([s[7], s[11], s[12]], [2, 280, 80])
    await touch("Cancel")
    assert.equal((await advance())[10], 2)
    await page.touchscreen.tap(160, 160)
    assert.equal((await advance())[9], 0)
    assert.equal((await advance())[9], 1)
    await touch("Start", a, b, c)
    assert.equal((await advance())[8], 5)
    await touch("End", a)
    await advance()
    await touch("Move", [33, 470, 150])
    s = await advance()
    assert.deepEqual([s[8], s[19], s[23]], [5, 0, 1])
    await touch("End")
    await advance()
    const pad = await page.locator("#pad-primary").boundingBox()
    await touch("Start", [11, pad.x + pad.width / 2, pad.y + pad.height / 2], b)
    s = await advance()
    assert.deepEqual([s[8], s[13], s[16]], [6, 1, 350])
    await touch("End")
    await advance()
    await page.touchscreen.tap(32, 32)
    await page.mouse.click(200, 200)
    await page.mouse.wheel(0, 100)
    s = await advance(2)
    assert.deepEqual([s[8], s[13]], [6, 2])
    await touch("Start", a)
    await advance()
    await page.evaluate(() => window.dispatchEvent(new Event("blur")))
    await touch("Move", [11, 155, 150])
    await advance(3)
    assert(await page.evaluate(() => rendTest.waiting()))
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await page.keyboard.press("Space")
    s = await advance(2)
    assert.deepEqual([s[8], s[10]], [7, 3])
    await touch("End")
    await touch("Start", b)
    await advance()
    await page.setViewportSize({ width: 360, height: 640 })
    await page.waitForTimeout(240)
    assert.deepEqual((await advance(2)).slice(0, 2), words(640, 360))
    await touch("End")
    assert.deepEqual((await advance()).slice(0, 2), words(640, 360))
    await advance(2)
    await page.waitForTimeout(80)
    s = await advance()
    assert.deepEqual(s.slice(0, 2), words(360, 640))
    const download = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    const bytes = readFileSync(await (await download).path())
    const tape = world.codec.openTape(bytes)
    assert.equal(replay(world, tape).hash, world.codec.worldHash(s))
    assert.deepEqual(world.s, s)
    console.log("Chromium pinch, cancel, tap, limit, overlay, reader, mouse, blur, rotation and download passed")
  } finally { await chrome.close() }
}
