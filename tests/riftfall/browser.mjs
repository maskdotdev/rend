// Run the unmodified standalone HTML offline. A manual animation clock
// makes the replay deterministic. Real callback cadence is sampled separately.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { fixture } from "./last-light.mjs"
import { root, web } from "../../tools/riftfall/build.mjs"
import { machine, openTape, play, worldHash } from "../../tools/riftfall/world.mjs"

const require = createRequire(import.meta.url)
const url = file => pathToFileURL(file).href
const test = file => url(file) + "?test&seed=1"

// The players report nothing about the rules. Read Riftfall's own words here.
const inspect = page => page.evaluate(() => {
  const s = window.rendTest.snapshot()
  return { ...window.rendTest.stats(), mode: s[0], combat: s[3], room: s[5] }
})

async function ready(page, file) {
  await page.goto(file)
  await page.waitForFunction(() => window.rendTest || !document.querySelector("output").hidden,
    null, { polling: 30, timeout: 12000 })
  const error = await page.locator("output").textContent()
  assert.equal(error, "")
}

// Only the browser clock is controlled here. Every frame still passes through
// input collection, the Wasm adapter, the real game and its presenter.
async function stepper(context, errors) {
  const page = await context.newPage()
  page.on("pageerror", e => errors.push(e.message))
  await page.addInitScript(() => {
    let next, now = 0
    window.requestAnimationFrame = callback => { next = callback; return 1 }
    window.cancelAnimationFrame = () => { next = null }
    window.clockReady = () => !!next
    window.advance = ticks => {
      if (!now) next(now = 100)
      while (ticks > 0) {
        const delta = Math.min(ticks, 4)
        now += delta * 1000 / 60
        ticks -= delta
        if (!next) throw Error(document.querySelector("output").textContent)
        next(now)
      }
      if (!window.rendTest) return
      const s = window.rendTest.snapshot()
      return [s[0], s[3], s[18], s[34], s[9], s[6], s[7], s[24], s[26]]
    }
  })
  return page
}

async function controls(context, file, dir, errors) {
  const page = await stepper(context, errors)
  const advance = n => page.evaluate(n => window.advance(n), n)
  const press = async key => { await page.keyboard.press(key); return advance(2) }
  const click = async (x, y) => { await page.mouse.click(x, y); return advance(2) }
  const snap = name => page.screenshot({ path: join(dir, name + ".png") })
  await ready(page, test(file))
  assert.equal((await advance(1))[0], 0)
  await snap("title")
  assert.equal((await click(161, 345))[0], 6)
  assert.equal((await press("Digit3"))[6], 0, "locked kit equipped")
  await press("Escape")
  assert.equal((await click(170, 390))[0], 7)
  assert.equal((await press("Escape"))[0], 0)
  assert.equal((await press("KeyM"))[4], 1)
  assert.equal((await click(164, 294))[0], 1)
  await page.keyboard.down("KeyD")
  await advance(30)
  assert.ok((await press("KeyX"))[7] > 0)
  await page.keyboard.up("KeyD")
  await page.keyboard.down("KeyZ")
  await advance(24)
  assert.ok((await press("KeyC"))[8] > 0)
  await page.keyboard.up("KeyZ")
  await advance(7)
  await snap("nova")
  const pause = await press("Escape")
  assert.equal(pause[0], 3)
  assert.equal((await advance(45))[1], pause[1])
  const save = page.waitForEvent("download", { timeout: 5000 })
  await page.keyboard.press("KeyV")
  const downloaded = await save
  const path = join(dir, "keyboard.rfr")
  await downloaded.saveAs(path)
  const tape = openTape(readFileSync(path))
  const verified = play(await machine(), { replay: tape })
  assert.equal(verified.mode, "pause")
  assert.equal(verified.ticks, pause[1])
  assert.equal((await click(455, 391))[0], 0)
  assert.equal((await click(178, 438))[3], 1000)
  await advance(28)
  await snap("breach")
  await page.evaluate(() => window.dispatchEvent(new Event("blur")))
  await advance(1) // first callback after a clock reset only establishes the epoch
  assert.equal((await advance(2))[0], 3)
  await page.close()
  return { inputs: tape.length, hash: verified.hash }
}

