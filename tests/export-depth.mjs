// Inspect the two file:// downloads produced by benchmarks/perspective/build.mjs.
// Usage: node tests/export-depth.mjs [folder] [screenshot-directory]
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)
const drivers = require(require.resolve("playwright", { paths: [resolve(".rend/qa"), process.cwd()] }))
const folder = resolve(process.argv[2] || ".rend/perspective")
const shots = process.argv[3]
if (shots) mkdirSync(shots, { recursive: true })
const viewport = { width: 960, height: 540 }

// Count the lit pixels of the beach and read the bright lettering on the two counters.
// Use the composited screenshot so a broken or unpresented GL buffer cannot pass.
async function inspect(viewer, png) {
  return viewer.evaluate(async data => {
    const image = new Image()
    image.src = "data:image/png;base64," + data
    await image.decode()
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext("2d")
    ctx.drawImage(image, 0, 0)
    const { data: pixels } = ctx.getImageData(0, 0, 960, 540)
    let beach = 0, letters = ""
    for (let y = 0; y < 540; y++) {
      for (let x = 0; x < 960; x++) {
        const i = (y * 960 + x) * 4
        if (y >= 290 && y < 405 && pixels[i + 1] > 140) beach++
        if (y >= 18 && y < 54 && ((x >= 24 && x < 184) || (x >= 642 && x < 801))) {
          letters += pixels[i] > 235 && pixels[i + 1] > 160 ? "1" : "0"
        }
      }
    }
    return { beach, letters }
  }, png.toString("base64"))
}

for (const name of ["chromium", "webkit"]) {
  const options = process.platform === "darwin" ? { channel: "chromium" } : { args: ["--enable-unsafe-swiftshader"] }
  const browser = await drivers[name].launch(name === "chromium" ? options : {})
  try {
    const viewer = await browser.newPage()
    const page = await browser.newPage({ viewport, hasTouch: true })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.route(/^https?:/, route => { errors.push(route.request().url()); return route.abort() })
    const open = async file => {
      await page.goto(pathToFileURL(join(folder, file)).href)
      await page.locator("#status").waitFor({ state: "hidden", timeout: 15_000 })
    }
    const sample = async label => {
      await page.evaluate(() => new Promise(done => {
        let n = 0
        function frame() { if (++n < 8) requestAnimationFrame(frame); else done() }
        requestAnimationFrame(frame)
      }))
      const path = shots && join(shots, `${name}-${label}.png`)
      return inspect(viewer, await page.screenshot({ path }))
    }
    await open("Sunskip.html")
    const flat = await sample("plain")
    assert(flat.letters.includes("1111"), "no score in the 2D game")
    await open("Sunskip-Depth.html")
    const depth = await page.evaluate(() => {
      const gl = document.querySelector("canvas").getContext("webgl2")
      return gl.isEnabled(gl.DEPTH_TEST) ? gl.getParameter(gl.DEPTH_BITS) : 0
    })
    assert(depth >= 16, "the mesh needs a working depth buffer")
    const scene = await sample("diorama")
    assert(scene.letters === flat.letters, "the perspective camera moved the HUD")
    assert(scene.beach > 40_000, "the beach is missing")
    // With no depth test the distant sea, submitted last, covers the foreground.
    const toggle = enabled => page.evaluate(on => {
      const gl = document.querySelector("canvas").getContext("webgl2")
      if (on) gl.enable(gl.DEPTH_TEST)
      else gl.disable(gl.DEPTH_TEST)
    }, enabled)
    await toggle(false)
    const obscured = await sample("depth-off")
    assert(obscured.beach < scene.beach / 3, "turning depth testing off did not hide the beach")
    assert(obscured.letters === flat.letters, "the HUD disappeared with the beach")
    await toggle(true)
    assert((await sample("depth-on")).beach > 40_000, "the beach did not come back")
    const state = () => page.evaluate(() => JSON.parse(localStorage.getItem("org.rend.sunskip.checkpoint")))
    await page.keyboard.press("Space")
    assert.equal((await state())[6], 1, "Space should start a run")
    await sleep(150)
    await page.touchscreen.tap(480, 240)
    assert((await state())[11] > 0, "a tap should lift the sandpiper")
    await sample("jump")
    assert.deepEqual(errors, [])
    console.log(`${name} ${browser.version()} · ${depth}-bit depth · lit pixels ${scene.beach} → ${obscured.beach} · matched HUD and jump`)
  } finally {
    await browser.close()
  }
}
