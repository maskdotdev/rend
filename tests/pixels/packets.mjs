// node tests/pixels/packets.mjs [CHECK...]
// Plays games with a typed world in Chromium, through the same pages a player gets. Keys, fingers and a
// controller drive whole runs on a simulated clock, and the recording each page saves must be the one that the
// same inputs give in the terminal. Needs Playwright in .rend/qa. Pictures land in .rend/qa/runs.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, relative } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { web } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { dev } from "../games/dev.mjs"
import { practiceFixture } from "./practice.mjs"
import { moth, tidy, tiles } from "./moth.mjs"
import { pier, pond } from "./water.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
process.chdir(root)
const { chromium } = createRequire(import.meta.url)(createRequire(import.meta.url).resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
mkdirSync(".rend/qa/runs", { recursive: true })
const shots = mkdtempSync(join(root, ".rend/qa/runs/packets-"))
let light
const games = { driftline: () => readGame("driftline"), foxfire: () => readGame("foxfire"), moth: () => light ??= moth() }
const bots = { driftline: "pilot", foxfire: "survivor", moth: "dodger" }
const PHONE = { width: 390, height: 844 }, SIDEWAYS = { width: 844, height: 390 }

/** Opens the page with a clock of our own. Rasterizing waits for a picture, everything before it does not. */
async function open(browser, file, { size = { width: 960, height: 540 }, touch = false, query = "?seed=5&test", clock = true, motion = "no-preference", prepare } = {}) {
  const context = await browser.newContext({ viewport: size, hasTouch: touch, isMobile: touch, reducedMotion: motion, ...(touch && { deviceScaleFactor: 2 }) })
  const page = await context.newPage(), errors = []
  page.on("pageerror", error => errors.push(error.message))
  if (clock) await page.addInitScript(() => {
    let next, now = 100, looking = false
    window.requestAnimationFrame = callback => { next = callback; return 1 }
    window.cancelAnimationFrame = () => { next = null }
    const frame = ms => {
      if (!next) throw Error(document.getElementById("failure").textContent)
      next(now += ms)
    }
    window.frame = frame
    window.advance = ticks => { for (; ticks > 0; ticks--) frame(1000 / 60) }
    window.look = () => { looking = true; document.getElementById("game").dispatchEvent(new Event("contextrestored")); frame(0); looking = false }
    const { prototype } = WebGL2RenderingContext, paint = prototype.drawArraysInstanced
    prototype.drawArraysInstanced = function (...args) { if (looking) paint.apply(this, args) }
  })
  if (prepare) await page.addInitScript(prepare)
  await page.goto(pathToFileURL(file).href + query)
  await page.waitForFunction(() => window.rendTest || !document.getElementById("failure").hidden, undefined, { polling: 30 })
  const advance = ticks => page.evaluate(ticks => window.advance(ticks), ticks)
  if (clock) await advance(1)
  return { page, errors, advance,
    stats: () => page.evaluate(() => ({ ...window.rendTest.stats(), waiting: window.rendTest.waiting() })),
    world: async () => Uint32Array.from(await page.evaluate(() => Array.from(window.rendTest.snapshot()))),
    note: () => page.evaluate(() => { const note = document.getElementById("note"); return note.hidden ? "" : note.textContent }),
    async shoot(name) {
      if (clock) await page.evaluate(() => window.look())
      await page.screenshot({ path: join(shots, name + ".png") })
    },
    async save(name) {
      const download = page.waitForEvent("download", { timeout: 10000 })
      await page.keyboard.press("KeyV")
      await (await download).saveAs(join(shots, name))
      return readFileSync(join(shots, name))
    },
    async close() {
      assert.deepEqual(errors, [])
      await context.close()
    } }
}

/** What a bot would press from `begin` on, as [keys, ticks] runs. The first tick is a press, since a page waits for one. */
function plan(world, seed, policy, first) {
  const runs = []
  world.reset(seed)
  for (let tick = 0; world.outcome() === "running" && tick < 14400; tick++) {
    const keys = tick ? world.agent(policy) : first
    world.tick(keys)
    if (runs.at(-1)?.[0] === keys) runs.at(-1)[1]++
    else runs.push([keys, 1])
  }
  return runs
}

// Each way to hold a mask of keys. Every call says the complete mask.
const hands = {
  keyboard({ page }, project) {
    const codes = Object.entries(project.bindings), held = new Set()
    return async mask => {
      for (const [bit, code] of bits(project).map(bit => [bit, codes.find(([, keys]) => keys === bit)[0]])) {
        if (Boolean(mask & bit) === held.has(code)) continue
        held.has(code) ? held.delete(code) : held.add(code)
        await page.keyboard[mask & bit ? "down" : "up"](code)
      }
    }
  },
  async touch({ page }, project) {
    const client = await page.context().newCDPSession(page), places = new Map()
    for (const name of Object.keys(project.buttons)) {
      const box = await page.locator("#pad-" + name).boundingBox()
      assert.ok(box, `${project.name} has no button for ${name}`)
      places.set(project.controls[name], { x: box.x + box.width / 2, y: box.y + box.height / 2, id: places.size + 1 })
    }
    let held = 0
    return async mask => {
      const points = of => [...places].filter(([bit]) => of & bit).map(([, point]) => point)
      // Chromium takes the fingers that lift with touchEnd and the new ones with touchStart.
      if (held & ~mask) await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: points(held & ~mask) })
      if (mask & ~held) await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(mask & ~held) })
      held = mask
    }
  },
  controller({ page }, project) {
    // Buttons of the standard mapping, https://w3c.github.io/gamepad/#remapping
    const { primary, secondary, left, right } = project.controls, map = [[primary, 0], [secondary, 1], [left, 14], [right, 15]].filter(([bit]) => bit)
    return mask => page.evaluate(pressed => window.pad(pressed), map.filter(([bit]) => mask & bit).map(([, button]) => button))
  },
}
const bits = project => [1, 2, 4, 8, 16, 32].filter(bit => project.keys & bit)
const controller = () => {
  let buttons = []
  window.pad = pressed => { buttons = pressed }
  navigator.getGamepads = () => [{ connected: true, mapping: "standard", axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: buttons.includes(i) })) }]
}

