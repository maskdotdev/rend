// Run against an already started site. Keep recordings under .rend.
import { chromium, webkit } from "playwright"
import { execFileSync } from "node:child_process"
import { readFileSync, mkdtempSync } from "node:fs"
import { unzipSync, strFromU8 } from "fflate"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
const out = mkdtempSync(".rend/site/check-")
console.log(out)
for (const [engine, width, height] of [
  [chromium, 1440, 960],
  [webkit, 390, 844],
]) {
  const browser = await engine.launch()
  const p = await browser.newPage({
    viewport: { width, height },
    reducedMotion: "reduce",
    colorScheme: "light",
  })
  p.setDefaultTimeout(12000)
  const errors = []
  p.on("pageerror", (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  const grab = async (name) => p.screenshot({ path: out + "/" + width + "-" + name + ".png" })
  async function go(id) {
    await p.locator("#" + id).evaluate((e) => e.scrollIntoView({ behavior: "instant" }))
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  async function download(selector) {
    const [d] = await Promise.all([p.waitForEvent("download"), p.click(selector)])
    const path = out + "/" + width + "-" + d.suggestedFilename()
    await d.saveAs(path)
    return path
  }
  try {
    await p.goto(origin)
    await p.waitForSelector("#challenge:enabled")
    await p.evaluate(() => document.fonts.ready)
    await grab("home")
    const intro = (await p.innerText("#intro")).toLowerCase()
    assert.match(intro, /game engine/)
    assert.doesNotMatch(await p.innerText("h1"), /rend/i)
    assert.match(intro, /goal[\s\S]+steam and consoles/)
    await p.click("#platformLink")
    await p.waitForFunction(() => location.hash === "#mission")
    await p.waitForSelector("#jump:enabled")
    const goals = (await p.innerText("#mission")).toLowerCase()
    for (const pillar of [
      "coding agent",
      "same blood files",
      "10,000",
      "fork",
      "100,000",
      "roll back",
      "web & desktop",
      "mobile",
      "steam",
      "consoles",
    ])
      assert.ok(goals.includes(pillar), pillar)
    await p.waitForFunction(() => /[0-9]/.test(document.querySelector("#worldRate").textContent))
    await p.waitForFunction(() => /[0-9]/.test(document.querySelector("#realSize").textContent), null, {
      timeout: 120000,
    })
    await grab("goals")
    await p.click("#noJump")
    await p.waitForSelector('#lastHeart[data-branch="lost"]')
    assert.match(await p.innerText("#foxTick"), /275/)
    await p.click("#jump")
    await p.waitForSelector('#lastHeart[data-branch="saved"]')
    assert.match(await p.innerText("#heartCount"), /1/)
    await p.click("#terminalExample > summary")
    await p.waitForSelector("#playFork:enabled")
    for (const [button, outcome] of [
      ["#getLoss", "loss"],
      ["#getWin", "win"],
    ]) {
      const row = JSON.parse(execFileSync("./rend", ["replay", "quiver", await download(button)]))
      assert(row.verified && row.outcome === outcome && row.seed === 2)
    }
    await p.locator("#forkTime").press("Home")
    assert.equal(await p.textContent("#forkTick"), "Tick 0")
    await p.click("#playFork")
    await p.waitForFunction(() => document.querySelector("#forkTime").valueAsNumber > 57)
    await p.click("#playFork")
    await p.click("#protocol summary")
    assert.match(await p.textContent("#agentTask"), /\.\/rend fork quiver .+ --at 57/)
    await p.click("#protocol summary")
    await p.click("#platforms")
    await p.waitForSelector('#guide[open] [data-doc="ship"][aria-pressed="true"]')
    const coverage = await p.innerText("#lesson")
    for (const target of [
      "Windows",
      "macOS",
      "Linux",
      "iPhone",
      "Android",
      "Steam",
      "PlayStation",
      "Xbox",
      "Nintendo",
    ])
      assert(coverage.includes(target))
    await grab("platforms")
    await p.keyboard.press("Escape")
    const primary = p.locator("#intro .actions > :first-child")
    assert.equal(await primary.getAttribute("href"), "#build")
    await primary.click()
    await p.waitForFunction(() => location.hash === "#build")
    await p.waitForSelector("#applyCart:enabled")
    await p.click("#advancedStudio")
    await p.waitForSelector("#compile:enabled")
    const editor = await p.locator(".workbench").boundingBox()
    const tests = await p.locator(".journey").boundingBox()
    assert(editor.y + editor.height <= tests.y)
    await p.locator("#home").click()
    await p.waitForFunction(() => location.hash === "#top")
    await p.click("#challenge")
    await p.waitForSelector("#stage:visible")
    await p.click("#back")
    assert.equal(await p.getAttribute("html", "data-theme"), "light")
    await p.click("#theme")
    await p.waitForSelector('html[data-theme="dark"]')
    await p.reload()
    await p.waitForSelector("#challenge:enabled")
    assert.equal(await p.getAttribute("html", "data-theme"), "dark")
    await grab("night")
    await p.click("#strike")
    await p.waitForSelector("#fx:visible")
    await p.click("#fxClose")
    await p.click("#challenge")
    assert.equal(await p.textContent("#health"), "5 HP")
    await grab("playing")
    await p.keyboard.press("Escape")
    await p.locator("#scrub").press("Home")
    assert.equal(await p.textContent("#count"), "4,807")
    assert(await p.isVisible("#stage"))
    await p.click("#back")
    await p.click("#frameLink")
    await p.click("#back")
    if (width < 850) {
      await p.click("#menu")
      assert(await p.isVisible("nav"))
      await p.keyboard.press("Escape")
      assert(!(await p.isVisible("nav")))
    }
    console.log(width, "saved theme, sword, scrubber and thumbnail passed")
    await p.click("#watch")
    await p.waitForSelector("#end:visible")
    assert.equal(await p.textContent("#status"), "Defeat")
    await p.click("#retry")
    await p.click("#search")
    await p.waitForSelector("#forks .won")
    assert.equal(await p.locator("#forks button").count(), 8)
    assert.equal(await p.locator("#forks .tried").count(), 7)
    assert.equal(await p.textContent("#headline"), "1 of 8 wins.")
    assert.equal(await p.textContent("#status"), "8 tested")
    assert.equal(await p.textContent("#delta"), "1 of 8")
    await grab("eight")
    await p.click('[aria-label="Play west dodge"]')
    assert.equal(await p.isVisible("#forks"), false)
    await p.waitForSelector("#save:visible")
    assert.equal(await p.textContent("#status"), "Defeat")
    await p.click('[aria-label="Dodge northeast"]')
    await p.waitForFunction(() => document.querySelector("#status").textContent === "Victory")
    const file = await download("#save")
    const result = JSON.parse(execFileSync("./rend", ["replay", "riftfall", file]))
    assert(result.verified && result.outcome === "win" && result.metrics.health === 13)
    console.log(width, "fork and CLI replay verified")
    await p.click("#back")
    await go("siege")
    const f = p.frameLocator("#battle")
    await f.locator("#begin:enabled").waitFor()
    assert.equal(await f.locator("html").getAttribute("data-theme"), "dark")
    await f.locator('[data-zoom="1"][aria-pressed=true]').waitFor()
    await f.locator('[data-zoom="12"]').click()
    await f.locator('[data-zoom="12"][aria-pressed=true]').waitFor()
    await f.locator('[data-zoom="3"]').click()
    await f.locator('[data-zoom="3"][aria-pressed=true]').waitFor()
    await f.locator('[data-zoom="1"]').click()
    assert.equal(await f.locator("#armyTotal").textContent(), "100,000 fighters")
    await f.locator("#begin").click()
    await f.locator('[data-zoom="3"]').click()
    await f.locator('[data-key="arrowright"]').click()
    await f.locator('[data-zoom="1"]').click()
    await f.locator("#pan").waitFor({ state: "hidden" })
    if (width > 850) {
      assert(await f.locator("#battlebar").isHidden())
      await f.locator("#largeControls").click()
    }
    assert(await f.locator("#battlebar").isVisible())
    await f.locator('[data-key="3"]').click()
    await f.locator("#army").click()
    await f
      .locator("#help")
      .filter({ hasText: /1 casts?/ })
      .waitFor()
    await f
      .locator('[data-key="3"]')
      .filter({ hasText: /Frost [1-9]\d*s/ })
      .waitFor()
    await f.locator("#auto").click()
    await f.locator("#auto[aria-pressed=true]").waitFor()
    await f
      .locator("#elapsed")
      .filter({ hasText: /^0:\d\d$/ })
      .waitFor()
    assert(await f.locator("#clock").isVisible())
    assert.match(await f.locator("#gate").textContent(), /Gate [0-9,]+ HP/)
    assert.match(await f.locator("#slain").textContent(), /[0-9,]+ slain/)
    const crop = await f.locator("#army").evaluate((el) => {
      const full = el.getBoundingClientRect(),
        window = el.parentElement.getBoundingClientRect()
      return [
        Math.round((864 * (window.top - full.top)) / full.height),
        Math.round((864 * (full.bottom - window.bottom)) / full.height),
      ]
    })
    assert.deepEqual(crop, [112, 132])
    // Check the two counters in the same frame, after the first casualties.
    await f
      .locator("#returning")
      .filter({ hasText: /^[1-9]/ })
      .waitFor({ timeout: 40000 })
    const [alive, returning] = await f
      .locator("#roster")
      .evaluate((row) =>
        [...row.querySelectorAll("span")].map((el) => Number(el.textContent.replace(/[^0-9]/g, ""))),
      )
    assert(alive > 0 && returning > 0)
    assert.equal(alive + returning, 100000)
    await grab("siege")
    await f.locator('[data-key="z"]').click()
    await f
      .locator("#help")
      .filter({ hasText: /paused/ })
      .waitFor()
    await f.locator('[data-key="r"]').click()
    await f.locator("#begin:visible").waitFor()
    await p.click("#commandSiege")
    await f.locator("#opening").waitFor({ state: "hidden" })
    await f.locator('[data-key="r"]').click()
    console.log(width, "siege roster, zoom, pan, cast, agent and rewind passed")
    await go("agents")
    await p.waitForSelector("#compare:enabled")
    assert.match(await p.textContent("#finding"), /35,416/)
    assert.match(await p.textContent("#finding"), /Rush won 7 of 1,000 runs. Duelist won 1,000/)
    await p.selectOption("#policyA", "scout")
    await p.selectOption("#runs", "100")
    await p.fill("#first", "46")
    await p.click("#compare")
    await p.waitForFunction(() => document.querySelector("#seed").value === "46")
    if (width < 620) {
      await p.click("[data-side=b]")
      assert((await p.isVisible("#right")) && !(await p.isVisible("#left")))
      await p.click("[data-side=both]")
    }
    await p.click("#next")
    assert.equal(await p.inputValue("#seed"), "47")
    await p.click("#match")
    await p.waitForFunction(() => Number(document.querySelector("#seek").value) > 648)
    await p.click("#match")
    await p.click("#widest")
    const run = await download("#runA")
    const fromCLI = JSON.parse(execFileSync("./rend", ["replay", "riftfall", run]))
    assert(fromCLI.verified && fromCLI.seed === Number(await p.inputValue("#seed")))
    await grab("agents")
    assert.equal(JSON.parse(readFileSync(await download("#reports")))[0].rows.length, 100)
    console.log(width, "agent comparison and playback passed")
    await go("lab")
    await p.waitForSelector("#saveBench:enabled")
    async function scrubSamples() {
      await p.locator("#sample").press("Home")
      await p.waitForFunction(() => document.querySelector("#sampleTick").textContent === "Sample 1 / 120")
      const frame = () => p.locator("#sampleFrame").evaluate((c) => c.toDataURL())
      const first = await frame()
      await p.locator("#sample").press("End")
      await p.waitForFunction(() => document.querySelector("#sampleTick").textContent === "Sample 120 / 120")
      assert.notEqual(first, await frame())
      const last = await frame()
      const metrics = await p.innerText("#numbers")
      await p.check("#skipFirst")
      assert.equal(await p.locator("#plot rect").count(), 119)
      assert.match(await p.textContent("#samples"), /2–120/)
      await p.locator("#sample").press("Home")
      await p.waitForFunction(() => document.querySelector("#sampleTick").textContent === "Sample 2 / 120")
      await p.locator("#sample").press("End")
      await p.waitForFunction(() => document.querySelector("#sampleTick").textContent === "Sample 120 / 120")
      assert.equal(last, await frame())
      assert.equal(metrics, await p.innerText("#numbers"))
      await p.uncheck("#skipFirst")
      assert.equal(await p.locator("#plot rect").count(), 120)
      assert.equal(await p.textContent("#labError"), "")
    }
    await scrubSamples()
    await grab("lab")
    await p.click('[data-game="quiver"]')
    await p.waitForSelector("#saveBench:enabled")
    await scrubSamples()
    for (const title of ["foxfire", "driftline"]) {
      await p.click('[data-game="' + title + '"]')
      await p.waitForSelector("#saveBench:enabled")
      await p.waitForSelector("#packetSample canvas:visible")
      assert.equal(await p.innerText("#labError"), "")
      for (const [key, n] of [
        ["Home", 1],
        ["End", 120],
      ]) {
        await p.locator("#sample").press(key)
        await p.waitForFunction(
          (n) => document.getElementById("sampleTick").textContent === "Sample " + n + " / 120",
          n,
        )
        assert.equal(await p.innerText("#labError"), "")
        assert.match(await p.getAttribute("#sampleTime", "title"), /draw packets/)
      }
      assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
      await grab(title + "-benchmark")
    }
    const readings = JSON.parse(readFileSync(await download("#saveBench")))
    for (const key of ["riftfall", "quiver", "foxfire", "driftline"])
      assert(readings[key].ticks > 0 && readings[key].timesMs.length === 120)
    console.log(width, "four benchmarks and frame inspections passed")
    await go("build")
    await p.click("#advancedStudio")
    await p.waitForSelector("#compile:enabled")
    const linesFit = () =>
      p
        .locator("#editor .cm-scroller")
        .evaluate((e) => e.scrollLeft === 0 && e.scrollWidth <= e.clientWidth + 1)
    assert(await linesFit(), "Code should wrap inside the editor")
    if (width < 620)
      assert((await p.locator("#quiver").boundingBox()).y < (await p.locator("#editor").boundingBox()).y)
    // CodeMirror virtualizes its visible DOM. Compare the actual source files.
    const source = async () => unzipSync(readFileSync(await download("#project")))
    const beforeTheme = await source()
    await p.click("#theme")
    await p.waitForSelector('html[data-theme="light"]')
    assert.deepEqual(await source(), beforeTheme)
    const pixels = () => p.locator("#quiver").evaluate((c) => c.toDataURL())
    const before = await pixels()
    await p.click("#blue")
    await p.waitForSelector("#compile:enabled", { timeout: 35000 })
    assert.equal(await p.textContent("#buildError"), "")
    const changed = await pixels()
    assert.notEqual(before, changed)
    await p.click("#testAgents")
    await p.waitForFunction(() => document.querySelector("#summary").textContent.includes("/100"))
    await grab("editor")
    const entries = unzipSync(readFileSync(await download("#project")))
    assert.match(strFromU8(entries["quiver/src/view.blood"]), /0x061837/)
    await p.locator("#editor .cm-content").click()
    await p.keyboard.press("Meta+Home")
    await p.keyboard.insertText("!!!invalid!!!")
    await p.click("#compile")
    await p.waitForSelector("#compile:enabled", { timeout: 35000 })
    assert((await p.textContent("#buildError")).length > 0)
    assert.equal(await pixels(), changed)
    assert(await linesFit(), "An invalid edit should not hide the beginning of a line")
    await p.click("#pilot")
    await p.waitForFunction(() => document.querySelector("#quiverState").textContent.includes("1 shot"))
    console.log(width, "source compile, tests, download, build recovery and play passed")
    assert.deepEqual(errors, [])
  } catch (e) {
    await grab("failure")
    console.log(await p.locator(".error").allTextContents())
    throw e
  } finally {
    await browser.close()
  }
}
