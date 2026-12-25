import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "playwright"
import { createGame, frameHash, INPUT_WORDS } from "../platform/web/game.mjs"

process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
mkdirSync(".rend/site", { recursive: true })
const folder = mkdtempSync(".rend/site/clash-proof-")
console.log(folder)
const module = await (await fetch(origin + "/clash.wasm")).arrayBuffer()
const game = await createGame(module)
assert(game.canStep)
const input = new Uint32Array(INPUT_WORDS)
let count = 0
function send(ticks, operation = 0, x = 0, y = 0, pointer = 0) {
  input.set([2, ticks, operation, x, y, pointer, input[9], 0])
  const header = game.step(input).slice()
  const output = game.frame(input)
  header[32] = output[32]
  assert.deepEqual(header, output.subarray(0, 40))
  input.set(output.subarray(0, 32), 8)
  count++
  return frameHash(output)
}
send(0)
const records = new Map()
for (let tick = 1; tick <= 600; tick++) {
  const hash = send(1)
  if (tick === 78) assert.equal(input[10], 1)
  if (tick === 109 || tick === 308) records.set(input.slice(), hash)
}
for (const [record, hash] of records) {
  input.set(record)
  assert.equal(send(0), hash)
}
send(0, 4)
send(0, 10)
for (let i = 0; i < 5; i++) {
  for (let t = 0; t < 78; t++) send(1)
  send(0, 1, 493, 233, 5)
  send(0, 2, 493, 233, 5)
  assert.equal(input[10], i + 1)
  for (let t = 0; t < 42; t++) send(1)
}
assert.equal(input[11], 2)
assert.equal(input[10], 5)
send(0, 11, 200, 80, 200)
const tuned = send(0)
assert.notEqual(tuned, send(0, 11, 0, 0, 0))
input[6] = 123
assert.throws(() => game.frame(input), /stale input/)
input[6] = 600
input[39] = 1
assert.throws(() => game.step(input), /invalid checkpoint/)
game.destroy()
console.log(
  module.byteLength +
    " bytes · " +
    count +
    " matching Blood/Wasm frames and headless steps, two exact seeks, perfect parries and invalid input checks",
)