/** A whole run by hand, from the first press to the words at its end. The saved file must replay in the terminal. */
async function run(browser, name, how, options = {}) {
  const project = games[name](), world = await machine(project), label = `${name}-${how}${options.label ?? ""}`
  const first = bits(project)[0], runs = plan(world, 5, project.policies.indexOf(bots[name]), first), outcome = world.outcome()
  const player = await open(browser, await web(project), { ...options, prepare: how === "controller" ? controller : undefined })
  try {
    const { advance, stats, note, page } = player
    await advance(40)
    assert.deepEqual([(await stats()).recorded, (await stats()).waiting], [0, true], "a run must wait for its player")
    assert.match(await note(), how === "touch" ? /Tap to start$/ : /Press \S+ to start$/)
    await player.shoot(label + "-start")
    const hold = await hands[how](player, project)
    let tick = 0, middle = runs.reduce((sum, [, ticks]) => sum + ticks, 0) >> 1
    for (const [keys, ticks] of runs) {
      await hold(keys)
      await advance(ticks)
      tick += ticks
      if (middle && tick >= middle) { await player.shoot(label + "-middle"); middle = 0 }
    }
    assert.equal(tick, (await stats()).recorded)
    assert.deepEqual(await player.world(), Uint32Array.from(world.s), label + " ended in another world")
    await advance(1)
    assert.match(await note(), outcome === "win" ? /^You made it/ : /^The run is over/)
    await player.shoot(label + "-end")
    const bytes = await player.save(`${label}.${project.tape.extension}`), tape = world.codec.openTape(bytes)
    assert.deepEqual([tape.seed, tape.length, tape.finalHash], [5, tick, world.codec.worldHash(world.s)])
    if (project.home.startsWith("examples/")) {
      const report = JSON.parse((await exec("./rend", ["replay", name, join(shots, `${label}.${project.tape.extension}`)])).stdout)
      assert.deepEqual([report.verified, report.outcome, report.hash], [true, outcome, tape.finalHash])
    }

    // The last press of a run cannot start another one. A later one can, and the page's seed stays.
    await hold(0)
    await hold(first)
    await advance(2)
    assert.equal((await stats()).recorded, tick)
    await hold(0)
    await advance(40)
    await hold(first)
    await advance(4)
    const again = await stats()
    assert.ok(again.recorded >= 3 && again.recorded <= 4 && !again.waiting, "a press after a moment must start another run")
    assert.equal(await note(), "")
    return `${tick} ticks, ${outcome}`
  } finally { await player.close() }
}

