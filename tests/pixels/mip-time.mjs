// node tests/pixels/mip-time.mjs [local-2048x2048.webp|local-2048x2048.png] [title-ms] [--adaptive | --startup] [--completion] [--slow-cpu] [--production]
// --startup isolates adaptive pages in a new browser process per sample.
// --completion fences the title, left sprite, first pair and refined pair.
// --full-texture shows all of the 2048² page instead of the 8² timing crop.
// --production runs without ?test. Observe the actual quad uploads on a resizing, non-preserved canvas.
// --device-page [title-ms] writes one private offline page with the same
// production measurement and checks. Open it directly on the test device.
// With a zero title interval send input as soon as the player attaches,
// before a pending shader can stall the first browser automation callback.
// --slow-cpu runs only Chromium with 4x CPU throttling and its regular
// GPU backend. Check the reported renderer before interpreting the run.
// No network. Measure the actual exported player from a key press, including
// the wait for the next game step. A WebGL submission isn't scan-out.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { extname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { checkSample, installMeter, play } from "./mip-meter.mjs"

function sample() {
  const data = Buffer.alloc(2048 * 2048 * 4)
  for (let y = 0; y < 2048; y++) for (let x = 0; x < 2048; x++) {
    data.set([x >>> 3, y >>> 3, (x ^ y) & 255, (x + y) & 255], 4 * (y * 2048 + x))
  }
  return encodePng({ width: 2048, height: 2048, data })
}

// Render the report only after timing. No server, storage, or second draw
// path. The ordinary export and its player never contain the meter.
async function onDevice(delay) {
  const options = { delay, completion:true, production:true, progressive:true }
  const report = document.createElement("section")
  report.id = "timing"
  report.style.cssText = "position:fixed;inset:auto 0 0;padding:1em 1em max(1em,env(safe-area-inset-bottom));background:#101624;color:white;max-height:80dvh;overflow:auto;white-space:pre-line;font:15px/1.5 system-ui;user-select:text"
  const failure = document.getElementById("failure")
  let hidden = document.hidden
  const visibility = () => { hidden ||= document.hidden }
  document.addEventListener("visibilitychange", visibility)
  let timer, observer
  try {
    if (location.search || (location.hash && location.hash !== "#seed=2")) throw Error("Open this page without extra options")
    if (!location.hash) history.replaceState(null, "", "#seed=2")
    installMeter(options)
    const failureOrTimeout = new Promise((_, reject) => {
      observer = new MutationObserver(() => { if (!failure.hidden) reject(Error(failure.textContent)) })
      observer.observe(failure, { attributeFilter:["hidden"] })
      timer = setTimeout(() => reject(Error("Player startup timed out")), 30000 + delay)
    })
    const times = await Promise.race([play(options), failureOrTimeout])
    if (hidden) throw Error("The page was hidden. Run again in the foreground.")
    const gl = document.getElementById("game").getContext("webgl2")
    checkSample(times, "adaptive", true, true, [!!window.rendTest,gl.getContextAttributes().preserveDrawingBuffer])
    const ms = n => n.toFixed(1) + " ms"
    report.textContent = [
      "Walk · GPU completion · input after " + delay + " ms",
      "Navigation to title     " + ms(times.titleGpu),
      "Request to sprite     " + ms(times.requestToSprite),
      "Navigation to sprite     " + ms(times.navigationToSprite),
      "Request to both     " + ms(times.requestToPair),
      "Request to refined pair     " + ms(times.requestToDetail),
      "Both to refined pair     " + ms(times.pairToDetail),
      "Navigation to both     " + ms(times.navigationToPair),
      "Navigation to refined pair     " + ms(times.navigationToDetail),
      "Sprite buffer     " + times.spriteSize.join(" × "),
    ].join("\n")
    const details = document.createElement("details")
    details.innerHTML = '<summary>Copyable measurements</summary><textarea readonly rows="5" style="width:100%"></textarea>'
    details.querySelector("textarea").value = JSON.stringify({ delay, ...times })
    report.append(details)
  } catch (error) {
    report.textContent = "No valid measurement. " + (failure.textContent || error.message)
  } finally {
    clearTimeout(timer)
    observer?.disconnect()
    document.removeEventListener("visibilitychange", visibility)
    document.body.append(report)
  }
}