// Act through the real HTML player. Compare the downloadable tape while the
// practice victory is still on screen, and test a fresh loss with no recording.
export async function lastLight(context, game, dir, errors, rematchFile) {
  const page = await stepper(context, errors)
  const stats = () => inspect(page)
  const step = n => page.evaluate(n => window.advance(n), n)
  const press = async key => { await page.keyboard.press(key); return step(2) }
  const shot = name => page.screenshot({ path: join(dir, name + ".png") })
  const save = async name => {
    const path = join(dir, name + ".rfr")
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 10000 }),
      page.keyboard.press("KeyV"),
    ])
    await download.saveAs(path)
    return readFileSync(path)
  }
  const loss = fixture("46-loss")
  await ready(page, test(rematchFile ?? await web({ tape: loss, rematch: true })))
  assert.equal((await stats()).played, openTape(loss).length)
  assert.equal((await step(24))[0], 4)
  const original = await save("fall")
  const tape = openTape(original)
  const result = play(await machine(), { replay: tape })
  assert.deepEqual([result.mode, result.bank, result.kills], ["loss", 219, 203])
  await shot("fall")
  await page.mouse.click(280, 504)
  assert.equal((await step(1))[0], 1)
  assert.ok((await stats()).practicing)
  assert.equal((await step(180))[0], 4)
  assert.ok((await stats()).practicing)
  await step(22)
  await page.touchscreen.tap(476, 500)
  const start = await step(3)
  assert.equal(start[1], result.ticks - 180)
  const frozenFrames = (await stats()).frames
  assert.equal((await step(12))[1], start[1], "rewind didn't wait for a player")
  assert.equal((await stats()).frames, frozenFrames, "a frozen practice scene kept redrawing")
  assert.ok((await press("KeyD"))[1] > start[1])
  await page.touchscreen.tap(728, 505)
  assert.equal((await step(2))[1], start[1], "the retry hint didn't restore this attempt")
  await page.touchscreen.tap(812, 505)
  assert.equal((await step(1))[0], 4)
  assert.equal((await stats()).practicing, false)
  assert.equal((await press("Digit3"))[1], result.ticks - 6)
  await shot("last-dodge")
  for (const k of ["KeyD", "KeyW", "KeyX"]) await page.keyboard.down(k)
  assert.ok((await step(1))[7] > 0)
  for (const k of ["KeyD", "KeyW", "KeyX"]) await page.keyboard.up(k)
  await page.keyboard.down("KeyZ")
  await step(8)
  await shot("counter")
  const win = await step(280)
  await page.keyboard.up("KeyZ")
  assert.deepEqual([win[0], win[2], win[5]], [5, 13, 219])
  assert.ok((await stats()).practicing)
  assert.equal((await stats()).recorded, tape.length)
  assert.ok(original.equals(await save("during-victory")), "practice modified the saved run")
  await shot("practice-victory")
  await page.mouse.click(480, 341)
  assert.equal((await step(1))[0], 4)
  assert.equal((await stats()).practicing, false)
  assert.equal((await press("KeyR"))[0], 1)

  // A fresh player dies on a different seed. Rewind must use this player's
  // own history. Watch a piece, take over, retry and leave via focus loss.
  await ready(page, test(game))
  await press("Enter")
  assert.equal((await step(1050))[0], 4)
  // The manual clock just queued a whole fight. Present the loss before timing the save key.
  await shot("fresh-fall")
  const fresh = await save("fresh")
  const recent = play(await machine(), { replay: openTape(fresh) })
  assert.equal(recent.room, 1)
  assert.equal((await press("Digit1"))[1], recent.ticks - 179)
  await step(30)
  assert.ok((await press("KeyX"))[7] > 0)
  assert.equal((await press("Digit2"))[1], recent.ticks - 180)
  assert.ok((await stats()).practicing)
  await page.evaluate(() => window.dispatchEvent(new Event("blur")))
  await step(1) // First frame after focus loss establishes a new clock origin.
  await step(3)
  assert.equal((await stats()).practicing, false)
  assert.equal((await stats()).mode, 4)
  await page.close()
  return { seed: result.seed, original: result.hash, practiceHp: win[2], recorded: tape.length, fresh: recent.hash }
}

