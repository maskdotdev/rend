// node tests/pixels/opening.mjs [arriving]
// "arriving" runs only the page that is still being downloaded.
// Real browser surfaces, an independently rendered Blood reference, and
// a private game. Never edit the Walk fixture or the shared artwork.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createServer } from "node:http"
import { pathToFileURL } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { root, web } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"
import { decodePng } from "../../tools/lib/png.mjs"

function observe({ w, h, mode }) {
  if (mode === "serial") Object.defineProperty(Uint8Array,"fromBase64",{ value:undefined })
  const open = HTMLCanvasElement.prototype.getContext
  const gl = WebGL2RenderingContext.prototype, get = gl.getExtension, query = gl.getProgramParameter
  const status = 0x91b1
  const old = new Set()
  const serial = mode.startsWith("serial")
  let surface, lost = false
  window.probe = { images:0, calls:[], stale:0, polls:0, draws:0, checks:0, retired:0 }
  if (serial) {
    const fence = gl.fenceSync, wait = gl.clientWaitSync, drop = gl.deleteSync
    let opening
    gl.fenceSync = function() {
      if (this.canvas !== surface || !old.size || lost || opening) return fence.apply(this,arguments)
      if (mode === "serial-refuse") return null
      return opening = fence.apply(this,arguments)
    }
    gl.clientWaitSync = function(sync,flags,timeout) {
      if (sync === opening) {
        if (lost) probe.stale++
        if (flags || timeout) throw Error("The opening must never wait synchronously")
        probe.polls++
        if (!probe.release) return this.TIMEOUT_EXPIRED
      }
      return wait.apply(this,arguments)
    }
    gl.deleteSync = function(sync) {
      if (sync === opening) probe.retired++
      return drop.apply(this,arguments)
    }
  }
  if (["decode","reject","restore"].includes(mode)) {
    const decode = window.createImageBitmap
    const gate = new Promise(resolve => { window.release = resolve })
    window.createImageBitmap = async function(...args) {
      const first = ++probe.images === 1
      await gate
      if (first && mode === "reject") throw Error("Rejected test bitmap")
      return decode(...args)
    }
  }
  HTMLCanvasElement.prototype.getContext = function(type) {
    if (!surface && type === "webgl2" && this.id === "game") {
      surface = this
      this.width = w
      this.height = h
      this.addEventListener("webglcontextlost", () => { lost = true })
    }
    return open.apply(this,arguments)
  }
  gl.getExtension = function(name) {
    if (name === "KHR_parallel_shader_compile") {
      if (serial) return null
      if (mode === "lose" || mode === "resize") return { COMPLETION_STATUS_KHR:status }
    }
    return get.apply(this,arguments)
  }
  gl.getProgramParameter = function(program,key) {
    if (old.has(program) && lost) probe.stale++
    if ((mode === "lose" || mode === "resize") && key === status && !lost) {
      probe.polls++
      return !!probe.release
    }
    if (key === this.LINK_STATUS) probe.checks++
    return query.apply(this,arguments)
  }
  const source = gl.shaderSource
  gl.shaderSource = function(shader,text) {
    if (mode === "error" && text.includes("out vec4 oColor")) text += "\n#error broken_opening\n"
    source.call(this,shader,text)
  }
  for (const call of ["clear","linkProgram","drawArraysInstanced","deleteProgram"]) {
    const original = gl[call]
    gl[call] = function() {
      if (this.canvas === surface) {
        probe.calls.push(call)
        if (call === "linkProgram" && !lost) old.add(arguments[0])
        if (call === "drawArraysInstanced") probe.draws++
      }
      return original.apply(this,arguments)
    }
  }
}

function restore() {
  const extension = game.getContext("webgl2").getExtension("WEBGL_lose_context")
  if (!extension) throw Error("Cannot test context restoration")
  game.addEventListener("webglcontextlost", () => setTimeout(() => extension.restoreContext(),50), { once:true })
  extension.loseContext()
}

