// Start from the real homepage, with no test mode or scripted game state.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "playwright"
import { readProject } from "../tools/export/project.mjs"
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
    const errors = []
    const shot = (name) => p.screenshot({ path: dir + "/" + width + "-" + name + ".png" })
    p.on("pageerror", (e) => errors.push(e.message))
    await p.goto(origin, { waitUntil: "networkidle" })
    const launch = p.getByRole("link", { name: "Play Riftfall", exact: true })
    await launch.click()
    await p.waitForURL("**/riftfall.html")
    await p.waitForFunction(
      () =>
        !document.getElementById("bundle") &&
        !document.getElementById("failure").textContent &&
        document.getElementById("game").getContext("2d").getImageData(160, 290, 1, 1).data[0] > 0,
    )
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
  } finally {
    await browser.close()
  }
}