// The same 111 inputs resolve in opposite directions under RFR1 and RFR2.
// Then combine Last Light, queued direction and turning a mark in one fight.
export async function turnTheEcho(context, dir, errors, playable) {
  const page = await stepper(context, errors)
  const step = n => page.evaluate(n => window.advance(n), n)
  const state = () => page.evaluate(() => Array.from(window.rendTest.snapshot()))
  const shot = name => page.screenshot({ path: join(dir, name + ".png") })
  for (const [name, heading] of [["left-before", 0], ["left-after", 4]]) {
    const tape = fixture(name)
    await ready(page, test(await web({ tape })))
    await step(openTape(tape).length)
    assert.equal((await state())[70], heading)
    const download = page.waitForEvent("download", { timeout: 10000 })
    await page.keyboard.press("KeyV")
    const file = join(dir, name + ".rfr")
    await (await download).saveAs(file)
    assert.ok(tape.equals(readFileSync(file)), name + " altered by the player")
  }
  const tape = fixture("all-three")
  await ready(page, test(playable ?? await web({ tape, rematch: true })))
  const end = await state()
  assert.equal(worldHash(new Uint32Array(end)), openTape(tape).finalHash)
  await shot("echo-defeat")
  await page.keyboard.press("Digit3")
  await step(2)
  const start = await state()
  assert.deepEqual([start[18], start[156], start[25]], [2, 6, 5])
  await shot("echo-ready")
  await page.keyboard.down("ArrowLeft")
  await page.keyboard.press("KeyX")
  await step(1)
  await page.keyboard.up("ArrowLeft")
  assert.equal((await state())[79], 4)
  await step(5)
  const turned = await state()
  const kills = turned[32] - start[32]
  assert.deepEqual([turned[18], turned[70], kills, turned[290], turned[33]], [2, 4, 2, 1, start[33]])
  await shot("echo-turned")
  await step(65)
  await page.keyboard.press("Escape")
  await step(1)
  assert.deepEqual(await state(), end)
  await page.close()
  return { hp: turned[18], kills, seed: end[1] }
}

async function replayFile(context, file, tape, dir, errors, finish = "finish.png") {
  const page = await stepper(context, errors)
  await ready(page, test(file))
  const loaded = openTape(tape)
  const stats = await page.evaluate(n => { window.advance(n); return window.rendTest.stats() }, loaded.length)
  assert.equal(stats.played, loaded.length)
  assert.equal(stats.watching, false)
  const state = await page.evaluate(() => Array.from(window.rendTest.snapshot()))
  assert.equal(worldHash(new Uint32Array(state)), loaded.finalHash)
  assert.equal(await page.locator("output").textContent(), "")
  await page.screenshot({ path: join(dir, finish) })
  await ready(page, test(file))
  await page.evaluate(() => window.advance(52))
  await page.keyboard.press("Enter")
  const control = await page.evaluate(() => { window.advance(4); return window.rendTest.stats() })
  assert.equal(control.played, 52)
  assert.equal(control.watching, false)
  await page.close()
  return { hash: loaded.finalHash, inputs: stats.played, frames: stats.frames, wasmBytes: stats.bytes }
}

// Load the real unseeded player twice, including its saved kit. Inspect a downloaded
// recording to see what *Blood* loaded on the second launch, not just the storage API.
async function persistence(context, file, dir, errors) {
  const page = await stepper(context, errors)
  const key = "fractara.riftfall.profile"
  async function launch() {
    await page.goto(url(file))
    await page.waitForFunction(() => window.clockReady?.(), null, { polling: 30 })
    await page.evaluate(() => window.advance(1))
  }
  const press = async code => {
    await page.keyboard.press(code)
    await page.evaluate(() => window.advance(2))
  }
  const profile = () => page.evaluate(k => Number(localStorage.getItem(k)), key)
  await launch()
  assert.equal(await profile(), 0)
  await press("KeyM")
  assert.equal(await profile(), 1 << 23)
  // Simulate a bank earned last session. The armory itself must equip the kit.
  await page.evaluate(k => localStorage.setItem(k, "60"), key)
  await launch()
  await press("ArrowDown")
  await press("Enter")
  await press("Digit2")
  const expected = (1 << 20) + 60
  assert.equal(await profile(), expected)
  await launch()
  const download = page.waitForEvent("download", { timeout: 10000 })
  await press("KeyV")
  const path = join(dir, "profile.rfr")
  await (await download).saveAs(path)
  const replay = openTape(readFileSync(path))
  assert.equal(replay.profile, expected)
  assert.equal(play(await machine(), { replay }).bank, 60)
  await ready(page, test(file))
  await page.evaluate(() => window.advance(1))
  await press("KeyM")
  assert.equal(await profile(), expected, "a seeded game wrote to the persistent profile")
  // The final pair needs bit 31. Exercise the real, unseeded storage path,
  // then prove that the player's downloadable input stream read it back.
  const complete = ((242 << 24) | (1 << 22) | expected) >>> 0
  await page.evaluate(([k, value]) => localStorage.setItem(k, String(value)), [key, complete])
  await launch()
  await press("KeyC")
  await press("ArrowUp")
  await press("KeyC")
  await press("KeyM")
  assert.equal(await profile(), (complete | (1 << 23)) >>> 0, "muting kept every seal")
  const shadow = page.waitForEvent("download", { timeout: 10000 })
  await press("KeyV")
  const rematch = join(dir, "conservatory.rfr")
  await (await shadow).saveAs(rematch)
  const played = openTape(readFileSync(rematch))
  assert.equal(played.profile, complete)
  const result = play(await machine(), { replay: played })
  assert.deepEqual([result.mode, result.challenge, result.bank], ["play", "bloom-conservatory-eclipse", 60])
  await page.screenshot({ path: join(dir, "eclipse-start.png") })
  await page.evaluate(([k, value]) => localStorage.setItem(k, String(value)), [key, expected])
  await page.close()
  return { saved: expected, loaded: replay.profile, complete, rematch: result.hash }
}