// Keep both real bitmaps pending. A normal quad page submits its single
// program first, and can drop it without a status query on decode failure.
async function decodeOverlap(browser, url, mode) {
  const page = await browser.newPage()
  try {
    await page.addInitScript(observe,{ w:128, h:64, mode })
    await page.goto(url)
    await page.waitForFunction(() => !failure.hidden || probe.images === 2)
    assert.deepEqual(await page.evaluate(() => [probe.calls,probe.checks]),[["linkProgram"],0])
    if (mode === "restore") {
      await page.evaluate(() => game.addEventListener("webglcontextrestored", () => { probe.restored = true }, { once:true }))
      await page.evaluate(restore)
      await page.waitForFunction(() => probe.restored)
    }
    await page.evaluate(() => release())
    await page.waitForFunction(() => !failure.hidden || window.rendTest)
    const state = await page.evaluate(() => [probe.calls,probe.checks,failure.textContent])
    if (mode === "reject") {
      assert.deepEqual(state.slice(0,2),[["linkProgram","deleteProgram"],0])
      assert.match(state[2],/Rejected test bitmap/)
    } else {
      const links = mode === "restore" ? ["linkProgram","linkProgram"] : ["linkProgram"]
      assert.deepEqual(state,[[...links,"clear","drawArraysInstanced"],1,""])
      assert.equal(await page.evaluate(() => probe.stale),0)
    }
  } finally { await page.close() }
}

// A decoder should already be able to compile while getContext blocks.
// Even a title that never asks for a picture must release the blob URL.
async function decoderOverlap(browser, url, mode) {
  const page = await browser.newPage()
  try {
    await page.addInitScript(mode => {
      const surface = HTMLCanvasElement.prototype, get = surface.getContext
      const revoke = URL.revokeObjectURL
      let script
      window.log = { calls:[], revoked:0, stopped:0, plans:0 }
      surface.getContext = function(type) {
        if (this.id === "game" && type === "webgl2" && !log.calls.includes("context")) log.calls.push("context")
        return get.apply(this,arguments)
      }
      URL.revokeObjectURL = function(url) {
        if (url === script) log.revoked++
        return revoke.call(this,url)
      }
      window.Worker = class extends Worker {
        constructor(url) {
          script = url
          log.calls.push("decoder")
          if (mode === "constructor") throw Error("Rejected decoder")
          super(url)
        }
        postMessage(data) {
          if (data.place === -2 || data.plan) log.plans++
          return super.postMessage(...arguments)
        }
        terminate() { log.stopped++; super.terminate() }
      }
      if (mode === "module") WebAssembly.instantiate = async () => { throw Error("Rejected game") }
    },mode)
    await page.goto(url)
    if (mode === "play") {
      await page.waitForFunction(() => !failure.hidden || window.rendTest && log.revoked)
      await page.keyboard.press("Space")
      await page.waitForFunction(() => !failure.hidden || rendTest.snapshot()[2] === 2)
      assert.equal(await page.locator("#failure").textContent(),"")
    } else {
      await page.waitForFunction(() => !failure.hidden)
      assert.match(await page.locator("#failure").textContent(),mode === "module" ? /Rejected game/ : /Rejected decoder/)
    }
    assert.deepEqual(await page.evaluate(() => log), {
      calls:mode === "constructor" ? ["decoder"] : ["decoder","context"],
      revoked:1, stopped:Number(mode === "module"), plans:0,
    })
  } finally { await page.close() }
}