const device = process.argv.includes("--device-page")
const startup = device || process.argv.includes("--startup")
const completion = device || process.argv.includes("--completion")
const slowCPU = process.argv.includes("--slow-cpu")
const production = device || process.argv.includes("--production")
const fullTexture = process.argv.includes("--full-texture")
if (device && slowCPU) throw Error("--slow-cpu needs desktop Chromium")
const args = process.argv.slice(2).filter(x => !["--adaptive","--startup","--completion","--slow-cpu","--production","--device-page","--full-texture"].includes(x))
// Accept a delay alone for the generated picture.
const generated = args.length === 1 && /^\d+$/.test(args[0])
const source = generated ? undefined : args[0], ext = source ? extname(source) : ".png"
assert.match(ext, /^\.(png|webp)$/)
const delay = Number(args[generated ? 0 : 1] ?? 150)
assert(Number.isInteger(delay) && delay >= 0 && delay <= 10000)
console.log("Title interval", delay, "ms")
const pixels = source ? readFileSync(source) : sample()
process.chdir(root)
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/mip-time-"))
try {
  const variants = startup ? ["adaptive"] : ["whole", "cold", "predicted"], urls = {}
  if (!startup && process.argv.includes("--adaptive")) variants.push("adaptive")
  for (const variant of variants) {
    const home = join(dir, variant, "walk"), config = join(home, "export.json")
    cpSync("tests/games/walk", home, { recursive: true })
    if (fullTexture) {
      const file = join(home, "src/walk.blood")
      const crop = readFileSync(file, "utf8")
      const full = crop.replace("c.sprite(area,", "let side = if i == 0 { 2048 } else { 8 }\n            c.sprite(area,")
        .replace("w: 8, h: 8", "w: side, h: side")
      assert(full.includes("w: side, h: side"))
      writeFileSync(file, full)
    }
    const game = JSON.parse(readFileSync(config))
    game.pictures.files[0] = "one" + ext
    game.pictures.blocks = true
    game.pictures.bake = "smaller"
    if (variant !== "whole") game.pictures.mipFirst = true
    if (variant === "predicted" || variant === "adaptive") game.pictures.prefetch = [1, 2]
    if (variant === "adaptive") game.pictures.residencyMiB = 4
    writeFileSync(join(home, game.pictures.files[0]), pixels)
    writeFileSync(config, JSON.stringify(game))
    const path = await web(readGame(home))
    if (device) {
      const html = readFileSync(path,"utf8")
      assert(html.includes("</main>") && html.indexOf("</main>") < html.indexOf("<script"))
      const probe = [installMeter,play,checkSample,onDevice].join("\n")
      const script = `<script>(()=>{\n${probe}\nonDevice(${delay})\n})()</script>`
      const file = join(mkdtempSync(join(root, ".rend/qa/first-frame-")), "index.html")
      writeFileSync(file,html.replace("</main>", () => "</main>" + script))
      console.log("Private timing page", file)
    } else urls[variant] = pathToFileURL(path).href + (production ? "?seed=2" : "?test")
  }
  if (!device) await measure(variants, urls)
} finally { rmSync(dir, { recursive: true, force: true }) }

async function measure(variants, urls) {
  const { chromium, webkit } = await loadPlaywright()
  for (const name of slowCPU ? ["chromium-4x"] : ["webkit", "chromium", "throttled"]) {
    const launch = () => name === "webkit" ? webkit.launch() : chromium.launch({
      args: name === "throttled" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] :
        ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])],
    })
    let browser
    try {
      const samples = Object.fromEntries(variants.map(kind => [kind,[]]))
      for (let round = 0; round < 5; round++) {
        browser ??= await launch()
        for (const kind of round % 2 ? [...variants].reverse() : variants) {
          const page = await browser.newPage({ viewport: { width: 800, height: 400 } })
          if (slowCPU || name === "throttled") {
            const cdp = await page.context().newCDPSession(page)
            await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
          }
          await page.addInitScript(installMeter, { completion, delay, production })
          await page.goto(urls[kind])
          await page.waitForFunction(() => meter.attached !== undefined || !failure.hidden)
          if (!await page.evaluate(() => failure.hidden)) throw Error(await page.locator("#failure").textContent())
          const times = await page.evaluate(play, {progressive:kind !== "whole", completion, production})
          const surface = await page.evaluate(() => [!!window.rendTest,game.getContext("webgl2").getContextAttributes().preserveDrawingBuffer])
          checkSample(times,kind,completion,production,surface)
          if (!round && kind === variants[0]) console.log(name, await page.evaluate(() => {
            const gl = game.getContext("webgl2")
            const info = gl.getExtension("WEBGL_debug_renderer_info")
            return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
          }))
          samples[kind].push(times)
          console.log(name, kind, JSON.stringify(times))
          await page.close()
        }
        if (startup) { await browser.close(); browser = undefined }
      }
      for (const [kind, rows] of Object.entries(samples)) {
        for (const metric of ["contextStart", "contextCall", "link", "polls", "linkGap", "linkWait", "drawCall", "afterDraw", "contextGpu",
          "title", "titleGpu", "attached", "input", "inputLate", "room", "storage", "submitted", "sync", "lod3", "preview", "afterPreview",
          "ready", "sprite", "spriteGpu", "requestToSprite", "navigationToSprite", "bothDrawn", "pairGpu", "arrival", "lod0", "detailDrawn", "detailGpu",
          "requestToPair", "navigationToPair", "requestToDetail", "navigationToDetail", "pairToDetail"]) {
          if (!(metric in rows[0])) continue
          const sorted = rows.map(row => row[metric]).sort((a,b) => a-b)
          console.log(name, kind, metric, "median", sorted[2].toFixed(1), "max", sorted[4].toFixed(1), metric === "polls" ? "queries" : "ms")
        }
        if (completion) for (const key of ["titleGpu","requestToSprite","requestToPair","navigationToPair"]) {
          console.log(name, kind, key, "under 50 ms", rows.filter(row => row[key] < 50).length, "of", rows.length)
        }
      }
    } finally { await browser?.close() }
  }
}