// A real touchscreen tap, followed by simulated two-contact drags and a synthetic
// standard gamepad. There is no physical controller attached to a headless browser.
async function devices(context, file, errors) {
  const page = await stepper(context, errors)
  await ready(page, test(file))
  const advance = ticks => page.evaluate(n => window.advance(n), ticks)
  await advance(1)
  await page.touchscreen.tap(668, 451)
  assert.equal((await advance(2))[0], 8)
  const route = () => page.evaluate(() => {
    const s = window.rendTest.snapshot()
    return [s[0], s[10], s[292]]
  })
  await page.touchscreen.tap(158, 285)
  await advance(2)
  await page.touchscreen.tap(652, 456)
  await advance(2)
  assert.deepEqual(await route(), [8, 5, 0], "locked partner stays on the map")
  await page.touchscreen.tap(142, 140)
  await advance(2)
  await page.touchscreen.tap(652, 456)
  await advance(2)
  const onTouch = await route()
  assert.deepEqual(onTouch, [1, 0, 2], "tapped into the Works")
  await page.touchscreen.tap(929, 35)
  assert.equal((await advance(2))[0], 3)
  await page.touchscreen.tap(460, 389)
  assert.equal((await advance(2))[0], 8)
  await page.touchscreen.tap(180, 484)
  assert.equal((await advance(2))[0], 0)
  await page.touchscreen.tap(160, 295)
  assert.equal((await advance(2))[0], 1)
  const touch = (type, id, x, y) => page.evaluate(([type, id, x, y]) =>
    document.querySelector("canvas").dispatchEvent(new PointerEvent(type, { pointerType: "touch",
      pointerId: id, clientX: x, clientY: y, bubbles: true })), [type, id, x, y])
  await touch("pointerdown", 31, 140, 300)
  await touch("pointermove", 31, 220, 300)
  await touch("pointerdown", 32, 740, 300)
  await advance(4)
  const sample = () => page.evaluate(() => {
    const s = window.rendTest.snapshot()
    return { x: s[16], swing: s[22], dash: s[24], nova: s[26] }
  })
  const moving = await sample()
  assert.ok(moving.x > 480 && moving.swing > 0)
  await touch("pointercancel", 31, 220, 300)
  await touch("pointerup", 32, 740, 300)
  await advance(3)
  assert.equal((await sample()).x, moving.x)
  await page.touchscreen.tap(480, 485)
  assert.ok((await advance(2))[7] > 0)
  await advance(18)
  await ready(page, test(file))
  await page.evaluate(() => {
    window.pad = { connected: true, mapping: "standard", axes: [0, 0],
      buttons: Array.from({ length: 16 }, () => ({ pressed: false })) }
    Object.defineProperty(navigator, "getGamepads", { value: () => [window.pad] })
  })
  await advance(1)
  const button = index => page.evaluate(i => { window.pad.buttons[i].pressed = true }, index)
  await button(3)
  assert.equal((await advance(2))[0], 8, "controller Y opens the dungeon map")
  await page.evaluate(() => { window.pad.buttons[3].pressed = false })
  await advance(2)
  await button(13)
  await advance(2)
  await page.evaluate(() => { window.pad.buttons[13].pressed = false })
  await advance(2)
  await button(0)
  assert.equal((await advance(2))[0], 1)
  const onPad = await route()
  assert.deepEqual(onPad, onTouch, "the controller enters the same dungeon")
  await page.evaluate(() => { window.pad.axes[0] = -1; window.pad.buttons[0].pressed = false })
  await advance(4)
  await button(1)
  await advance(2)
  const pad = await sample()
  assert.ok(pad.x < 480 && pad.nova > 0)
  await button(9)
  assert.equal((await advance(2))[0], 3)
  await page.close()
  return { touch: moving, simulatedController: pad, touchDungeon: onTouch[2], controllerDungeon: onPad[2] }
}