// A real player has a non-preserving drawing buffer and a ResizeObserver.
// A successful readPixels before its first refresh cannot prove that a
// player can see the picture while the shader job is outstanding.
async function resize(browser, url) {
  const page = await browser.newPage({ viewport:{ width:512, height:256 } })
  try {
    await page.addInitScript(observe,{ w:128,h:64,mode:"resize" })
    await page.goto(url.replace("?test","?seed=2"))
    await page.waitForFunction(() => !failure.hidden || probe.polls >= 3)
    for (const width of [512,768]) {
      await page.setViewportSize({ width,height:width/2 })
      const shot = decodePng(await page.locator("#game").screenshot())
      assert.equal(shot.width,width)
      // Sample inside each rectangle, outside the player's start prompt.
      const sample = (x,y) => {
        const at = 4*(x+y*width)*(width/128)
        return [...shot.data.subarray(at,at+4)]
      }
      assert.deepEqual(sample(12,18),[16,64,112,255])
      assert.deepEqual(sample(40,50),[144,192,240,255])
      assert.deepEqual(sample(109,53),[33,172,53,255])
    }
    assert.deepEqual(await page.evaluate(() => [probe.checks,probe.draws]),[0,0])
    await page.evaluate(() => { probe.release = true })
    await page.waitForFunction(() => !failure.hidden || game.width === 768 && probe.draws > 0)
    assert.deepEqual(await page.evaluate(() => [failure.textContent,game.height,probe.checks]),["",384,1])
  } finally { await page.close() }
}

async function compare(page, ref, w, h) {
  const result = await page.evaluate(() => {
    if (!failure.hidden) throw Error(failure.textContent)
    const gl = game.getContext("webgl2")
    return { pixels:[...rendTest.pixels()], words:[...rendTest.packets()],
      scissor:gl.isEnabled(gl.SCISSOR_TEST), error:gl.getError(), ...probe }
  })
  assert(!result.scissor)
  assert.equal(result.error,0)
  const expected = ref.draw(new Uint32Array(result.words),w,h)
  const mismatch = result.pixels.findIndex((v,i) => v !== expected[i])
  assert.equal(result.pixels.length,expected.length)
  assert.equal(mismatch,-1,`byte ${mismatch}: ${result.pixels[mismatch]} instead of ${expected[mismatch]}`)
  return result
}

async function verify(browser, url, ref, w, h, mode) {
  const page = await browser.newPage()
  try {
    await page.addInitScript(observe,{ w,h,mode })
    await page.goto(url)
    if (mode === "error") {
      await page.waitForFunction(() => !failure.hidden)
      assert.match(await page.locator("#failure").textContent(),/shader does not compile/i)
      assert.deepEqual(await page.evaluate(() => probe.calls.slice(-4)),
        ["linkProgram","deleteProgram","linkProgram","deleteProgram"])
      return
    }
    const losing = mode === "lose" || mode === "serial-lose"
    if (mode === "serial" || mode === "serial-lose") {
      await page.waitForFunction(() => !failure.hidden || window.rendTest && (probe.polls >= 2 || probe.checks))
      assert.deepEqual(await page.evaluate(() => [probe.checks,probe.retired]),[0,0])
      if (!losing) await page.evaluate(() => { probe.release = true })
    }
    await page.waitForFunction(held => !failure.hidden || window.rendTest &&
      (held ? probe.polls : probe.checks),losing)
    const before = await compare(page,ref,w,h)
    if (mode === "fractional") {
      assert.deepEqual(before.calls,["linkProgram","clear","drawArraysInstanced"])
      return
    }
    assert.deepEqual(before.calls,["clear","clear","clear","clear","linkProgram"])
    if (mode === "serial") assert.equal(before.retired,1)
    if (mode === "serial-refuse") assert.equal(before.checks,1)
    if (!losing) return
    assert.equal(before.checks,0)
    await page.evaluate(restore)
    await page.waitForFunction(() => !failure.hidden || probe.draws > 0)
    const after = await compare(page,ref,w,h)
    assert.equal(after.stale,0)
    assert.equal(after.checks,1)
  } finally { await page.close() }
}