/** A light tap, a hit and a crowd of hits. Nothing waits for a motor. */
async function vibration(browser) {
  const project = moth(text => text.replace("if w.outcome == 2 { e.emit(HIT) }", `
        e.emit(HIT, if w.tick == 1 { 0 } else { 6 })
        if w.tick >= 3 { e.emit(2, 7); e.emit(3); e.emit(4); e.emit(31, 7) }`),
    { vibration: { 1: [80], 31: [20, 50, 30] } })
  const file = await web(project)
  const prepare = () => {
    window.calls = []
    window.now = 0
    performance.now = () => now
    navigator.vibrate = pattern => { calls.push([now, pattern]); return true }
    const motor = {
      playEffect(kind, options) {
        calls.push([now, kind, options.duration, options.strongMagnitude, options.weakMagnitude])
        return new Promise(() => {})
      },
      reset() { calls.push([now, "reset"]); return Promise.reject(Error("unplugged")) },
    }
    window.pad = { connected: true, index: 1, mapping: "standard", axes: [0, 0], buttons: [], vibrationActuator: motor }
    navigator.getGamepads = () => [null, pad]
  }
  const player = await open(browser, file, { prepare, touch: true, size: PHONE }), { page, advance } = player
  const calls = player => player.page.evaluate(() => window.calls)
  // A display at 30 Hz and a single missed refresh at 60 Hz both put two ticks in a picture.
  const slow = await open(browser, file, { prepare })
  await slow.page.keyboard.press("ArrowLeft")
  await slow.page.evaluate(() => { for (let i = 0; i < 30; i++) { now = i * 1000 / 30; frame(1000 / 30) } })
  assert.equal((await slow.stats()).recorded, 60)
  const steady = await calls(slow)
  await slow.close()
  const slip = await open(browser, file, { prepare })
  const settings = page => page.locator("#settings")
  assert.ok(await settings(slip.page).isHidden(), "desktop Chrome exposes vibrate even without a motor")
  await slip.page.keyboard.press("ArrowLeft")
  await slip.page.evaluate(() => { advance(1); now = 300; frame(1000 / 30); now = 317; advance(1) })
  const missed = await calls(slip)
  await slip.page.keyboard.press("Escape")
  await slip.page.evaluate(() => { pad.axes[0] = 1; frame(0) })
  assert.ok(await settings(slip.page).isVisible(), "the controller in use has a motor")
  await slip.close()
  assert.deepEqual({ steady, missed }, {
    steady: [[0, [75]], ...[7, 15, 23].map(i => [i * 1000 / 30, [20, 50, 30]])],
    missed: [[0, [45]], [300, [20, 50, 30]]],
  })

  assert.ok(await settings(page).isVisible(), "a coarse pointer offers the switch")
  await player.shoot("vibration")
  await page.keyboard.press("ArrowLeft")
  const hits = () => page.evaluate(() => { advance(1); now = 300; advance(1); now = 600; advance(1) })
  await hits()
  assert.deepEqual(await calls(player), [[0, [45]], [300, [75]], [600, [20, 50, 30]]])
  await page.evaluate(() => { for (let i = 1; i <= 45; i++) { now = 600 + i * 17; advance(1) } })
  assert.deepEqual((await calls(player)).slice(3), [855, 1110, 1365].map(at => [at, [20, 50, 30]]))
  await page.keyboard.press("Escape")
  await page.evaluate(() => { now = 2000; advance(20) })
  assert.deepEqual((await calls(player)).slice(6), [[1365, 0]])
  await page.keyboard.press("ArrowRight")
  await page.evaluate(() => window.frame(250))
  assert.equal((await calls(player)).length, 7, "no catching up")
  await advance(1)
  await page.evaluate(() => window.dispatchEvent(new Event("blur")))
  assert.deepEqual((await calls(player)).slice(7), [[2000, [20, 50, 30]], [2000, 0]])
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"))
    Object.defineProperty(document, "hidden", { value: true })
    now = 3000
  })
  await page.keyboard.press("ArrowLeft")
  await advance(3)
  assert.equal((await calls(player)).length, 9, "a hidden page is quiet")
  await page.keyboard.press("KeyH")
  await page.reload()
  await page.waitForFunction(() => window.rendTest, undefined, { polling: 30 })
  await advance(1)
  await settings(page).locator("summary").click()
  const choice = page.getByRole("checkbox", { name: "Vibration" })
  assert.ok(!await choice.isChecked(), "the key and the choice outlive the page")
  await choice.check()
  await page.evaluate(() => { pad.axes[0] = 1 })
  await hits()
  await page.keyboard.press("Escape")
  await sleep(100)
  assert.deepEqual(await calls(player), [[0, "dual-rumble", 80, .125, .125], [300, "dual-rumble", 80, .875, .875],
    [600, "dual-rumble", 20, 1, 1], [600, "reset"]])
  await page.evaluate(() => {
    pad.vibrationActuator = null
    pad.hapticActuators = [{ pulse: async (level, ms) => calls.push([now, level, ms]) }]
    pad.axes[0] = -1
    now = 1000
    advance(1)
    now = 1070
  })
  await page.waitForFunction(() => calls.length === 6, undefined, { polling: 30 })
  assert.deepEqual((await calls(player)).slice(4), [[1000, 1, 20], [1070, 1, 30]])
  await player.close()

  const { bytes } = playtest(await machine(project), { seed: 5, policy: 0, limit: 15 })
  for (const options of [{ tape: bytes }, { demo: true }]) {
    const watch = await open(browser, await web(project, options), { prepare })
    await watch.page.keyboard.press("Shift") // give even a replay permission to vibrate
    await watch.advance(15)
    assert.equal((await watch.stats()).recorded, 15)
    assert.deepEqual(await calls(watch), [])
    await watch.close()
  }

  // The same event in the second word should still sound with vibration switched off.
  const table = join(project.home, "sound.mjs")
  writeFileSync(table, "export const cues = { 31: { tone: [220] } }")
  const quiet = await open(browser, await web({ ...project, sounds: { table, recordings: {} } }), { prepare })
  await quiet.page.emulateMedia({ reducedMotion: "reduce" })
  await quiet.page.reload()
  await quiet.page.waitForFunction(() => window.rendTest, undefined, { polling: 30 })
  await quiet.page.evaluate(() => {
    const { start } = OscillatorNode.prototype
    OscillatorNode.prototype.start = function (...args) { window.heard = true; return start.apply(this, args) }
  })
  // A frame can report no coarse pointer even on a touch screen.
  await quiet.page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch" })))
  await quiet.advance(1)
  assert.ok(!await quiet.page.locator("#settings input[type=checkbox]").isChecked(), "less motion starts without it")
  assert.equal(await quiet.page.locator("#settings input[type=range]").count(), 1, "a game with sounds and no music has their level")
  await quiet.page.keyboard.press("ArrowLeft")
  await quiet.page.waitForFunction(() => { advance(1); return window.heard }, undefined, { polling: 30 })
  assert.deepEqual(await calls(quiet), [])
  assert.ok(await quiet.page.locator("#failure").isHidden())
  await quiet.close()

  const none = await open(browser, file, { touch: true, prepare: () => { navigator.vibrate = undefined } })
  assert.ok(await settings(none.page).isHidden())
  await none.page.keyboard.press("ArrowRight")
  await none.advance(20)
  assert.equal((await none.stats()).recorded, 20)
  await none.close()

  // Preview commands must never leave an event for the next real frame.
  const preview = await web(project, { preview: true })
  const test = await open(browser, file, { prepare })
  await test.page.route("http://localhost/**", route => route.fulfill(route.request().url().endsWith(".mjs")
    ? { contentType: "text/javascript", body: "export function connect({control}) { window.control = control }" }
    : { path: preview }))
  await test.page.goto("http://localhost/?seed=5&test&paused=1")
  await test.page.waitForFunction(() => window.control, undefined, { polling: 30 })
  await test.page.keyboard.press("Shift")
  assert.equal(await test.page.evaluate(() => control({ op: "step", count: 3, input: [1, 0, 0] }).inputs), 3)
  await test.advance(10)
  assert.deepEqual(await calls(test), [])
  await test.close()
}