// Watch one draft and a whole result, then take over at the next page's first draft.
export async function spectator(context, file, errors) {
  const page = await stepper(context, errors)
  const step = n => page.evaluate(n => {
    window.advance(n)
    const s = window.rendTest.snapshot()
    return [s[0], s[4]]
  }, n)
  const reach = goal => page.evaluate(goal => {
    let s = window.rendTest.snapshot()
    for (let i = 0; i < 4000 && s[0] !== goal; i++) {
      window.advance(4)
      s = window.rendTest.snapshot()
    }
    return [s[0], s[4]]
  }, goal)
  const demo = async () => {
    await ready(page, test(file) + "&demo")
    const [mode, age] = await reach(2)
    assert.equal(mode, 2)
    return age
  }
  assert.deepEqual(await step(94 - await demo()), [2, 94])
  assert.deepEqual(await step(1), [2, 95])
  assert.equal((await step(1))[0], 1, "the duelist missed its choice")
  const [mode, age] = await reach(5)
  assert.equal(mode, 5)
  const won = await page.evaluate(() => Array.from(window.rendTest.snapshot()))
  assert.deepEqual(await step(179 - age), [5, 179])
  assert.deepEqual(await step(1), [5, 180])
  assert.deepEqual(await step(1), [0, 0], "the demo did not restart")
  const stats = () => page.evaluate(() => window.rendTest.stats())
  assert.deepEqual([(await stats()).demo, (await stats()).recorded], [true, 0])
  await demo()
  await page.keyboard.press("Enter")
  assert.equal((await step(120))[0], 2, "the demo chose after a takeover")
  assert.equal((await stats()).demo, false)
  await page.keyboard.press("Digit1")
  assert.equal((await step(2))[0], 1)
  await page.close()
  return { ticks: won[3], perfectDodges: won[77], kills: won[32] }
}

async function baseline(page) {
  // Sample this browser's own idle callback rate in an empty tab.
  // No game, timers, overridden clock or expensive canvas work.
  return page.evaluate(() => new Promise(resolve => {
    let first, count = 0
    function frame(t) {
      if (first === undefined) first = t
      if (t - first >= 1500) resolve(count * 1000 / (t - first))
      else { count++; requestAnimationFrame(frame) }
    }
    requestAnimationFrame(frame)
  }))
}

async function cadence(context, file, errors) {
  const page = await context.newPage()
  page.on("pageerror", e => errors.push(e.message))
  const idle = await baseline(page)
  await ready(page, test(file) + "&demo")
  const stats = () => page.evaluate(() => ({ ...window.rendTest.stats(), ms: performance.now() }))
  await page.waitForFunction(() => window.rendTest.stats().ticks > 35)
  const a = await stats()
  await page.waitForFunction(start => performance.now() > start + 3500, a.ms)
  const b = await stats()
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => !window.rendTest.stats().demo)
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => window.rendTest.snapshot()[0] === 3, null, { timeout: 3000 })
  const seconds = (b.ms - a.ms) / 1000
  const fps = (b.frames - a.frames) / seconds, hz = (b.ticks - a.ticks) / seconds
  assert.ok(hz > 52 && hz < 68, "Real time ticks per second: " + hz)
  await page.close()
  const round = n => Math.round(n * 1000) / 1000
  return { idleCallbacksPerSecond: round(idle), seconds: round(seconds), frames: b.frames - a.frames, canvasFps: round(fps), tickHz: round(hz),
    meanWorkMs: round((b.workMs - a.workMs) / (b.frames - a.frames)) }
}