// A waiting, unplayed session starts on its first live tap. Drive only
// refresh timestamps, so a slow shader or browser cannot make this pass.
async function firstTap(browser, url, files) {
  const page = await browser.newPage()
  try {
    if (files) await page.addInitScript(count => {
      window.decoded = 0
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args)
          this.addEventListener("message", ({data}) => {
            if (data?.levels && !data.more) window.decoded++
          })
        }
        postMessage(data, ...rest) {
          if (data.place >= count) return
          super.postMessage(data, ...rest)
        }
      }
    }, files)
    await page.addInitScript(() => {
      let pending = []
      window.requestAnimationFrame = fn => pending.push(fn)
      window.refresh = now => {
        const list = pending
        pending = []
        for (const fn of list) fn(now)
        return [rendTest.snapshot()[0], rendTest.snapshot()[1], rendTest.stats().recorded]
      }
    })
    await page.goto(url)
    await page.waitForFunction(() => !failure.hidden || !!window.rendTest, undefined, {polling:10})
    if (files) {
      // At 8 ms the next tick is within Blood's quarter-tick allowance.
      // Hold one worker request to prove that a partial set waits until
      // the ordinary tick. A missing file must never stall that tick.
      await page.evaluate(() => {
        for (const type of ["keydown","keyup"]) dispatchEvent(new KeyboardEvent(type,{code:"Space"}))
        refresh(0)
      })
      await page.waitForFunction(n => decoded === n, files, {polling:10})
      const arrivals = await page.evaluate(() => [8,17].map(now => {
        refresh(now)
        const [tick,,loaded] = rendTest.snapshot()
        return [tick,loaded]
      }))
      assert.deepEqual(arrivals, files === 2 ? [[2,2],[2,2]] : [[1,0],[2,1]])
      return
    }
    const states = await page.evaluate(() => {
      if (!failure.hidden) throw Error(failure.textContent)
      const tap = () => {
        for (const type of ["keydown","keyup"]) dispatchEvent(new KeyboardEvent(type,{code:"Space"}))
      }
      const result = [refresh(0)]
      tap()
      result.push(refresh(1))
      tap()
      result.push(refresh(2), refresh(18), refresh(35))
      return result
    })
    assert.deepEqual(states, [[0,0,0],[1,1,1],[1,1,1],[2,1,2],[3,2,3]])
  } finally { await page.close() }
}