/** Leaving a game stops it, and the keys that were down do not come back. */
async function pauses(browser) {
  const project = games.driftline(), player = await open(browser, await web(project))
  const { page, advance, stats, note } = player
  await page.keyboard.down("ArrowLeft")
  await advance(20)
  for (const leave of [() => page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")) }), () => page.keyboard.press("Escape")]) {
    const before = (await stats()).recorded
    await leave()
    await advance(30)
    assert.deepEqual([(await stats()).recorded, (await stats()).waiting], [before, true])
    assert.match(await note(), /^Paused/)
    await page.keyboard.down("Space")
    await advance(10)
    assert.equal((await stats()).recorded, before + 10)
    await page.keyboard.up("Space")
  }
  await player.close()

  // A click on the picture is a finger. The left side steers left.
  const mouse = await open(browser, await web(project)), world = await machine(project)
  await mouse.page.mouse.move(100, 300)
  await mouse.page.mouse.down()
  await mouse.advance(30)
  world.reset(5)
  for (let i = 0; i < 30; i++) world.tick(1)
  assert.deepEqual(await mouse.world(), Uint32Array.from(world.s))
  await mouse.close()
}

/** A replay page shows the recording, gives way to a player and ends in the same world as the terminal. */
async function rematch(browser) {
  const { project, bytes, at, length, before, extended } = await practiceFixture()
  const page = await web(project, { tape: bytes, rematch: true, at })
  const player = await open(browser, page, { query: "?test", touch: true, size: PHONE,
    prepare: () => localStorage.setItem("moth.best", "7") })
  const { page: tab, advance, world, stats } = player
  const expect = async (tick, practicing = true) => {
    await advance(2)
    assert.deepEqual(await world(), before(tick))
    const status = await stats()
    assert.deepEqual([status.practicing, status.recorded, status.watching], [practicing, length, false])
    if (practicing) assert.deepEqual([status.practiceAt, status.waiting], [tick, true])
    assert.equal(await tab.evaluate(() => localStorage.getItem("moth.best")), "7")
  }
  await expect(at)
  await tab.keyboard.press("ArrowRight")
  await advance(10)
  assert.notDeepEqual(await world(), before(at))
  await tab.keyboard.press("r")
  await expect(at)
  await tab.keyboard.press("[")
  await expect(at - 60)
  await tab.keyboard.press("]")
  await expect(at)
  await tab.keyboard.press("Escape")
  await expect(length, false)
  await tab.keyboard.press("ArrowLeft")
  await advance(60)
  await expect(length, false)
  await tab.getByRole("button", { name: /Retry/ }).tap()
  await expect(at)
  await tab.keyboard.press("ArrowLeft")
  await advance(50)
  assert.deepEqual(await player.save("practice.moth"), Buffer.from(bytes))
  await tab.getByRole("button", { name: /Earlier/ }).tap()
  await expect(at - 60)
  for (let i = 0; i < Math.ceil(at / 60); i++) await tab.keyboard.press("[")
  await expect(0)
  await tab.keyboard.press("Escape")
  await expect(length, false)
  await player.close()
  const other = await open(browser, await web(project, { tape: bytes, rematch: true }), { query: "?test", clock: false })
  assert.deepEqual(await other.world(), before(Math.max(0, length - 180)))
  await other.shoot("practice")
  await other.close()
  const tail = await open(browser, await web(project, { tape: extended(), rematch: true }), { query: "?test" })
  assert.deepEqual(await tail.world(), before(length - 180))
  for (let i = 0; i < 4; i++) await tail.page.keyboard.press("]")
  assert.deepEqual(await tail.world(), before(length - 1))
  await tail.page.keyboard.press("Escape")
  assert.deepEqual(await tail.world(), before(length))
  await tail.close()

  // A resize at the branch point must wait for the first changed input on every retry.
  const resize = await practiceFixture(true)
  const compass = await open(browser, await web(resize.project, { tape: resize.bytes, rematch: true, at: resize.at }))
  for (let i = 0; i < 2; i++) {
    await compass.advance(4)
    assert.deepEqual(await compass.world(), resize.before(resize.at))
    await compass.page.keyboard.press("Space")
    await compass.advance(1)
    assert.deepEqual(await compass.world(), resize.before(resize.at + 1))
    await compass.page.keyboard.press("r")
  }
  await compass.close()
}

async function replays(browser) {
  const project = games.driftline(), world = await machine(project)
  const { bytes, inputs, hash } = playtest(world, { seed: 9, policy: 2 }), page = await web(project, { tape: bytes })
  const whole = await open(browser, page, { query: "?test" })
  assert.match(await whole.note(), /^$|^Replay/)
  await whole.advance(inputs)
  assert.equal(world.codec.worldHash(await whole.world()), hash)
  assert.ok(Buffer.from(bytes).equals(await whole.save("watched.drf")), "the page recorded something else")
  assert.equal((await whole.stats()).watching, false)
  await whole.close()

  const taken = await open(browser, page, { query: "?test" }), at = inputs >> 1, tape = world.codec.openTape(bytes)
  await taken.advance(at)
  assert.match(await taken.note(), /^Replay\. Press ↑ to take over/)
  await taken.shoot("replay")
  await taken.page.keyboard.down("ArrowRight")
  await taken.advance(90)
  assert.deepEqual([(await taken.stats()).watching, (await taken.stats()).recorded], [false, at + 90])
  world.reset(9)
  for (let tick = 0; tick < at + 90; tick++) world.tick(tick < at ? tape.at(tick)[0] : 2)
  assert.deepEqual(await taken.world(), Uint32Array.from(world.s))
  await taken.close()
}

/** The real clock, on a small picture that software can draw in time. The run ends by itself. */
async function realtime(browser, name) {
  const listen = () => {
    const { start } = AudioBufferSourceNode.prototype
    window.heard = { recordings: 0, tones: 0 }
    // Noise loops and recordings do not.
    AudioBufferSourceNode.prototype.start = function (...args) { if (!this.loop) window.heard.recordings++; return start.apply(this, args) }
    const tone = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...args) { window.heard.tones++; return tone.apply(this, args) }
  }
  const player = await open(browser, await web(games[name]()), { size: { width: 320, height: 180 }, query: "?seed=5&test", clock: false, prepare: listen })
  const { page, stats, note } = player
  await sleep(300)
  assert.equal((await stats()).recorded, 0)
  const began = performance.now()
  await page.keyboard.press(name === "foxfire" ? "Space" : "ArrowLeft")
  await page.waitForFunction(() => window.rendTest.stats().recorded >= 120, undefined, { timeout: 20000 })
  const rate = (await stats()).recorded / (performance.now() - began) * 1000
  assert.ok(rate > 45 && rate < 66, `${rate.toFixed(1)} ticks a second`)
  await page.waitForFunction(() => /^The run is over/.test(document.getElementById("note").textContent), undefined, { timeout: 45000 })
  const ended = (await stats()).recorded
  assert.equal(await page.evaluate(() => window.rendTest.stats().recorded), ended)
  const { recordings, tones } = await page.evaluate(() => window.heard)
  assert.ok(recordings > 0 && tones > 0, `heard ${recordings} recordings and ${tones} tones`)
  await player.close()
  return `${rate.toFixed(1)} ticks a second, ended after ${ended}`
}

