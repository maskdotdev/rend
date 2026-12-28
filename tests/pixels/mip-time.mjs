// node tests/pixels/mip-time.mjs [local-2048x2048.webp|local-2048x2048.png] [title-ms] [--adaptive | --startup] [--completion] [--slow-cpu]
// --startup isolates adaptive pages in a new browser process per sample.
// --completion separately measures when title and sprite fences have signaled.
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

function sample() {
  const data = Buffer.alloc(2048 * 2048 * 4)
  for (let y = 0; y < 2048; y++) for (let x = 0; x < 2048; x++) {
    data.set([x >>> 3, y >>> 3, (x ^ y) & 255, (x + y) & 255], 4 * (y * 2048 + x))
  }
  return encodePng({ width: 2048, height: 2048, data })
}

function installMeter(completion) {
  const gl = WebGL2RenderingContext.prototype
  const set = gl.texParameteri, store = gl.texStorage2D
  window.meter = {}
  // Observe only the player's own first link and status check. The driver
  // can still defer other work until the first draw or shader use.
  if (completion) {
    // Include the initial context even when the HTML opens it before
    // the player loads. Reacquiring that context must not reset the clock.
    const open = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(kind) {
      if (this.id !== "game" || kind !== "webgl2" || meter.contextStart !== undefined)
        return open.apply(this, arguments)
      meter.contextStart = performance.now()
      const result = open.apply(this, arguments)
      meter.contextCall = performance.now() - meter.contextStart
      return result
    }
    const link = gl.linkProgram, query = gl.getProgramParameter
    let first, linked
    gl.linkProgram = function(program) {
      const result = link.apply(this, arguments)
      if (linked === undefined) {
        first = program
        linked = performance.now()
      }
      return result
    }
    gl.getProgramParameter = function(program, key) {
      if (program !== first || key !== this.LINK_STATUS) return query.apply(this, arguments)
      const start = performance.now()
      const result = query.apply(this, arguments)
      meter.linkGap = start - linked
      meter.linkWait = performance.now() - start
      first = null
      return result
    }
  }
  function watch(context, key, origin) {
    const fence = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (!fence) throw Error("Cannot fence " + key)
    context.flush()
    function poll() {
      const result = context.clientWaitSync(fence, 0, 0)
      if (result === context.TIMEOUT_EXPIRED) return setTimeout(poll, 4)
      context.deleteSync(fence)
      if (result !== context.ALREADY_SIGNALED && result !== context.CONDITION_SATISFIED) {
        meter.error = "Cannot confirm " + key
        return
      }
      meter[key] = performance.now() - origin
      if (key === "titleGpu") {
        meter.contextGpu = meter.titleGpu - meter.contextStart
        meter.afterDraw = meter.titleGpu - meter.title
      }
    }
    setTimeout(poll, 4)
  }
  const draw = gl.drawArraysInstanced
  gl.drawArraysInstanced = function () {
    const started = completion && meter.title === undefined ? performance.now() : 0
    const answer = draw.apply(this, arguments)
    // Walk submits two quads in one draw. Slot zero becomes a sprite as
    // soon as the recorded arrival is visible to the game. No gl.finish.
    if (meter.title === undefined) {
      meter.title = performance.now()
      if (completion) {
        meter.drawCall = meter.title - started
        watch(this, "titleGpu", 0)
      }
    }
    if (window.begin && meter.sprite === undefined && window.rendTest?.snapshot()[3] === 1) {
      meter.sprite = performance.now() - begin
      if (meter.preview !== undefined) meter.afterPreview = meter.sprite - meter.preview
      if (completion) watch(this, "spriteGpu", begin)
    }
    return answer
  }
  gl.texStorage2D = function (target, levels, format, width, height) {
    if (window.begin && width === height && width >= 256 && width === 128*(1 << levels)) {
      meter.width = width
      meter.previewLevel = levels-1
      meter.format = format
      meter.storage = performance.now() - begin
    }
    return store.apply(this, arguments)
  }
  const error = gl.getError
  let checking
  gl.texParameteri = function (target, key, level) {
    const answer = set.apply(this, arguments)
    if (window.begin && key === this.TEXTURE_MIN_LOD) {
      if (level === meter.previewLevel) meter.submitted = performance.now() - begin
      checking = level
    }
    return answer
  }
  // Observe the production check. Injecting a flush, readback or error
  // query in the timed path would synchronize the browser with the GPU.
  gl.getError = function () {
    const start = performance.now()
    const code = error.apply(this, arguments)
    if (checking !== undefined) {
      if (code) throw Error("Texture upload refused")
      meter["lod" + checking] = performance.now() - begin
      if (checking === meter.previewLevel) {
        meter.preview = meter["lod" + checking]
        meter.sync = performance.now() - start
      }
      checking = undefined
    }
    return code
  }
}