for (const [browser, width, height, theme] of [
  [chromium, 1440, 900, "dark"],
  [webkit, 390, 844, "light"],
]) {
  const b = await browser.launch()
  const p = await b.newPage({ viewport: { width, height }, colorScheme: theme })
  const errors = [],
    fetched = []
  p.on("pageerror", (e) => errors.push(e.message))
  p.on("request", (r) => {
    if (r.url().includes("/art/") || r.url().includes("/clash.wasm")) fetched.push(r.url())
  })
  p.setDefaultTimeout(12000)
  const grab = async (label) => p.screenshot({ path: folder + "/" + width + "-" + label + ".png" })
  const hash = () => p.locator("#gpuStatus").textContent()
  try {
    await p.goto(origin)
    await p.waitForFunction(() => document.getElementById("clashTick").textContent.match(/[1-9]/))
    const first = await p.textContent("#clashTick")
    await p.waitForFunction((first) => document.getElementById("clashTick").textContent !== first, first)
    await grab("live")
    await p.click("#strike")
    await p.waitForSelector("#fx:visible")
    await p.locator("#wipe").press("Home")
    await p.locator("#wipe").press("ArrowRight")
    await p.waitForSelector("#curtain:visible")
    await p.locator("#wipe").press("End")
    assert.equal(await p.isVisible("#curtain"), false)
    await p.click("#parry")
    await p.waitForSelector("#clashHint:visible")
    await grab("challenge")
    await p.click("#leaveClash")
    await p.click("#fxClose")
    await p.click("#lighting")
    const loaded = fetched.filter((u) => !u.includes("/foxfire") && !u.includes("/driftline")).length
    // Pause on the first controllable tick. Use only the site's controls, not
    // internal game state, to repeat the last second and then change a blow.
    await p.evaluate(() => {
      document.querySelector("#parry").click()
      document.querySelector("#freeze").click()
    })
    const advance = (n) =>
      p.evaluate((n) => {
        const next = document.getElementById("stepClash")
        for (let i = 0; i < n; i++) next.click()
      }, n)
    assert.match(await p.textContent("#clashTick"), /000/)
    await advance(78)
    const gold = await hash()
    await grab("align")
    await p.locator("#parry").click()
    assert.match(await p.innerText("#clashState"), /1\/5/)
    await advance(60)
    const saved = await hash()
    await p.click("#rewindClash")
    assert.match(await p.textContent("#clashTick"), /078/)
    assert.notEqual(gold, await hash())
    await advance(60)
    assert.equal(await hash(), saved)
    await p.locator("#hue").press("Home")
    const warm = await hash()
    await grab("ember")
    await p.locator("#hue").press("End")
    assert.notEqual(warm, await hash())
    await grab("gold")
    await p.locator("#sparks").press("End")
    await p.locator("#glow").press("End")
    await p.click("#fxReset")
    assert.equal(await hash(), saved)
    assert.equal(
      fetched.filter((u) => !u.includes("/foxfire") && !u.includes("/driftline")).length,
      loaded,
      "Sliders refetched a texture, shader or game",
    )
    await p.click("#fxClose")
    await p.click("#theme")
    const other = theme === "light" ? "dark" : "light"
    await p.waitForSelector('html[data-theme="' + other + '"] #renderLayer:visible')
    await p.click("#lighting")
    assert.equal(await hash(), saved)
    for (const key of ["Home", "End"]) {
      await p.locator("#hue").press(key)
      await grab(other + "-" + key)
    }
    assert.equal(fetched.filter((u) => u.endsWith("/clash.wasm")).length, 1)
    assert.equal(fetched.filter((u) => u.endsWith("/art/stage.frag")).length, 1)
    for (const sky of ["night", "day"]) {
      assert.equal(fetched.filter((u) => u.endsWith("/art/" + sky + ".webp")).length, 1)
      assert(!fetched.some((u) => u.endsWith("/art/" + sky + ".png")), "Redundant background transfer")
    }
    const lost = await p.evaluate(() => {
      const ext = document.querySelector("#embers").getContext("webgl2").getExtension("WEBGL_lose_context")
      if (!ext) return false
      ext.loseContext()
      window.restoreClashForTest = () => ext.restoreContext()
      return true
    })
    if (lost) {
      await p.waitForSelector("#renderLayer[hidden]", { state: "attached" })
      assert(await p.isVisible(".sheet"))
      assert(await p.isEnabled("#take"))
      await grab("fallback")
      await p.evaluate(() => window.restoreClashForTest())
      await p.waitForSelector("#renderLayer:visible")
      assert.match(await p.innerText("#clashState"), /1\/5/)
    }
    if (browser === chromium) {
      // One tick, then five ticks per frame. This never lands on a multiple
      // of five. The counter still has to keep up with the game.
      const slow = await b.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "dark" })
      await slow.clock.install({ time: new Date("2026-01-01T12:00:00Z") })
      await slow.clock.pauseAt(new Date("2026-01-01T12:00:02Z"))
      await slow.goto(origin)
      await slow.waitForSelector("#strike:enabled")
      for (const ms of [25, 83, 83, 84, 83, 83, 84, 83, 83, 84]) await slow.clock.fastForward(ms)
      const shown = await slow.textContent("#clashTick")
      await slow.locator("#lighting").evaluate((button) => button.click())
      const actual = await slow.textContent("#clashTick")
      assert.equal(actual, "Tick 046")
      assert.equal(shown, actual, "The counter fell behind between slow frames.")
      console.log("Slow frames, counter and inspector agree at", shown)
      await slow.close()
    }
    assert.deepEqual(errors, [])
    console.log(
      width,
      theme,
      "live, parry, single steps, 60-tick rewind, both light extremes, unchanged asset fetch counts, theme retention, context loss/recovery",
      lost,
    )
  } catch (error) {
    await grab("failure")
    console.log(errors, await hash(), await p.innerText(".sceneBar"))
    throw error
  } finally {
    await b.close()
  }
}