const remember = () => {
  const { getContext } = HTMLCanvasElement.prototype
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    const context = getContext.call(this, kind, ...rest)
    if (kind === "webgl2") window.graphics = context
    return context
  }
}
async function missing(browser) { for (const name of ["driftline", "moth"]) await lacking(browser, name) }
async function lacking(browser, name) {
  const project = games[name]()
  const without = () => {
    const { getContext } = HTMLCanvasElement.prototype
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind === "webgl2" ? null : getContext.call(this, kind, ...rest) }
  }
  const context = await browser.newContext({ viewport: { width: 640, height: 360 } }), page = await context.newPage()
  await page.addInitScript(without)
  await page.goto(pathToFileURL(await web(project)).href)
  await page.locator("#failure").waitFor({ state: "visible" })
  const said = await page.locator("#failure").textContent()
  assert.ok(said.startsWith(`${project.display} needs WebGL 2, which this browser does not offer. Turn on hardware acceleration`), said)
  await page.screenshot({ path: join(shots, name + "-no-webgl.png") })
  await context.close()

  // A lost picture pauses the run and comes back with the same world.
  const player = await open(browser, await web(project), { prepare: remember })
  await player.page.keyboard.down("ArrowLeft")
  await player.advance(60)
  await player.page.evaluate(() => {
    window.lose = window.graphics.getExtension("WEBGL_lose_context")
    window.lose.loseContext()
  })
  await player.page.waitForFunction(() => window.rendTest.waiting(), undefined, { polling: 30 })
  await player.advance(10)
  assert.equal((await player.stats()).recorded, 60)
  await player.page.evaluate(() => window.lose.restoreContext())
  await sleep(1500)
  await player.shoot(name + "-restored")
  // The rules wait, so this is the picture from before, drawn again with new textures and shaders.
  if (project.presentation.quads) assert.ok(await player.page.evaluate(() => { window.redraw?.(); return window.rendTest.pixels().some((value, i) => i % 4 < 3 && value > 200) }), "nothing came back")
  await player.page.keyboard.up("ArrowLeft")
  await player.page.keyboard.down("ArrowLeft")
  await player.advance(10)
  assert.equal((await player.stats()).recorded, 70)
  await player.close()
}

/** Outside a test the picture has the pixels of the display. A demo plays the first policy, then gives way to a player. */
async function display(browser) {
  const context = await browser.newContext({ viewport: { width: 700, height: 500 }, deviceScaleFactor: 2 }), page = await context.newPage()
  await page.goto(pathToFileURL(await web(games.driftline())).href + "?seed=5")
  await page.waitForFunction(() => document.getElementById("game").width === 1400, undefined, { timeout: 15000 })
  assert.equal(await page.evaluate(() => document.getElementById("game").height), 788)
  await page.screenshot({ path: join(shots, "display.png") })
  await context.close()

  // Quads have every pixel of the display and no other size, also where a ratio leaves a part of one over.
  const phone = await browser.newContext({ viewport: { width: 411, height: 823 }, deviceScaleFactor: 2.625 }), upright = await phone.newPage()
  await upright.goto(pathToFileURL(await web(games.moth())).href + "?seed=5")
  const real = await upright.evaluate(async () => {
    await new Promise(done => setTimeout(done, 300))
    const canvas = document.getElementById("game"), { width, height } = canvas.getBoundingClientRect()
    return [canvas.width - width * devicePixelRatio, canvas.height - height * devicePixelRatio, canvas.width]
  })
  assert.ok(real[2] === 1079 && Math.abs(real[0]) <= 0.5 && Math.abs(real[1]) <= 1, `the picture is ${real} away from the display`)
  await phone.close()

  const project = games.foxfire(), world = await machine(project), { hash, inputs } = playtest(world, { seed: 5, policy: 0 })
  const player = await open(browser, await web(project, { demo: true }))
  const { recorded } = await player.stats()
  await player.advance(inputs - recorded)
  assert.equal(world.codec.worldHash(await player.world()), hash, "the demo should play like the bot in the terminal")
  await player.advance(30) // the next one began by itself
  assert.deepEqual([(await player.stats()).demo, (await player.stats()).waiting], [true, false])
  await player.page.keyboard.press("Space")
  await player.advance(5)
  assert.equal((await player.stats()).demo, false)
  await player.close()
}