async function play({ progressive, delay, completion }) {
  // Report the title interval separately. Early input can overlap GPU startup.
  await new Promise(resolve => setTimeout(resolve, delay))
  meter.input = window.begin = performance.now()
  for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
  while (performance.now() - begin < 10000 && failure.hidden) {
    await new Promise(requestAnimationFrame)
    if (meter.error) throw Error(meter.error)
    const state = rendTest.snapshot()
    if (state[1]) meter.room ??= performance.now() - begin
    if (state[3] === 1) meter.ready ??= performance.now() - begin
    if (state[2] === 2 && state[3] === 1 && state[4] === 2) {
      meter.arrival ??= performance.now() - begin
      if (meter.sprite !== undefined && (!progressive || meter.lod0) &&
          (!completion || (meter.titleGpu && meter.spriteGpu))) return meter
    }
  }
  throw Error("Did not finish loading both places: " + (failure.textContent || JSON.stringify(meter)))
}

const startup = process.argv.includes("--startup")
const completion = process.argv.includes("--completion")
const slowCPU = process.argv.includes("--slow-cpu")
const args = process.argv.slice(2).filter(x => !["--adaptive","--startup","--completion","--slow-cpu"].includes(x))
const source = args[0], ext = source ? extname(source) : ".png"
assert.match(ext, /^\.(png|webp)$/)
const delay = Number(args[1] ?? 150)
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
    const game = JSON.parse(readFileSync(config))
    game.pictures.files[0] = "one" + ext
    game.pictures.blocks = true
    game.pictures.bake = "smaller"
    if (variant !== "whole") game.pictures.mipFirst = true
    if (variant === "predicted" || variant === "adaptive") game.pictures.prefetch = [1, 2]
    if (variant === "adaptive") game.pictures.residencyMiB = 4
    writeFileSync(join(home, game.pictures.files[0]), pixels)
    writeFileSync(config, JSON.stringify(game))
    urls[variant] = pathToFileURL(await web(readGame(home))).href + "?test"
  }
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
          await page.addInitScript(installMeter, completion)
          await page.goto(urls[kind])
          await page.waitForFunction(() => window.rendTest)
          if (!round && kind === variants[0]) console.log(name, await page.evaluate(() => {
            const gl = game.getContext("webgl2")
            const info = gl.getExtension("WEBGL_debug_renderer_info")
            return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
          }))
          const times = await page.evaluate(play, {progressive:kind !== "whole", delay, completion})
          assert(times.title <= times.input && times.sprite >= times.storage)
          if (completion) {
            assert(times.contextCall >= 0 && times.contextGpu >= times.contextCall)
            assert(times.drawCall >= 0 && times.afterDraw >= 0)
            assert(times.linkGap >= 0 && times.linkWait >= 0)
            assert(times.titleGpu >= times.title && times.spriteGpu >= times.sprite)
          }
          assert(times.format, "Supply a 2048 × 2048 picture")
          assert.equal(times.width, kind === "adaptive" ? (times.format === 0x83f3 ? 1024 : 512) : 2048)
          if (kind !== "whole") assert(times.preview > 0 && times.lod0 >= times.preview)
          samples[kind].push(times)
          console.log(name, kind, JSON.stringify(times))
          await page.close()
        }
        if (startup) { await browser.close(); browser = undefined }
      }
      for (const [kind, rows] of Object.entries(samples)) {
        for (const metric of ["contextStart", "contextCall", "linkGap", "linkWait", "drawCall", "afterDraw", "contextGpu", "title", "titleGpu", "input", "room", "storage", "submitted", "sync", "lod3", "preview", "afterPreview", "ready", "sprite", "spriteGpu", "arrival", "lod0"]) {
          if (!(metric in rows[0])) continue
          const sorted = rows.map(row => row[metric]).sort((a,b) => a-b)
          console.log(name, kind, metric, "median", sorted[2].toFixed(1), "max", sorted[4].toFixed(1), "ms")
        }
      }
    } finally { await browser?.close() }
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
