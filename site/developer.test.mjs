// Exercise the real server. No request stubs or simulated game results.
import { chromium, webkit } from "playwright"
import { execFileSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const dir = mkdtempSync(".rend/site/studio-")
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
console.log(dir)
for (const [engine, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  const b = await engine.launch(),
    p = await b.newPage({
      viewport: { width, height },
      colorScheme: width === 390 ? "light" : "dark",
      reducedMotion: "reduce",
    })
  p.setDefaultTimeout(35000)
  const errors = []
  p.on("pageerror", (e) => errors.push(e.message))
  const capture = async (label) => {
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await p.screenshot({ path: dir + "/" + width + "-" + label + ".png" })
  }
  // A static release can finish ten downloads in under one second. Space
  // the next click so Chromium can deliver its download event as well.
  const downloads = []
  const save = async (selector) => {
    if (downloads.length === 10) {
      const remaining = 1150 - (performance.now() - downloads.shift())
      if (remaining > 0) await p.waitForTimeout(remaining)
    }
    const [d] = await Promise.all([p.waitForEvent("download"), p.click(selector)])
    const path =
      dir + "/" + width + "-" + (selector.startsWith("#packages ") ? "stock-" : "") + d.suggestedFilename()
    await d.saveAs(path)
    downloads.push(performance.now())
    return path
  }
  try {
    await p.goto(origin)
    await p.evaluate(() => document.fonts.ready)
    await capture("home")
    await p.click(".quick")
    for (const doc of ["blood", "engine", "ship", "start"]) {
      await p.click('[data-doc="' + doc + '"]')
      assert((await p.textContent("#lesson")).length > 130)
    }
    await capture("guide")
    assert.match(await p.innerText("#lesson"), /Foxfire.*Lower gravity/)
    await p.click("#toStudio")
    await p.waitForSelector("#applyCart:enabled")
    assert.equal(await p.getAttribute('[data-project="foxfire"]', "aria-pressed"), "true")
    await p.click("#diagnose")
    await p.waitForSelector("#saveCase:visible")
    const file = await save("#saveCase")
    const verdict = JSON.parse(execFileSync("./rend", ["retry", file, "--repeat", "100", "--json"]))
    assert(verdict.assertion_passed && verdict.repeats === 100 && verdict.count === 3)
    await capture("diagnose")
    assert.deepEqual(errors, [])
    console.log(width, "guide and case retry passed")
  } catch (e) {
    console.log(
      errors,
      await p.textContent("#diagnosis"),
    )
    await p.screenshot({ path: dir + "/" + width + "-failure.png" })
    throw e
  } finally {
    await b.close()
  }
}