/** ./rend live on a typed game: pause, step, branch, return and verify, as on any other. */
async function live(browser) {
  const child = spawn("./rend", ["dev", "driftline", "--seed", "12", "--paused", "--no-open", "--target", "web"], { stdio: ["ignore", "pipe", "inherit"] })
  let page
  try {
    const address = await new Promise((done, failed) => {
      createInterface({ input: child.stdout }).on("line", line => { if (line.startsWith("http://")) done(line) })
      child.once("exit", () => failed(Error("dev ended")))
    })
    page = await browser.newPage({ viewport: { width: 960, height: 540 } })
    await page.goto(address)
    const say = async (...args) => JSON.parse((await exec("./rend", ["live", "driftline", ...args], { maxBuffer: 1 << 26 })).stdout).clients.web
    const start = await say("status"), folder = mkdtempSync(join(shots, "live-")), first = join(folder, "first.drf"), back = join(folder, "back.drf")
    assert.deepEqual([start.paused, start.inputs, start.seed], [true, 0, 12])
    assert.equal((await say("step", "90", "--keys", "ArrowLeft")).inputs, 90)
    const kept = await say("checkpoint")
    await say("step", "60", "--keys", "Space+ArrowRight")
    await say("record", "--save", first)
    await say("branch")
    const other = await say("step", "60", "--keys", "none"), proof = await say("verify", "--out", folder)
    assert.deepEqual([proof.verified, proof.branch, proof.width, proof.height], [true, true, 960, 540])
    assert.ok(existsSync(proof.image) && other.hash !== kept.hash)
    await say("return")
    await say("record", "--save", back)
    assert.ok(readFileSync(first).equals(readFileSync(back)), "the original run came back changed")
    const report = JSON.parse((await exec("./rend", ["replay", "driftline", first])).stdout)
    assert.deepEqual([report.verified, report.inputs], [true, 150])
    assert.equal((await say("resume")).paused, false)
  } finally {
    await page?.close()
    if (child.exitCode === null) { child.kill("SIGINT"); await once(child, "exit") }
  }
}

/** Edits a copy of Driftline while ./rend dev plays it. */
async function reload(browser) {
  mkdirSync(".rend/pixels", { recursive: true })
  const copy = mkdtempSync(join(root, ".rend/pixels/reload-")), home = join(copy, "examples/driftline"), events = []
  let child, page
  const env = { ...process.env, BLOOD: (await exec("./rend", ["blood-path"])).stdout.trim() }
  const linker = join(root, ".rend/llvm/bin/wasm-ld")
  if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
  const until = async (what, check, limit = 90000) => {
    for (const end = Date.now() + limit; ; await sleep(30)) {
      const value = await check()
      if (value) return value
      if (child.exitCode !== null || Date.now() > end) throw Error(`No ${what}. ${JSON.stringify(events)}`)
    }
  }
  const change = (file, from, to) => {
    const path = join(home, file), text = readFileSync(path, "utf8")
    assert.equal(text.split(from).length, 2, `${file} no longer has one ${from}`)
    writeFileSync(path, text.replace(from, () => to))
    return () => change(file, to, from)
  }
  /** Makes an edit and waits for the page's answer. Returns the undo and what it said. */
  const answer = async edit => {
    events.length = 0
    const undo = edit()
    const { target, error } = await until("answer", () => events[0])
    assert.equal(target, "web", error)
    return { undo, error }
  }
  const world = () => page.evaluate(() => Array.from(window.rendTest.snapshot()))
  const picture = async name => { await sleep(200); return page.screenshot({ path: join(shots, name + ".png") }) }
  try {
    for (const path of ["rend", "package.lock", "engine", "platform", "tools", "examples/driftline", "examples/foxfire/assets"]) {
      cpSync(join(root, path), join(copy, path), { recursive: true, filter: from => !from.includes("node_modules") })
    }
    writeFileSync(join(copy, "workspace.blood"), `Workspace { members: ["engine", "examples/driftline"] }\n`)
    child = spawn(join(copy, "rend"), ["dev", "driftline", "--seed", "41", "--no-open"], { cwd: copy, env, stdio: ["ignore", "pipe", "ignore"] })
    let address
    createInterface({ input: child.stdout }).on("line", line => {
      const [, target, error] = line.match(/^(web|build) +[0-9a-f]{12} (?:running|kept the running game\. (.*))$/) ?? []
      if (target) events.push({ target, error })
      if (line.startsWith("http://")) address = line
    })
    await until("address", () => address)
    page = await browser.newPage({ viewport: { width: 480, height: 270 } })
    const wrong = []
    page.on("pageerror", error => wrong.push(error.message))
    await page.goto(address + "&test")
    await page.waitForFunction(() => window.rendTest)
    await page.keyboard.press("Space")
    await page.waitForFunction(() => window.rendTest.stats().recorded > 60)
    await page.keyboard.press("Escape") // pauses, so every later difference comes from an edit
    await sleep(200)
    const before = await world(), dusk = await picture("reload-before")

    const shader = await answer(() => change("road.frag", "    base*=light;", "    base=vec3(.05,.6,.2);"))
    assert.equal(shader.error, undefined)
    assert.deepEqual(await world(), before, "a new shader must not touch the run")
    assert.ok(!dusk.equals(await picture("reload-shader")), "the road should be green")

    const painted = await answer(() => { cpSync(join(copy, "examples/foxfire/assets/shrine.webp"), join(home, "assets/coast.webp")); return () => {} })
    assert.equal(painted.error, undefined)
    assert.deepEqual(await world(), before, "new art must not touch the run")
    await picture("reload-art")

    const rules = await answer(() => change("src/road.blood", "        update(mut w, input.keys)\n", "        update(mut w, input.keys)\n        w.points = 777\n"))
    assert.equal(rules.error, undefined)
    assert.deepEqual(await world(), before, "a swap must not play a tick")

    const kept = async (what, message, ...edit) => {
      const { undo, error } = await answer(() => change(...edit))
      assert.match(error ?? "accepted", message, what)
      assert.deepEqual(await world(), before, what)
      assert.equal((await answer(undo)).error, undefined, "undoing " + what)
    }
    // Both fields are u32, so the size stays and only the names tell.
    await kept("two fields that trade places", /fields of World changed.*Refresh/, "src/road.blood", "tick: u32 = 0, seed: u32 = 0,", "seed: u32 = 0, tick: u32 = 0,")
    // The build plays seed 7 itself, so only the running session meets this one.
    await kept("a rule that traps", /unreachable|rend_advance/, "src/road.blood", "        w.points = 777\n", "        w.points = 777 / (if w.seed == 41 { w.hearts - w.hearts } else { 1 })\n")
    await kept("a broken shader", /frag failed to compile: .*line \d/, "road.frag", "vec3 daylight(float hour){", "vec3 daylight(float hour){ nothing;")
    await kept("a new control", /export.json changed keys/, "export.json", `"keys": 15`, `"keys": 31`)

    events.length = 0
    const mend = change("src/road.blood", "namespace driftline", "namespace = driftline")
    await until("compiler error", () => events.find(({ target }) => target === "build"))
    assert.ok(!events.some(({ target }) => target === "web"))
    mend()

    await page.keyboard.press("ArrowLeft")
    await page.waitForFunction(tick => window.rendTest.snapshot()[0] > tick + 5, before[0])
    const after = await world()
    assert.equal(after[3], 777, "the run should go on under the new rules")
    assert.ok(after[0] < before[0] + 600 && after[1] === 41, "the run started over")
    assert.deepEqual(wrong, [])

    // A refresh gets the new layout as a page of its own.
    change("src/road.blood", "tick: u32 = 0, seed: u32 = 0,", "seed: u32 = 0, tick: u32 = 0,")
    await until("answer", () => events.find(({ target, error }) => target === "web" && /fields of World/.test(error)))
    await page.reload()
    await page.waitForFunction(() => window.rendTest)
    assert.equal((await world())[0], 41, "the seed comes first in the new world")
  } finally {
    await page?.close()
    if (child && child.exitCode === null) { child.kill("SIGINT"); await once(child, "exit") }
    rmSync(copy, { recursive: true, force: true })
  }
}