// Run the actual offline demo on requestAnimationFrame all the way to the
// verdict. Time consecutive combat frames only, as in the Mac trace.
async function showcase(context, file, dir, errors) {
  const page = await context.newPage()
  page.on("pageerror", e => errors.push(e.message))
  await ready(page, test(file))
  // A gesture enables audio while leaving control with the duelist.
  await page.keyboard.press("Shift")
  const trace = await page.evaluate(() => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Demo did not finish")), 180000)
    let last, then, frames = 0, ticks = 0, elapsed = 0, work = 0, maxVoices = 0, longest = 0
    const rooms = new Set()
    function sample(now) {
      const s = window.rendTest.snapshot()
      const cur = { ...window.rendTest.stats(), mode: s[0], combat: s[3], room: s[5] }
      maxVoices = Math.max(maxVoices, cur.voices)
      if (cur.mode === 1) {
        rooms.add(cur.room)
        if (last?.mode === 1 && last.room === cur.room) {
          frames += cur.frames - last.frames
          ticks += cur.combat - last.combat
          elapsed += now - then
          work += cur.workMs - last.workMs
          longest = Math.max(longest, now - then)
        }
      }
      if (cur.mode === 4 || cur.mode === 5) {
        clearTimeout(timeout)
        resolve({ mode: cur.mode, rooms: [...rooms], frames, ticks, elapsed, work, longest, maxVoices })
        return
      }
      then = now
      last = cur
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
  assert.equal(trace.mode, 5)
  assert.deepEqual(trace.rooms, [0, 1, 2, 3, 4])
  assert.ok(trace.frames > 0 && trace.ticks > 4000 && trace.elapsed > 0)
  // Freeze the winning screen in player mode before the next demo loop.
  await page.keyboard.press("Enter")
  const download = page.waitForEvent("download")
  await page.keyboard.press("KeyV")
  const path = join(dir, "duelist.rfr")
  await (await download).saveAs(path)
  await page.screenshot({ path: join(dir, "duelist.png") })
  await page.close()
  const saved = play(await machine(), { replay: openTape(readFileSync(path)) })
  assert.ok(saved.mode === "win" && saved.perfectDodges >= 10)
  const round = n => Math.round(n * 1000) / 1000
  return { frames: trace.frames, combatSeconds: round(trace.elapsed / 1000), maxVoices: trace.maxVoices,
    longestCallbackMs: round(trace.longest), canvasFps: round(1000 * trace.frames / trace.elapsed),
    tickHz: round(1000 * trace.ticks / trace.elapsed), meanWorkMs: round(trace.work / trace.frames),
    hash: saved.hash, kills: saved.kills, perfectDodges: saved.perfectDodges }
}

export async function browsers(dir, tape, { full = false, names = ["chromium", "webkit"] } = {}) {
  const playwright = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const file = await web(), playable = await web({ tape })
  const conservatory = full && readFileSync(join(dir, "agent/conservatory.rfr"))
  const stage = full && await web({ tape: conservatory })
  const result = {}
  for (const name of names) {
    const browser = await playwright[name].launch({ headless: true })
    try {
      const folder = join(dir, name)
      const context = await browser.newContext({ viewport: { width: 960, height: 540 }, hasTouch: true, offline: name === "chromium" })
      // WebKit's offline switch also rejects file:// navigation. Intercept
      // network traffic independently and fail on any attempted fetch.
      await context.route(/^https?:/, route => route.abort())
      const errors = []
      context.on("request", req => { if (/^https?:/.test(req.url())) errors.push(req.url()) })
      const manual = await controls(context, file, folder, errors)
      const profile = await persistence(context, file, folder, errors)
      const input = await devices(context, file, errors)
      const replay = await replayFile(context, playable, tape, folder, errors)
      const garden = full && await replayFile(context, stage, conservatory, folder, errors, "bloom-win.png")
      const practice = await lastLight(context, file, folder, errors)
      const echo = await turnTheEcho(context, folder, errors)
      const watched = await spectator(context, file, errors)
      const realtime = await cadence(context, file, errors)
      const demo = full && await showcase(context, await web({ demo: true }), folder, errors)
      assert.deepEqual(errors, [])
      result[name] = { version: browser.version(), manual, profile, input, replay, garden, practice, echo, watched, realtime, demo }
      writeFileSync(join(folder, "evidence.json"), JSON.stringify(result[name], null, 2) + "\n")
      console.log(name, JSON.stringify(result[name]))
    } finally { await browser.close() }
  }
  return result
}
