import { chromium, webkit } from "playwright"
import { createHash } from "node:crypto"
import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
const base = process.env.REND_SITE_URL || "http://127.0.0.1:8789"
const kit = readFileSync(new URL("../../.rend/site/release/Rend-Studio.zip", import.meta.url))
const hash = (data) => createHash("sha256").update(data).digest("hex")
for (const [engine, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" })
    const errors = [],
      posts = [],
      downloads = []
    page.on("pageerror", (e) => errors.push(e.message))
    page.on("request", (r) => {
      if (r.method() !== "GET") posts.push(new URL(r.url()).pathname)
    })
    page.on("download", (d) => downloads.push(d.suggestedFilename()))
    page.setDefaultTimeout(18000)
    await page.goto(base + "/#build")
    const local = page.locator('.kitLinks a[href="/Rend-Studio.zip"]')
    assert((await local.innerText()).includes((kit.length / 1e6).toFixed(1) + " MB"))
    const setup = page.locator("#kitSetup")
    await setup.locator("summary").click()
    assert.match(await setup.innerText(), /START HERE.md/)
    assert.match(await setup.innerText(), /wasm-ld/)
    assert.match(await setup.innerText(), /\.\/studio --check/)
    assert.match(await setup.innerText(), /Windows/)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await setup.locator("summary").click()
    const [archive] = await Promise.all([page.waitForEvent("download"), local.click()])
    assert.equal(archive.suggestedFilename(), "Rend-Studio.zip")
    assert.equal(await archive.failure(), null)
    assert.equal(hash(readFileSync(await archive.path())), hash(kit))
    assert.deepEqual(downloads.splice(0), ["Rend-Studio.zip"])
    console.log(width, "Studio setup, advertised size and kit download verified")
    assert.deepEqual(posts, [])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
