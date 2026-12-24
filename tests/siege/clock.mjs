// Exercise the portable meter independently of the siege and host refresh rate.
import assert from "node:assert/strict"
import { browserType } from "../../benchmarks/siege/visible.mjs"

const url = new URL("../../benchmarks/siege/clock.html", import.meta.url).href
for (const name of ["webkit", "chromium"]) {
  const browser = await browserType(name).launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, hasTouch: true })
    const errors = []
    page.on("pageerror", e => errors.push(e.message))
    page.on("request", req => { if (req.url().startsWith("http")) errors.push(req.url()) })
    await page.goto(url)
    const start = page.getByRole("button")
    await start.focus()
    await page.keyboard.press("Enter")
    await page.waitForSelector("tbody tr")
    assert.match(await page.locator("output").textContent(), /^\d+\.\d Hz over \d+ intervals/)
    await start.tap()
    await page.evaluate(() => window.dispatchEvent(new Event("blur")))
    assert.match(await page.locator("output").textContent(), /lost focus/)
    assert.equal(await page.locator("tbody tr").count(), 1)
    for (const hz of [30, 120, 60, 30, 120, 60]) {
      await page.evaluate(rate => {
        let n = 0
        window.requestAnimationFrame = fn => setTimeout(() => fn(n++ * 1000 / rate), 0)
        window.cancelAnimationFrame = id => clearTimeout(id)
      }, hz)
      await start.tap()
      await page.waitForSelector(".measuring", { state: "detached" })
      const cells = await page.locator("tbody tr:first-child td").allTextContents()
      assert.equal(Number(cells[1]), hz)
      assert.deepEqual(cells.slice(2), Array(3).fill((1000 / hz).toFixed(1)))
    }
    assert.deepEqual(await page.locator("tbody td:first-child").allTextContents(), ["7", "6", "5", "4", "3", "2"])
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.reload()
    assert.equal(await page.locator("tbody tr").count(), 0)
    assert.deepEqual(errors, [])
    console.log(name + " tested a real clock sample, focus loss, three known rates and history.")
  } finally {
    await browser.close()
  }
}