/** The capture ends with the box, and an extra unclip in play tells the author what to fix. */
async function clips(browser) {
  const game = moth(text => text.replace("        c.solid(", `        c.clip(rend.area(20, 30, 40, 50))
        if w.tick > 0 { c.unclip(); c.unclip() }
        c.solid(`), { presentation: { clips: true } })
  const player = await open(browser, await web(game))
  try {
    const list = await player.page.evaluate(() => Array.from(window.rendTest.packets()))
    assert.equal(list[38], 1)
    assert.deepEqual(list.slice(-4), [20, 30, 60, 80].map(n => n * 256))
    await player.page.keyboard.down("ArrowLeft")
    await player.advance(1)
    assert.match(await player.page.locator("#failure").textContent(), /close only open boxes/)
  } finally { await player.close() }
}

/** Both pages have to survive losing the card. Saving just the second PNG must reach the running game. */
async function pages(browser) {
  const { game, repaint } = tiles()
  const session = await dev(game.home, { seed: 5 })
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
  try {
    const expect = async color => page.waitForFunction(color => {
      const test = window.rendTest
      if (!test) return false
      const pixels = test.pixels(), at = 4 * (40 * document.querySelector("#game").width + 120)
      return pixels[0] === 255 && pixels[1] === 0 && pixels[at] === 0 && pixels[at + color] === 255
    }, color)
    await page.goto(session.url + "&test")
    await expect(1)
    await page.evaluate(() => {
      const gl = document.getElementById("game").getContext("webgl2")
      const lost = gl.getExtension("WEBGL_lose_context")
      gl.canvas.addEventListener("webglcontextlost", () => setTimeout(() => lost.restoreContext(), 100), { once: true })
      return new Promise(resolve => {
        gl.canvas.addEventListener("webglcontextrestored", () => resolve(true), { once: true })
        lost.loseContext()
      })
    })
    await expect(1)
    repaint([0, 0, 255])
    await expect(2)
  } finally {
    await page.close()
    await session.close()
  }
}

/** The RGBA bytes a page shows. Playwright takes seconds for a list of a million numbers, so they travel as one text. */
const pixels = async page => Buffer.from(await page.evaluate(() => {
  const all = window.rendTest.pixels(), parts = []
  for (let i = 0; i < all.length; i += 32768) parts.push(String.fromCharCode(...all.subarray(i, i + 32768)))
  return btoa(parts.join(""))
}), "base64")

/** The settings of a game with detail. They change the picture at once, survive a refresh and never reach the run. */
async function detail(browser) {
  const project = readGame("duskmere"), file = await web(project), world = await machine(project), drawn = {}
  world.reset(5)
  for (let tick = 0; tick < 200; tick++) world.tick(2)
  const expected = world.codec.worldHash(world.s)
  const kinds = page => page.evaluate(() => { const list = window.rendTest.packets(); return Array.from({ length: list[32] }, (_, i) => list[47 + 8 * i] & 255) })
  const set = (page, name, value) => page.locator("#settings label", { hasText: name }).locator("input").evaluate((input, value) => {
    if (input.type === "checkbox") input.checked = value
    else input.value = value
    input.dispatchEvent(new Event("input"))
  }, value)
  const chosen = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#settings label")].map(label => {
    const input = label.querySelector("input")
    return [label.textContent, input.type === "checkbox" ? input.checked : input.value]
  })))
  for (const [name, value] of [["high", 100], ["balanced", 50], ["low", 0]]) {
    const player = await open(browser, file, { prepare: remember }), { page, advance } = player
    assert.deepEqual([(await chosen(page)).Detail, (await chosen(page))["Less motion"]], ["100", false])
    assert.ok(await page.locator("#settings").isVisible(), "the settings are out of sight before a run")
    await page.keyboard.down("ArrowRight")
    await advance(100)
    await set(page, "Detail", value)
    await advance(100)
    assert.equal(world.codec.worldHash(await player.world()), expected, name + " changed the run")
    assert.equal((await kinds(page)).some(kind => kind >= 128), name === "high", name + " has the wrong materials")
    // Losing the graphics card loses the shaders and pictures. The same moment has to come back, byte for byte.
    await page.keyboard.down("KeyP")
    await advance(2)
    const look = async () => { await page.evaluate(() => window.look()); return (await pixels(page)).filter((_, i) => i % 4 < 3) }
    const before = drawn[name] = await look()
    assert.ok(before.some(value => value > 200), name + " drew nothing")
    await page.evaluate(() => { window.lose = window.graphics.getExtension("WEBGL_lose_context"); window.lose.loseContext() })
    await page.waitForFunction(() => window.graphics.isContextLost(), undefined, { polling: 30 })
    await page.evaluate(() => window.lose.restoreContext())
    await page.waitForFunction(() => !window.graphics.isContextLost(), undefined, { polling: 30 })
    await sleep(1000)
    const after = await look()
    assert.ok(before.length === after.length && before.every((value, i) => value === after[i]), name + " came back changed")
    await player.shoot("duskmere-" + name)
    if (name === "low") {
      await set(page, "Less motion", true)
      await page.reload()
      await page.waitForFunction(() => window.rendTest, undefined, { polling: 30 })
      assert.deepEqual([(await chosen(page)).Detail, (await chosen(page))["Less motion"]], ["0", true], "a refresh forgot the settings")
    }
    await player.close()
  }
  const apart = (a, b) => drawn[a].filter((value, i) => Math.abs(value - drawn[b][i]) > 8).length
  assert.ok(apart("high", "balanced") && apart("balanced", "low"), "two tiers drew the same picture")
  const calm = await open(browser, file, { motion: "reduce" })
  assert.equal((await chosen(calm.page))["Less motion"], true, "the page ignores what the system says about motion")
  await calm.close()
}

