// node tests/games/wheel.mjs [--browser] [--portable]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { portable } from "./portable-replay.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { wheelMessage } from "../../tools/pixels/wheel.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/wheel-"))
const load = file => import(pathToFileURL(join(dir, file)))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8" }))
const words = (...data) => new Uint32Array(data)
const phone = words(1, 6, 390, 844, 0, 0, 0, 0)
const place = 80 | 500 << 12, pinch = 1 << 24

async function check() {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib",
    "tools/shade", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/quads", "platform/course"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/scroll", join(dir, "examples/scroll"), { recursive: true })
  const config = join(dir, "examples/scroll/export.json"), raw = JSON.parse(readFileSync(config))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const build = await load("tools/pixels/build.mjs")
  function project(change) {
    writeFileSync(config, JSON.stringify({ ...raw, ...change }))
    return readGame("scroll")
  }
  for (const wheel of [1, "true", null]) assert.throws(() => project({ wheel }), /wheel/)
  assert.throws(() => project({ words: 2, screen: undefined }), /typed world for wheel/)
  const off = project({ wheel: undefined, screen: undefined })
  const fixed = project({ renderer: "pixels", screen: undefined })
  const screen = project({})
  const game = project({ messages: { words: 1, queue: 1 } })
  assert.equal(off.history, 32)
  assert.equal(fixed.history, 40)
  assert.equal(game.history, 52)
  const turn = { x: 80, y: 500, across: -3, down: 20, pinch: false }
  assert.throws(() => wheelMessage(off, turn), /export.json/)
  for (const change of [{ x: -1 }, { x: 640 }, { y: 360 }, { across: 0, down: 0 }, { across: -32768 },
    { down: 32768 }, { down: 0.5 }, { pinch: 1 }, { another: true }]) {
    assert.throws(() => wheelMessage(game, { ...turn, y: 10, ...change }), /32767/)
  }
  const world = await machine(game), { Tape, openTape, worldHash } = world.codec
  const both = words(5, 4, place, 0x0014fffd, place | pinch, 0xfff90000)
  assert.throws(() => world.reset(7, 0, 1, both), /refused/)
  world.reset(7, 0, 1, phone)
  const tape = new Tape(7, 0)
  const batch = words(...both, ...phone)
  world.tick(0, 0, 0, batch)
  assert.deepEqual(world.s, words(1, 0, 1, 1, 0, 80, 500, -3, 20, 20, 7))
  tape.append(0, 0, 0, batch)
  const bytes = tape.encode(world.s)
  const before = world.s.slice()
  assert.equal(replay(world, openTape(bytes)).hash, worldHash(before))
  for (const bad of [[5, 0], [5, 1, 0], [5, 3, 0, 1, 0], [5, 2, 390, 1], [5, 2, 844 << 12, 1],
    [5, 2, 2 << 24, 1], [5, 2, 0, 0], [5, 2, 0, 32768], [5, 2, 0, 0x80000000],
    [5, 4, 0, 1, 0, 1], [5, 4, pinch, 1, 0, 1], [5, 4, 0, 1, pinch, 0], [5, 2, 0, 1, 5, 2, pinch, 1]]) {
    assert.throws(() => world.tick(0, 0, 0, words(16, 0, ...bad)), /refused/)
    assert.deepEqual(world.s, before)
  }
  // A correct checksum does not make a malformed turn playable.
  const bad = new Tape(7, 0)
  bad.append(0, 0, 0, words(5, 2, 0, 32768))
  assert.throws(() => replay(world, openTape(bad.encode(before))), /refused/)
  assert.throws(() => tape.append(0, 0, 0, words(5, 5, 0, 1, 2, 3, 4)), /too long/)
  const pixels = await machine(fixed)
  pixels.reset(1)
  pixels.tick(0, 0, 0, words(5, 2, 0, 0x80017fff))
  assert.deepEqual(pixels.s.slice(7, 10), words(32767, -32767, 0))
  const steps = [{ keys: "none", wheel: turn, ticks: 3 }, { keys: "none", wheel: { ...turn, pinch: true } }]
  writeFileSync(join(dir, "steps"), JSON.stringify(steps))
  const run = cli("playtest", "scroll", "--screen", "390x844", "--inputs", "steps", "--save", "run")
  assert.deepEqual(run.metrics, { scroll: 20, calls: 1, pinches: 1 })
  assert.equal(cli("replay", "scroll", "run").hash, run.hash)
  console.log("Wheel settings, both turns, bounds, fixed pixels, screen, adapter, script and replay passed")
  if (process.argv.includes("--portable")) await portable(dir, build, screen, bytes)
  if (process.argv.includes("--browser")) {
    const require = createRequire(import.meta.url)
    const browsers = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
    for (const name of ["chromium", "webkit"]) {
      const browser = await browsers[name].launch()
      try { await play(browser, build.web, fixed, game, world, replay) } finally { await browser.close() }
      console.log(name, "wheel passed")
    }
  }
}
try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

