// Test from the public controls through a downloaded, disconnected game.
import { chromium, webkit } from "playwright"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { strFromU8, unzipSync } from "fflate"
import { variant, projects } from "./public/edits.mjs"
process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
mkdirSync(".rend/site", { recursive: true })
const out = mkdtempSync(".rend/site/creator-proof-")
console.log(out)
for (const [b, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  // "chromium" or "webkit" runs that browser alone, so two servers can share the work.
  if (process.argv[2] && process.argv[2] !== b.name()) continue
  const browser = await b.launch()
  const phone = width < 600
  try {
    const options = {
      viewport: { width, height },
      hasTouch: phone,
      isMobile: phone,
      colorScheme: phone ? "light" : "dark",
      reducedMotion: "reduce",
    }
    const p = await browser.newPage(options)
    const errors = [],
      posts = []
    p.on("pageerror", (e) => errors.push(e.message))
    p.on("request", (r) => {
      if (r.method() !== "GET") posts.push(new URL(r.url()).pathname)
    })
    p.setDefaultTimeout(30000)
    const capture = (n) => p.screenshot({ path: out + "/" + width + "-" + n + ".png" })
    const hash = () => p.getAttribute("#cartStage canvas", "data-hash")
    const ready = async () => {
      await p.waitForSelector("#applyCart:enabled", { timeout: 46000 })
      assert.equal(await p.textContent("#cartError"), "")
    }
    const save = async (id) => {
      const [d] = await Promise.all([p.waitForEvent("download"), p.click("#" + id)])
      const path = out + "/" + width + "-" + d.suggestedFilename()
      await d.saveAs(path)
      return path
    }
    await p.goto(origin + "/play.html?game=foxfire")
    await p.waitForSelector('[data-mode="ready"]')
    await p.click("#editGame")
    await ready()
    await p.evaluate(() => document.fonts.ready)
    const hosted = (await p.getAttribute("#gameStudio", "data-studio")) === "public"
    assert.match(await p.innerText("#applyCart"), hosted ? /Apply preset/ : /Apply changes/)
    for (const name of ["foxfire", "driftline"]) {
      const fox = name === "foxfire"
      if (!fox) {
        await p.click('[data-project="driftline"]')
        await ready()
      }
      assert.equal(await p.getAttribute('[data-project="' + name + '"]', "aria-pressed"), "true")
      assert.match(await p.innerText("#cartTitle"), new RegExp(name, "i"))
      const original = await hash()
      const source = async (suffix) => await (await fetch(origin + "/art/" + name + suffix)).text()
      const stock = { rules: await source(".blood"), scene: await source("-scene.blood") }
      await p.locator("#build").evaluate((el) => el.scrollIntoView({ behavior: "instant" }))
      await capture(name + "-studio")
      assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
      assert((await p.locator("#cartEditor").boundingBox()).height < 700)
      const content = p.locator("#cartEditor .cm-content")
      const change = async (text) => {
        await content.click()
        await p.keyboard.press((process.platform === "darwin" ? "Meta" : "Control") + "+a")
        await p.keyboard.insertText(text)
        await p.click("#applyCart")
        await p.waitForSelector("#applyCart:enabled", { timeout: 46000 })
      }
      if (!hosted) {
        await p.click("#cartScene")
        const [, key, before] = projects[name].options[1]
        await change(stock[key].replace(before, "0x02ff39ff"))
        await ready()
        assert.notEqual(await hash(), original)
      }
      const working = await hash()
      await change("namespace " + name + "\nfn broken(")
      assert((await p.innerText("#cartError")).length > 8)
      assert.equal(await hash(), working)
      assert(await p.isDisabled("#exportCart"))
      await p.click("#editReset")
      await ready()
      assert.equal(await hash(), original)
      for (const button of ["editMotion", "editColor"]) {
        await p.click("#" + button)
        await ready()
        assert.equal(await p.getAttribute("#" + button, "aria-pressed"), "true")
      }
      assert.notEqual(await hash(), original)
      await p.click("#runCartTest")
      await p.waitForFunction(() => document.getElementById("cartReport").textContent.includes("/5 finished"))
      const combined = variant(name, stock, 3)
      const saved = unzipSync(readFileSync(await save("saveCart")))
      assert.equal(strFromU8(saved[name + "/src/" + projects[name].file]), combined.rules)
      assert.equal(strFromU8(saved[name + "/src/scene.blood"]), combined.scene)
      const path = await save("exportCart")
      const body = readFileSync(path, "utf8")
      const payload = JSON.parse(
        body.match(/<script id="packed" type="application\/json">([^<]+)<\/script>/)[1],
      )
      assert.equal(payload.name, name)
      if (hosted) {
        const expected = await fetch(origin + "/art/" + name + "-3.wasm")
        assert.deepEqual(Buffer.from(payload.wasm, "base64"), Buffer.from(await expected.arrayBuffer()))
      }
      const q = await browser.newPage(options)
      const fetched = []
      q.on("pageerror", (e) => errors.push(e.message))
      // WebKit's offline switch blocks file navigation as well as network.
      await q.route(/^https?:/i, (r) => {
        fetched.push(r.request().url())
        return r.abort()
      })
      await q.goto(pathToFileURL(path).href)
      await q.waitForSelector('[data-mode="ready"]')
      await q.click("#pilotStart")
      await q.waitForFunction(() => Number(document.getElementById("game").dataset.tick) > 35)
      if (phone) await q.tap(fox ? "#right" : "#left")
      else await q.keyboard.press(fox ? "Space" : "ArrowLeft")
      await q.waitForSelector('#game[data-agent="0"]')
      await q.click("#toggle")
      await q.waitForSelector('[data-mode="paused"]')
      await q.screenshot({ path: out + "/" + width + "-" + name + "-offline.png" })
      assert.deepEqual(fetched, [])
      await q.close()
      console.log(
        width,
        name,
        hosted ? "guided builds" : "local Blood compiler",
        "recovery, source, five bot runs, offline HTML and takeover passed",
      )
    }
    await p.click("#roundsLink")
    await p.waitForSelector("#workshop")
    assert.equal(await p.getAttribute("#advancedStudio", "aria-pressed"), "true")
    assert(await p.isVisible("#batch"))
    if (hosted) assert.deepEqual(posts, [])
    else assert(posts.includes("/compile-game"))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