/** Water in a page that changes its size, loses its card and gets broken shaders while it plays. */
async function water(browser) {
  const game = pier(), answers = []
  const session = await dev(game.home, { seed: 5, report: (target, revision, error) => answers.push({ target, error }) })
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } }), shader = join(root, game.home, "planks.frag"), good = readFileSync(shader, "utf8")
  const sized = () => page.evaluate(() => [document.getElementById("game").width, document.getElementById("game").height])
  const answer = async text => {
    answers.length = 0
    writeFileSync(shader, text)
    for (const end = Date.now() + 60000; !answers.length; await sleep(30)) assert.ok(Date.now() < end, "no answer")
    return answers[0]
  }
  const look = async (what, size) => {
    for (const end = Date.now() + 10000; ; await sleep(100)) {
      const now = await sized(), data = await pixels(page)
      try {
        assert.deepEqual(now, size)
        assert.equal(data.length, 4 * size[0] * size[1])
        pond(data, size)
        return
      } catch (error) { if (Date.now() > end) throw Error(`${what}. ${error.message}`) }
    }
  }
  try {
    await page.goto(session.url + "&test")
    await page.waitForFunction(() => window.rendTest)
    await look("at first", [640, 360])
    for (const size of [[390, 640], [900, 500], [640, 360]]) {
      await page.setViewportSize({ width: size[0], height: size[1] })
      await look("after a new size", size)
    }
    const at = good.slice(0, good.indexOf("vec4 material(")).split("\n").length
    const broken = await answer(good.replace(/(vec4 material\([^]*?\{)/, "$1 nothing;"))
    assert.match(broken.error ?? "accepted", new RegExp(`line ${at} of planks\\.frag`), `a broken shader said ${broken.error}`)
    await look("after a broken shader", [640, 360])
    await page.evaluate(() => {
      const gl = document.getElementById("game").getContext("webgl2"), lost = gl.getExtension("WEBGL_lose_context")
      return new Promise(resolve => {
        gl.canvas.addEventListener("webglcontextlost", () => setTimeout(() => lost.restoreContext(), 100), { once: true })
        gl.canvas.addEventListener("webglcontextrestored", () => resolve(), { once: true })
        lost.loseContext()
      })
    })
    await look("after losing the card with a broken shader on disk", [640, 360])
    assert.equal((await answer(good + "\n// mended\n")).error, undefined)
    await look("after the mended shader", [640, 360])
  } finally {
    await page.close()
    await session.close()
  }
}

const checks = {
  ...Object.fromEntries(Object.keys(games).flatMap(name => [
    [name + "-keyboard", browser => run(browser, name, "keyboard")],
    [name + "-touch", browser => run(browser, name, "touch", { size: PHONE, touch: true })],
    [name + "-sideways", browser => run(browser, name, "touch", { size: SIDEWAYS, touch: true, label: "-sideways" })],
    [name + "-controller", browser => run(browser, name, "controller")],
  ])),
  vibration, pauses, replays, rematch, missing, display, live, reload, pages, clips, detail, water,
  "driftline-realtime": browser => realtime(browser, "driftline"),
  "foxfire-realtime": browser => realtime(browser, "foxfire"),
}
const chosen = process.argv.slice(2), left = chosen.length ? chosen : Object.keys(checks)
for (const name of left) assert.ok(checks[name], `Choose from ${Object.keys(checks).join(", ")}`)
try {
  // One build of each game, before the checks share it.
  if (chosen.length !== 1 || chosen[0] !== "rematch") await Promise.all(Object.values(games).map(async game => { const project = game(); await machine(project); await web(project) }))
  await Promise.all([1, 2, 3, 4].slice(0, left.length).map(async () => {
    const browser = await chromium.launch()
    try {
      for (let name; (name = left.shift());) {
        const started = performance.now()
        try { console.log(`ok   ${name}`, [await checks[name](browser), `${((performance.now() - started) / 1000).toFixed(1)} s`].filter(Boolean).join(", ")) }
        catch (error) { console.error(`FAIL ${name}\n${error.stack}`); process.exitCode = 1 }
      }
    } finally { await browser.close() }
  }))
} finally { tidy() }
console.log("Pictures and recordings are in " + relative(root, shots))