async function play(browser, web, fixed, game, world, replay) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.addInitScript(() => {
    let frame, now = 0
    window.requestAnimationFrame = fn => { frame = fn; return 1 }
    window.advance = n => { while (n-- > 0) frame(now += 16.67) }
  })
  const advance = async (ticks = 1) => words(...await page.evaluate(n => {
    advance(n)
    if (!failure.hidden) throw Error(failure.textContent)
    return Array.from(rendTest.snapshot())
  }, ticks))
  async function open(project, tape) {
    await page.goto(pathToFileURL(await web(project, { tape })).href + "?test&seed=7")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    await advance()
  }
  const move = (dx, dy, mode = 0, pinch = false, x = 200) => page.evaluate(([deltaX, deltaY, deltaMode, ctrlKey, clientX]) => {
    const event = new WheelEvent("wheel", { clientX, clientY: 100, deltaMode, deltaX, deltaY, ctrlKey, cancelable: true })
    return !game.dispatchEvent(event)
  }, [dx, dy, mode, pinch, x])
  await open(fixed)
  await move(0, 100)
  assert.equal((await advance())[0], 0)
  await move(0, 100)
  await page.keyboard.press("Space")
  assert.equal((await advance())[2], 0)
  assert(await move(-1, 1))
  assert.equal((await advance())[2], 0)
  assert(await move(0, -8, 0, true))
  assert(await move(-1, 1))
  assert(await move(-2, 3, 1, false, 240))
  assert.deepEqual(await advance(), words(3, 0, 1, 1, 2, 120, 50, -17, 25, 25, 4))
  await move(-1, 1, 2)
  assert.deepEqual((await advance()).slice(7, 10), words(-640, 360, 385))
  await move(-200000, 200000)
  assert.deepEqual((await advance()).slice(7, 9), words(-32767, 32767))
  assert.equal((await advance())[2], 3)
  await move(0, 5)
  await page.keyboard.press("Escape")
  await move(0, 4)
  assert.equal((await advance())[2], 3)
  assert(await page.evaluate(() => rendTest.waiting()))
  await page.keyboard.press("Space")
  assert.equal((await advance())[2], 3)
  await move(0, 1)
  assert.equal((await advance())[2], 3)
  const hidden = value => page.evaluate(value => {
    Object.defineProperty(document, "hidden", { configurable: true, value })
    document.dispatchEvent(new Event("visibilitychange"))
  }, value)
  await hidden(true)
  await move(0, 100)
  await hidden(false)
  await page.keyboard.press("Space")
  assert.equal((await advance(3))[2], 3)

  await open(game)
  await page.keyboard.press("Space")
  await advance()
  await move(1, 2)
  await move(0, -8, 0, true)
  await move(1, 2, 0, false, 1100)
  const state = await advance(2)
  assert.deepEqual(state.slice(2), words(1, 1, 1, 1100, 100, 2, 4, 4, 8))
  const download = page.waitForEvent("download")
  await page.keyboard.press("KeyV")
  const bytes = readFileSync(await (await download).path()), tape = world.codec.openTape(bytes)
  assert.deepEqual(tape.at(1)[3], words(5, 4, 1100 | 100 << 12, 0x40002, 200 | 100 << 12 | pinch, -8 << 16))
  replay(world, tape)
  assert.deepEqual(world.s, state)
  await open(game, bytes)
  await move(0, 10)
  assert.deepEqual(await advance(tape.length), state)

  // A turn belongs to the last picture, even when a smaller stage is ready.
  await page.keyboard.press("Space")
  await advance()
  await page.setViewportSize({ width: 640, height: 360 })
  await page.waitForTimeout(240)
  await move(1, 1, 0, false, 550)
  const size = () => page.evaluate(() => Array.from(rendTest.packets().slice(36, 38)))
  assert.deepEqual((await advance()).slice(5, 9), words(550, 100, 1, 1))
  assert.deepEqual(await size(), [1280, 720])
  await advance(2)
  assert.deepEqual(await size(), [640, 360])
}
