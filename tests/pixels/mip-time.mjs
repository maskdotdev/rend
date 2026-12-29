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

function sample() {
  const data = Buffer.alloc(2048 * 2048 * 4)
  for (let y = 0; y < 2048; y++) for (let x = 0; x < 2048; x++) {
    data.set([x >>> 3, y >>> 3, (x ^ y) & 255, (x + y) & 255], 4 * (y * 2048 + x))
  }
  return encodePng({ width: 2048, height: 2048, data })
}

function installMeter({ completion, delay, production }) {
  const gl = WebGL2RenderingContext.prototype
  const set = gl.texParameteri, store = gl.texStorage2D
  window.meter = {}
  let delivered
  window.pressed = new Promise(resolve => { delivered = resolve })
  function press() {
    meter.input = window.begin = performance.now()
    meter.inputLate = Math.max(0, meter.input - meter.attached - delay)
    for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
    delivered()
  }
  function attached() {
    meter.attached = performance.now()
    // Schedule here so a main-thread stall cannot postpone the start of
    // the interval until after the driver returns control to Playwright.
    if (delay) setTimeout(press, delay)
    else press()
  }
  if (production) {
    // Walk registers its keydown handler before keyup. Both must be
    // installed for an immediate press to travel through the real player.
    const listen = window.addEventListener
    window.addEventListener = function(type) {
      const result = listen.apply(this,arguments)
      if (type === "keyup" && meter.title !== undefined) {
        delete window.addEventListener
        attached()
      }
      return result
    }
  } else {
    Object.defineProperty(window,"rendTest",{ configurable:true, set(value) {
      Object.defineProperty(window,"rendTest",{ configurable:true, writable:true, value })
      attached()
    } })
  }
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
    const link = gl.linkProgram, query = gl.getProgramParameter, extension = gl.getExtension
    let first, linked, status
    gl.getExtension = function(name) {
      const result = extension.apply(this, arguments)
      if (name === "KHR_parallel_shader_compile" && meter.polls === undefined) {
        status = result?.COMPLETION_STATUS_KHR
        meter.polls = 0
      }
      return result
    }
    gl.linkProgram = function(program) {
      const result = link.apply(this, arguments)
      if (linked === undefined) {
        first = program
        meter.link = linked = performance.now()
      }
      return result
    }
    gl.getProgramParameter = function(program, key) {
      if (program === first && key === status) meter.polls++
      if (program !== first || key !== this.LINK_STATUS) return query.apply(this, arguments)
      const start = performance.now()
      const result = query.apply(this, arguments)
      meter.linkGap = start - linked
      meter.linkWait = performance.now() - start
      first = null
      return result
    }
  }
  function watch(context, key, origin, also = []) {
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
      const elapsed = performance.now() - origin
      meter[key] = elapsed
      for (const other of also) meter[other] = elapsed
      if (key === "titleGpu") {
        meter.contextGpu = meter.titleGpu - meter.contextStart
        meter.afterDraw = meter.titleGpu - meter.title
      } else if (key === "spriteGpu") {
        meter.navigationToSprite = meter.input + meter.spriteGpu
        meter.requestToSprite = meter.inputLate + meter.spriteGpu
      }
    }
    setTimeout(poll, 4)
  }
  function title(context, kind, started) {
    meter.title = performance.now()
    meter.path = kind
    meter.titleSize = [context.canvas.width,context.canvas.height]
    if (completion) {
      meter.drawCall = meter.title - started
      watch(context, "titleGpu", 0)
    }
  }
  // Walk's title is exactly one screen of #102030. Never fence a
  // preliminary black clear, a partial rectangle or a dummy draw.
  const color = gl.clearColor, clear = gl.clear, enable = gl.enable, disable = gl.disable
  let solid = false, clipped = false
  gl.enable = function(cap) {
    if (cap === this.SCISSOR_TEST) clipped = true
    return enable.apply(this, arguments)
  }
  gl.disable = function(cap) {
    if (cap === this.SCISSOR_TEST) clipped = false
    return disable.apply(this, arguments)
  }
  gl.clearColor = function(r,g,b,a) {
    solid = r === 16/255 && g === 32/255 && b === 48/255 && a === 1
    return color.apply(this, arguments)
  }
  gl.clear = function(mask) {
    const opening = meter.title === undefined && solid && !clipped && (mask & this.COLOR_BUFFER_BIT)
    const start = opening && performance.now()
    const answer = clear.apply(this, arguments)
    if (opening) title(this, "clear", start)
    return answer
  }
  // Walk always uploads two ordered quads. Page one is the large
  // picture in the left half. The other slot can become ready first.
  let left = false, both = false
  const upload = gl.bufferSubData
  gl.bufferSubData = function(target,offset,words,start,length) {
    if (target === this.ARRAY_BUFFER && offset === 0) {
      if (start !== 40 || length !== 16 || words[0] !== 5 || words[32] !== 2) throw Error("Unexpected Walk draw list")
      left = (words[47] & 255) === 1 && (words[46] >>> 20 & 15) === 1
      both = left && (words[55] & 255) === 1 && (words[54] >>> 20 & 15) === 2
    }
    return upload.apply(this,arguments)
  }
  const draw = gl.drawArraysInstanced
  gl.drawArraysInstanced = function () {
    const started = meter.title === undefined && performance.now()
    const answer = draw.apply(this, arguments)
    if (meter.title === undefined) title(this, "quads", started)
    // An upload is not a draw. Fence the first real pair after the
    // finest level passed its upload check. A shared draw gets one fence.
    if (!window.begin || !left || meter.detailDrawn !== undefined) return answer
    const first = meter.sprite === undefined
    const pair = both && meter.bothDrawn === undefined
    const detail = both && meter.lod0 !== undefined
    if (!first && !pair && !detail) return answer
    const drawn = performance.now() - begin
    if (first) {
      meter.sprite = drawn
      meter.spriteSize = [this.canvas.width,this.canvas.height]
      if (!production && rendTest.snapshot()[3] !== 1) throw Error("Unrecorded first sprite")
      if (meter.preview !== undefined) meter.afterPreview = meter.sprite - meter.preview
    }
    if (pair) meter.bothDrawn = drawn
    if (detail) meter.detailDrawn = drawn
    if (completion) {
      const keys = []
      if (first) keys.push("spriteGpu")
      if (pair) keys.push("pairGpu")
      if (detail) keys.push("detailGpu")
      watch(this, keys.shift(), begin, keys)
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

async function play({ progressive, completion, production }) {
  await window.pressed
  while (performance.now() - begin < 10000 && failure.hidden) {
    await new Promise(requestAnimationFrame)
    if (meter.error) throw Error(meter.error)
    if (!production) {
      const state = rendTest.snapshot()
      if (state[1]) meter.room ??= performance.now() - begin
      if (state[3] === 1) meter.ready ??= performance.now() - begin
      if (state[2] === 2 && state[3] === 1 && state[4] === 2) meter.arrival ??= performance.now() - begin
    }
    if ((production || meter.arrival !== undefined) && meter.bothDrawn !== undefined &&
        (!progressive || meter.lod0) && (!completion || (meter.titleGpu && meter.spriteGpu &&
        meter.pairGpu && (!progressive || meter.detailGpu)))) {
      // Keep these paired per launch. Subtracting independently sorted
      // medians would give a different refinement interval.
      if (completion) {
        meter.requestToPair = meter.inputLate + meter.pairGpu
        meter.navigationToPair = meter.input + meter.pairGpu
        if (progressive) {
          meter.requestToDetail = meter.inputLate + meter.detailGpu
          meter.navigationToDetail = meter.input + meter.detailGpu
          meter.pairToDetail = meter.detailGpu - meter.pairGpu
        }
      }
      return meter
    }
  }
  throw Error("Did not finish loading both places: " + (failure.textContent || JSON.stringify(meter)))
}

// Run the same acceptance checks in Playwright and in the offline probe.
function checkSample(times, kind, completion, production, surface) {
  function check(pass, reason) { if (!pass) throw Error(reason) }
  check(surface[0] === !production && surface[1] === !production, "Unexpected test mode or preserved canvas")
  check(times.title <= times.attached && times.attached <= times.input && times.sprite >= times.storage, "Invalid opening order")
  check(times.bothDrawn >= times.sprite, "Missing sprite pair")
  if (completion) {
    check(times.contextCall >= 0 && times.contextGpu >= times.contextCall, "Missing context timing")
    check(times.drawCall >= 0 && times.afterDraw >= 0, "Missing draw timing")
    check(times.linkGap >= 0 && times.linkWait >= 0, "Missing shader timing")
    if (kind === "adaptive") check(times.path === "clear" && times.title <= times.link, "Expected a real title before linking")
    check(times.titleGpu >= times.title && times.spriteGpu >= times.sprite, "Incomplete GPU work")
    check(times.pairGpu >= times.bothDrawn, "Missing completed pair")
    if (kind !== "whole") check(times.detailDrawn >= times.lod0 && times.detailGpu >= times.detailDrawn,
      "Missing completed pair at final detail")
    check(times.navigationToSprite === times.input + times.spriteGpu, "Invalid navigation timing")
    check(times.requestToSprite === times.inputLate + times.spriteGpu, "Invalid input timing")
  }
  check(times.format, "Supply a 2048 × 2048 picture")
  check(times.width === (kind === "adaptive" ? (times.format === 0x83f3 ? 1024 : 512) : 2048), "Unexpected physical texture size")
  if (kind !== "whole") check(times.preview > 0 && times.lod0 >= times.preview, "Missing preview or refinement")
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
