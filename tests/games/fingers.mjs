// node tests/games/fingers.mjs [--browser] [--portable]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { portable } from "./portable-replay.mjs"
import { trackFingers } from "../../platform/web/fingers.mjs"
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

function betweenTicks(game) {
  const fingers = trackFingers(game), history = new Uint32Array(game.history)
  fingers.bind(history.buffer, 0)
  const event = (type, pointerId, x) => fingers.point({ type: "pointer" + type, pointerId }, { x, y: 20, inside: true })
  function tick(expected, waiting = false) {
    const messages = { length: 0 }
    history[32] = 0
    fingers.queue(messages)
    assert.equal(messages.length, history[32])
    assert.deepEqual(history.slice(34, 34 + messages.length), expected)
    if (waiting) fingers.interrupt()
    else fingers.consumed(messages.length, false)
  }
  event("down", 50, 30)
  event("up", 50, 32)
  tick(list(point(0, 30, 20)))
  tick(list(point(0, 32, 20, 2)))
  tick(words())
  event("down", 60, 40)
  event("down", 70, 60)
  event("down", 80, 80)
  tick(list(point(0, 40, 20), point(1, 60, 20)))
  event("cancel", 60)
  tick(list(point(0, 40, 20, 3), point(1, 60, 20, 1)))
  event("move", 80, 100)
  tick(words())
  fingers.interrupt()
  event("down", 90, 20)
  tick(list(point(0, 20, 20), point(1, 60, 20, 3)), true)
  event("move", 90, 21)
  tick(list(point(1, 60, 20, 3)))
  assert(!fingers.busy)
}

function hour(world) {
  const tape = new world.codec.Tape(1, 0)
  const batch = list(0, 0)
  world.reset(1)
  for (let i = 0; i < 216000; i++) {
    batch[2] = point(0, i % 320, 20, i ? 1 : 0)
    batch[3] = point(1, 639 - i % 320, 20, i ? 1 : 0)
    world.tick(0, 0, 0, batch)
    assert(tape.append(0, 0, 0, batch))
  }
  const bytes = tape.encode(world.s)
  assert.equal(new Uint32Array(bytes.buffer).at(-1), 216000 * 6)
  console.log("Two moving fingers for an hour", bytes.length, "bytes including keys, header and tail length")
}

async function check() {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib",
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
  betweenTicks(game)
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
  for (const bad of [list(a, b), list(down), list(down, down), list(a | 1 << 30, point(1, 200, 100, 1)), phone]) refused(bad)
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
  hour(world)
  const build = await load("tools/pixels/build.mjs")
  if (process.argv.includes("--browser")) await browser(build.web, game, world, replay, fixed)
  if (process.argv.includes("--portable")) await portable(dir, build, game, bytes)
}
try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

async function browser(web, game, world, replay, fixed) {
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
    async function open(project, tape) {
      await page.goto(pathToFileURL(await web(project, { tape })).href + "?test&seed=7")
      await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
      await advance()
    }
    async function download() {
      const file = page.waitForEvent("download")
      await page.keyboard.press("KeyV")
      return readFileSync(await (await file).path())
    }
    await open(game)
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
    const hidden = value => page.evaluate(value => {
      Object.defineProperty(document, "hidden", { configurable: true, value })
      document.dispatchEvent(new Event("visibilitychange"))
    }, value)
    await hidden(true)
    await touch("End")
    await page.touchscreen.tap(100, 100)
    await hidden(false)
    await advance(4)
    assert(await page.evaluate(() => rendTest.waiting()), "A tap on a hidden page must not resume play")
    await page.keyboard.press("Space")
    s = await advance(3)
    assert.deepEqual([s[8], s[10]], [8, 4])
    await touch("Start", b)
    await advance()
    await page.setViewportSize({ width: 360, height: 640 })
    await page.waitForTimeout(240)
    assert.deepEqual((await advance(2)).slice(0, 2), words(640, 360))
    await touch("Move", [22, 300, 120])
    assert.deepEqual((await advance()).slice(16, 18), words(300, 120))
    await touch("End")
    assert.deepEqual((await advance()).slice(0, 2), words(640, 360))
    await advance(2)
    await page.waitForTimeout(80)
    s = await advance()
    assert.deepEqual(s.slice(0, 2), words(360, 640))
    const tape = world.codec.openTape(await download())
    assert.equal(replay(world, tape).hash, world.codec.worldHash(s))
    assert.deepEqual(world.s, s)
    // A fixed stage has no size message to bring the rest of the inbox with it.
    await page.setViewportSize({ width: 640, height: 360 })
    await open(fixed)
    await touch("Start", a, b)
    const held = await advance()
    assert.equal(held[11], 200)
    const drag = await download()
    await touch("End")
    await open(fixed, drag)
    assert.deepEqual(await advance(), held)
    await page.keyboard.press("Space")
    assert.equal((await advance(2))[10], 2)
    console.log("Chromium pinch, cancel, tap, limit, overlay, reader, mouse, blur, hidden page, rotation, download and takeover passed")
  } finally { await chrome.close() }
}
