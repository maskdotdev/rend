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
    await page.goto(base + "/#lab")
    const link = page.locator('#packages a[href="/Quiver.html"]')
    await link.waitFor()
    const { builds } = await page.evaluate(() => fetch("/platforms.json").then((r) => r.json()))
    // A bad file in the browser test only. It must not become a download.
    await page.route("**/Quiver.html", (r) => r.fulfill({ status: 200, body: "unrelated document" }), {
      times: 1,
    })
    await link.click()
    await page.locator("#downloadStatus:visible").waitFor()
    assert.match(await page.innerText("#downloadStatus"), /retry/)
    assert.deepEqual(downloads, [])
    for (const name of ["Quiver.html", "Quiver.zip", "Quiver.html"]) {
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        page.locator('#packages a[href="/' + name + '"]').click(),
      ])
      assert.equal(file.suggestedFilename(), name)
      assert.equal(await file.failure(), null)
      assert.equal(
        hash(readFileSync(await file.path())),
        builds.find((row) => row.target === (name.endsWith(".zip") ? "macos" : "web")).sha256,
      )
      assert(await page.isHidden("#downloadStatus"))
    }
    assert.deepEqual(posts, [])
    assert.deepEqual(errors, [])
    console.log(width, "mismatched file rejected, retry succeeded, web and Mac downloads match the receipts")
  } finally {
    await browser.close()
  }
}