// Send a real response in pieces. The title, its input and the clock need
// only the game and the first preview. Both places show something while the
// large picture is still under way, because the page has the small ones first.
async function arriving(browser, file, mode) {
  const html = readFileSync(file), at = text => {
    const i = html.indexOf(text)
    assert(i > 0,text)
    return i
  }
  const open = at("decoder.open()"), inside = at('id="picture1">')+24
  assert(at('id="bundle"') < at('id="mip1"') && at('id="mip1"') < open && open < at('id="picture2"') && at('id="picture2"') < inside)
  let body
  const server = createServer((request,response) => {
    if (!request.url.startsWith("/?")) return response.writeHead(404).end()
    response.writeHead(200,{ "Content-Type":"text/html" })
    response.write(html.subarray(0,open))
    body = response
  })
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve))
  const page = await browser.newPage(), warnings = []
  page.setDefaultTimeout(5000)
  page.on("console",message => { if (/Cannot load picture/.test(message.text())) warnings.push(message.text()) })
  await page.addInitScript(() => {
    const set = WebGL2RenderingContext.prototype.texParameteri
    window.finest = 9
    WebGL2RenderingContext.prototype.texParameteri = function(target,key,level) {
      if (key === this.TEXTURE_MIN_LOD) finest = level
      return set.apply(this,arguments)
    }
  })
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?test`,{ waitUntil:"commit" })
    await page.waitForFunction(() => window.bundle && document.getElementById("decoder")?.open)
    // Give a player that ignores the marker time to open too early.
    await page.waitForTimeout(100)
    assert.equal(await page.evaluate(() => !!window.rendTest || !failure.hidden),false)
    body.write(html.subarray(open,inside))
    await page.waitForFunction(() => !failure.hidden || window.rendTest,undefined,{ timeout:5000 })
    await page.keyboard.press("Space")
    await page.waitForFunction(() => !failure.hidden || (rendTest.snapshot()[0] >= 5 && rendTest.snapshot()[2] === 2))
    const early = await page.evaluate(() => [failure.textContent,document.readyState,rendTest.snapshot()[1],finest > 0])
    assert.deepEqual(early,["","loading",1,true])
    if (mode === "break") {
      // A file that ends inside a picture. The game goes on with the preview
      // and says which picture it lacks. A connection that only breaks tells Chromium's page
      // nothing, so such a player waits like it does for a slow download.
      body.end()
      await page.waitForFunction(() => document.readyState !== "loading")
      const tick = await page.evaluate(() => rendTest.snapshot()[0])
      await page.waitForFunction(from => !failure.hidden || rendTest.snapshot()[0] > from+10,tick)
      assert.deepEqual(await page.evaluate(() => [failure.textContent,rendTest.snapshot()[2],finest > 0]),["",2,true])
      assert(warnings.some(text => text.includes("picture 1")),warnings.join("\n"))
      return
    }
    body.end(html.subarray(inside))
    await page.waitForFunction(() => !failure.hidden || finest === 0)
    assert.deepEqual(await page.evaluate(() => [failure.textContent,game.getContext("webgl2").getError(),
      document.querySelectorAll('[id^="picture"],[id^="mip"],#decoder,#host,#bundle').length]),["",0,0])
    assert.deepEqual(warnings,[])
  } finally {
    await page.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

process.chdir(root)
mkdirSync(".rend/qa",{ recursive:true })
const dir = mkdtempSync(join(root,".rend/qa/opening-"))
try {
  const home = join(dir,"walk"), manifest = join(home,"export.json"), file = join(home,"src/walk.blood")
  cpSync("tests/games/walk",home,{ recursive:true })
  const plain = pathToFileURL(await web(readGame(home))).href+"?test"
  const config = JSON.parse(readFileSync(manifest))
  Object.assign(config.pictures,{ blocks:true,bake:true,mipFirst:true,residencyMiB:4 })
  writeFileSync(manifest,JSON.stringify(config))
  writeFileSync(file,readFileSync(file,"utf8").replace("        for i in 0..2 {",`
        if w.rooms == 0 {
            c.solid(rend.area(-4, 8, 84, 44), 0x104070ff)
            c.solid(rend.area(28, 20, 80, 40), 0x90c0f0ff)
            c.solid(rend.area(96, 40, 48, 32), 0x21ac35ff)
            return
        }
        for i in 0..2 {`))
  const url = pathToFileURL(await web(readGame(home))).href+"?test"
  // One large picture with a preview, next to small ones without.
  const large = join(dir,"large/walk"), side = 1024, data = Buffer.alloc(side*side*4)
  cpSync(home,large,{ recursive:true })
  for (let i = 0; i < side*side; i++) data.writeUInt32BE((Math.imul(i,2654435761) | 255) >>> 0,i*4)
  writeFileSync(join(large,"one.png"),encodePng({ width:side,height:side,data }))
  config.pictures.prefetch = [1,2]
  writeFileSync(join(large,"export.json"),JSON.stringify(config))
  const adaptive = await web(readGame(large))
  const ref = await quadPainter()
  const { chromium, webkit } = await loadPlaywright()
  for (const engine of [chromium,webkit]) {
    const browser = await engine.launch(engine === chromium ?
      { args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"] } : {})
    try {
      for (const mode of ["whole","break"]) await arriving(browser,adaptive,mode)
      if (process.argv[2] === "arriving") { console.log(engine.name(),"plays during the download"); continue }
      for (const files of [0,1,2]) await firstTap(browser,url,files)
      for (const mode of ["decode","reject","restore"]) await decodeOverlap(browser,plain,mode)
      for (const mode of ["serial","serial-lose","serial-refuse"]) await verify(browser,url,ref,128,71,mode)
      await verify(browser,url,ref,133,75,"fractional")
      await verify(browser,url,ref,171,80,"lose")
      await verify(browser,url,ref,128,64,"error")
      await resize(browser,url)
      for (const mode of ["play","module","constructor"]) await decoderOverlap(browser,url,mode)
      console.log(engine.name(),"image and shader overlap, exact clear, scissor, letterbox and shader pixels, lost and rejected links, play during the download")
    } finally { await browser.close() }
  }
} finally { rmSync(dir,{ recursive:true,force:true }) }
