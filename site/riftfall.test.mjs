// Start from the real homepage, with no test mode or scripted game state.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "playwright"
import { readProject } from "../tools/export/project.mjs"
import { decodePng } from "../tools/lib/png.mjs"
import { tapeCodec } from "../tools/pixels/tape.mjs"
process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
mkdirSync(".rend/site", { recursive: true })
const dir = mkdtempSync(".rend/site/riftfall-check-")
console.log(dir)
const { openTape } = tapeCodec(readProject("riftfall"))
for (const [engine, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  const browser = await engine.launch()
  try {
    const phone = width < 600
    const p = await browser.newPage({ viewport: { width, height }, isMobile: phone, hasTouch: phone })
    p.setDefaultTimeout(18000)
    const errors = [], pixelsRequests = []
    p.on("request", (r) => {
      const path = new URL(r.url()).pathname
      if (path.startsWith("/riftfall-pixels")) pixelsRequests.push(path)
    })
    const shot = (name) => p.screenshot({ path: dir + "/" + width + "-" + name + ".png" })
    p.on("pageerror", (e) => errors.push(e.message))
    await p.goto(origin, { waitUntil: "networkidle" })
    const launch = p.getByRole("link", { name: "Play Riftfall", exact: true })
    await launch.click()
    await p.waitForURL("**/riftfall.html")
    const inline = await p.request.get(origin + "/riftfall.json")
    assert.equal((await inline.json()).project.renderer, "pixels")
    await p.waitForFunction(() => !document.getElementById("bundle"))
    // The browser may discard a WebGL drawing buffer as soon as it presents.
    // Check the composited game, independently of the canvas implementation.
    const game = p.locator("#game")
    const deadline = Date.now() + 18000
    for (;;) {
      assert.equal(await p.textContent("#failure"), "")
      const { data } = decodePng(await game.screenshot())
      let lit = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 120) ++lit
      if (lit > data.length / 400) break
      assert(Date.now() < deadline, "The game never displayed its menu")
    }
    assert(await game.evaluate((c) => Boolean(c.getContext("webgl2"))))
    await shot("menu")
    if (phone) {
      const rect = await p.locator("#game").boundingBox()
      await p.touchscreen.tap(rect.x + rect.width / 6, rect.y + (rect.height * 295) / 540)
      await p.waitForTimeout(160)
      // Simulated contacts exercise real DOM pointer capture on the thumbstick.
      const stick = await p.locator(".stick").boundingBox()
      await p.mouse.move(stick.x + stick.width / 2, stick.y + stick.height / 2)
      await p.mouse.down()
      await p.mouse.move(stick.x + stick.width * 0.85, stick.y + stick.height / 2)
      await p.waitForTimeout(250)
      await p.mouse.up()
      await p.locator('[data-code="KeyZ"]').tap()
      await p.waitForTimeout(100)
    } else {
      await p.keyboard.press("Enter")
      await p.waitForTimeout(120)
      await p.keyboard.down("KeyD")
      await p.keyboard.down("KeyZ")
      await p.waitForTimeout(315)
      await p.keyboard.up("KeyZ")
      await p.keyboard.up("KeyD")
    }
    await shot("fighting")
    if (phone) await p.locator('[data-code="Escape"]').tap()
    else await p.keyboard.press("Escape")
    await p.waitForTimeout(120)
    const [download] = await Promise.all([
      p.waitForEvent("download"),
      phone ? p.locator('[data-code="KeyV"]').tap() : p.keyboard.press("KeyV"),
    ])
    const file = dir + "/" + width + ".rfr"
    await download.saveAs(file)
    const run = openTape(readFileSync(file))
    const keys = Array.from({ length: run.length }, (_, i) => run.at(i)[0])
    assert(
      keys.some((k) => k & 2) && keys.some((k) => k & 16),
      "The game must record both movement and combat",
    )
    if (!process.env.REND_BROWSER_ONLY) {
      const result = JSON.parse(execFileSync("./rend", ["replay", "riftfall", file]))
      assert(result.verified && result.metrics.mode === 3 && result.metrics.ticks > 0, JSON.stringify(result))
    }
    if (phone) {
      await p.setViewportSize({ width: 844, height: 390 })
      await shot("landscape")
      const rect = await p.locator("#game").boundingBox()
      assert(rect.height > 375 && rect.width > 670)
      await p.setViewportSize({ width, height })
    }
    await p.getByRole("link", { name: "Boss replay", exact: false }).click()
    await p.waitForSelector("#stage:visible")
    assert.equal(await p.textContent("#health"), "5 HP")
    await p.click("#back")
    assert(await launch.isVisible())
    assert.deepEqual(errors, [])
    console.log(
      engine.name(),
      width,
      "full game, movement, strike, pause, replay and separate dodge challenge passed",
    )
    // Simulate a browser with a 2D canvas but no WebGL. Its low-memory player
    // must be a separate request, and still be able to produce a real tape.
    assert.equal(pixelsRequests.length, 0)
    await p.addInitScript(() => {
      const context = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        return kind === "webgl2" ? null : context.call(this, kind, ...args)
      }
    })
    await p.goto(origin + "/riftfall.html")
    await p.waitForSelector("#failure:visible")
    assert.match(await p.textContent("#failure"), /WebGL 2/)
    const fallback = p.getByRole("link", { name: "Play with Pixels" })
    assert(await fallback.isVisible(), "No Pixels link after WebGL failed")
    assert.equal(pixelsRequests.length, 0)
    await shot("without-webgl")
    await fallback.click()
    await p.waitForURL("**/riftfall-pixels.html")
    await p.waitForFunction(() => !document.getElementById("bundle"))
    await p.waitForFunction(() => {
      const canvas = document.getElementById("game"), ctx = canvas.getContext("2d")
      return ctx?.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 !== 3 && v > 128)
    })
    assert.equal(await p.textContent("#failure"), "")
    assert(!(await fallback.isVisible()))
    assert(pixelsRequests.some((path) => path.endsWith(".mjs")))
    if (phone) await p.locator('[data-code="Enter"]').tap()
    else await p.keyboard.press("Enter")
    await p.waitForTimeout(350)
    const [saved] = await Promise.all([
      p.waitForEvent("download"),
      phone ? p.locator('[data-code="KeyV"]').tap() : p.keyboard.press("KeyV"),
    ])
    const second = dir + "/" + width + "-pixels.rfr"
    await saved.saveAs(second)
    const replay = openTape(readFileSync(second))
    assert(replay.length > 0)
    if (!process.env.REND_BROWSER_ONLY) {
      const replayed = JSON.parse(execFileSync("./rend", ["replay", "riftfall", second]))
      assert(replayed.verified && replayed.metrics.ticks > 0)
    }
    await shot("pixels")
    assert.deepEqual(errors, [])
    console.log(engine.name(), width, "Pixels fallback and replay passed")
  } finally {
    await browser.close()
  }
}
