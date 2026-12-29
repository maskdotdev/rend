// node tests/pixels/gpu.mjs --browser [--gl] [--adaptive --gl --startup]
// Real WebGL 2 and desktop GL probes. Use a disposable game with
// one multi-band page, one unaligned page, and the original Walk rules.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { packPackets } from "../../tools/export/resolver.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { sessionHeader } from "../../tools/export/portable.mjs"
import { exportPage, library as gameLibrary, root, sized, streamModule, stripModule, web } from "../../tools/pixels/build.mjs"
import { nativeEncoder, gpuEncoder } from "../../tools/pixels/lossless.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { replay } from "../../tools/pixels/agent.mjs"
import { tapeHeader } from "../../tools/pixels/tape.mjs"

process.chdir(root)
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/texture-")),
  home = join(dir, "walk")
const compact = process.argv.includes("--compact")
const adaptive = compact || process.argv.includes("--adaptive")
const width = adaptive ? 2048 : 1024,
  height = adaptive ? 2048 : 544,
  bytes = (width * height * 85) / 64
try {
  cpSync("tests/games/walk", home, { recursive: true })
  const manifest = join(home, "export.json"),
    config = JSON.parse(readFileSync(manifest))
  const mips = adaptive || process.argv.includes("--mips")
  const bake = mips || process.argv.includes("--baked")
  config.pictures.blocks = true
  if (bake) {
    config.pictures.bake = compact ? "smaller" : true
    config.presentation = { atlas: "atlas.png", blocks: true }
  }
  if (adaptive) {
    config.pictures.residencyMiB = 8
    // A chord changes only the drawing, keeping both loaded pages. Room
    // seven requests the same files as room one. Never edit the fixture.
    const file = join(home,"src/walk.blood")
    writeFileSync(file, readFileSync(file,"utf8")
      .replace("if input.keys & 2", "if input.keys & 3 == 3 { w.rooms = 7 } else if input.keys & 2")
      .replace("    }\n\n    fn agent", `        if w.rooms == 7 { c.ellipse(rend.area(80,16,32,32), 0x00ff00ff) }
    }

    fn agent`))
  }
  if (mips) Object.assign(config.pictures, { mipFirst: true, prefetch: [1, 2] })
  writeFileSync(manifest, JSON.stringify(config))
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      data.set(compact ? [x & 255, y & 255, 140, 255] : [x >> 2, y >> 2, 140, (x + y) & 255], 4 * (y * width + x))
    }
  if (mips) for (let y = 64; y < 144; y++) for (let x = 64; x < 144; x++)
    data.set([240, 10, 10, 255], 4*(y*width+x))
  // Walk samples the top-left 8x8. The only usable mip during the
  // network stall must also show this marker at the original coordinates.
  if (mips) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++)
    data.set([240, 10, 10, 255], 4*(y*width+x))
  // The Up filter makes the gradient smaller than the baked detail.
  // A flat color compresses so well as blocks that it skips bitmap decode.
  const source = encodePng({ width, height, data, soft:compact })
  writeFileSync(join(home, "one.png"), source)
  if (bake) writeFileSync(join(home, "atlas.png"), encodePng({ width: 512, height: 128, data: data.subarray(0, 512*128*4) }))
  const project = readGame(home)
  assert.equal(project.pictures.blocks, true)
  if (process.argv.includes("--gl")) {
    writeFileSync(join(dir, "p1.rpi"), nativeEncoder(false)(source))
    writeFileSync(join(dir, "p2.rpi"), nativeEncoder(false)(readFileSync(join(home, "two.webp"))))
    const native = adaptive && await gameLibrary(project)
    const schema = native ? await sized(project, native) : project
    writeFileSync(join(dir, "cartridge.h"), sessionHeader(schema))
    if (adaptive) writeFileSync(join(dir, "quad.art"), inflateSync(packPackets(project).subarray(4)))
    // Compare the GL driver's four compressed levels with a single
    // whole-page call in the independent browser build of the kernel.
    const {
      instance: { exports: api },
    } = await WebAssembly.instantiate(readFileSync(await stripModule(true)))
    api.__wasm_call_ctors()
    const at = api.blood_alloc(bytes * 4, 16)
    new Uint8Array(api.memory.buffer, at, data.length).set(data)
    assert.equal(api.convert(at, bytes, width, height, 0), 1)
    assert.equal(api.blocks(at, bytes, width, height, 0, 1), bytes)
    const reference = join(dir, "bc3.bin")
    writeFileSync(reference, Buffer.from(api.memory.buffer, at, bytes))
    const flags = execFileSync("pkg-config", ["--cflags", "--libs", "sdl3"], { encoding: "utf8" }).trim().split(/\s+/)
    const openGL = process.platform === "darwin" ? ["-framework", "OpenGL"] : ["-lGL"]
    for (const [blocks, baked] of mips ? [[true,true]] : [[true, false], [false, false], [true, true]]) {
      // A real adaptive game supplies both the rendering plan on the
      // player thread and the independent image kernels on the worker.
      const library = native ? join(native,"game.a") : await streamModule("native",blocks,baked)
      if (baked) {
        writeFileSync(join(dir,"p1.rpi"),gpuEncoder(1,compact ? 11 : mips ? 9 : 1)(source))
        writeFileSync(join(dir,"a1.rgt"),gpuEncoder(1,0)(source))
      }
      const probe = join(dir, "probe")
      const options = [
        "-O2",
        "-DGL_SILENCE_DEPRECATION",
        "-std=c11",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-DREND_STREAM",
        "-DREND_COMPILED",
        ...(adaptive ? ["-DREND_OPENING"] : []),
        ...(blocks ? ["-DREND_BLOCKS"] : []),
        ...(baked ? ["-DREND_BAKED", "-DREND_ATLAS_BLOCKS"] : []),
        "-I" + dirname(library),
        "-I" + dir,
        "-Iplatform/desktop",
        "-Iplatform/export",
      ]
      const link = [library, ...flags, ...openGL, "-o"]
      const compile = [
        ...options,
        mips ? "tests/pixels/native-mips.c" : "tests/pixels/native-gpu.c",
        ...link,
        probe,
      ]
      execFileSync("cc", compile)
      if (adaptive && process.argv.includes("--startup")) {
        for (const delay of [0,150]) {
          for (let pair = 0; pair < 6; pair++) for (const fast of pair % 2 ? [true,false] : [false,true]) {
            const env = { ...process.env, REND_TEST_TITLE:String(delay) }
            if (fast) env.REND_TEST_CLEAR = "1"
            else delete env.REND_TEST_CLEAR
            const times = JSON.parse(execFileSync(probe,[dir+"/","1"],{ env, encoding:"utf8" }))
            console.log("native startup",JSON.stringify({ pair,delay,fast,...times }))
          }
        }
      }
      if (compact) {
        const folder = join(dir, "game"), first = join(dir, "first")
        mkdirSync(folder)
        cpSync(join(dir, "quad.art"), join(folder, "game.bin"))
        for (const name of ["a1.rgt", "p1.rpi", "p2.rpi"]) cpSync(join(dir, name), join(folder, name))
        writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(schema))
        execFileSync("cc", [...options, "-DREND_SESSION", "-DREND_PACKED", "-DREND_QUADS",
          "tests/pixels/native-opening.c", "platform/portable/native.c", "platform/desktop/quads.c",
          "platform/export/pictures.c", ...link, first])
        const world = await machine(project)
        for (const args of [[], ["refuse"]]) {
          const bytes = execFileSync(first, args, { timeout: 30000 })
          const tape = world.codec.openTape(bytes)
          assert.equal(tape.at(0)[0], 1)
          replay(world, tape)
        }
        console.log("native first tap recorded after the opening swap with and without clears, both verified in Wasm")
      }
      if (mips) {
        for (const warm of ["", "1"]) {
          const env = { ...process.env, REND_GPU_60HZ:"1" }
          if (warm) env.REND_WARM = warm
          else execFileSync("cc", ["-DREND_TEST_COLD", ...compile.slice(0,-1),probe+"-cold"])
          console.log(warm ? "predicted" : "cold", execFileSync(warm ? probe : probe+"-cold",[dir+"/","1","sample"], {encoding:"utf8", env}).trim())
        }
        continue
      }
      for (const file of ["1", "2"]) {
        const result = execFileSync(probe, [dir + "/", file, ...(blocks && file === "1" ? [reference] : [])], {
          encoding: "utf8",
        }).trim()
        console.log("GL format, file, bytes, wall ms, submission ms, worst call ms, polls", result)
        if (file === "2" || !blocks) assert.match(result, /^plain /)
      }
    }
  }
  if (process.argv.includes("--browser")) {
    const url = pathToFileURL(await web(project)).href + "?test"
    // The pressure tests use a real permanent atlas. Exercise both
    // packer defaults separately without altering that artwork recipe.
    let emptyURL
    if (adaptive && !compact) {
      const plain = join(dir, "empty", "walk")
      cpSync(home, plain, { recursive:true })
      // Cover a colored solid with each absent picture. A transparent
      // texel, stale binding or missing draw must not look like black.
      const drawing = join(plain, "src/walk.blood")
      writeFileSync(drawing, readFileSync(drawing, "utf8").replace("    }\n\n    fn agent", `
        if w.rooms == 0 {
            c.sprite(rend.area(32,0,32,32), rend.Rect { x:0, y:0, w:8, h:8 }, 0xffffffff)
        }
        if w.rooms == 7 {
            c.solid(rend.area(0,0,32,32), 0xff0000ff)
            c.backdrop(rend.area(0,0,32,32), 0xffffffff)
        }
    }

    fn agent`))
      const { presentation, ...withoutAtlas } = config
      writeFileSync(join(plain, "export.json"), JSON.stringify(withoutAtlas))
      emptyURL = pathToFileURL(await web(readGame(plain))).href + "?test"
    }
    const { chromium, webkit } = await loadPlaywright()
    for (const engine of [chromium, webkit]) {
      const client = await engine.launch(
        engine === chromium ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {},
      )
      try {
        if (adaptive) {
          await adaptiveProbe(client, url, engine.name(), false, compact && project)
          if (!compact) await rejectedOpening(client, emptyURL, engine.name())
          if (engine === chromium) {
            await adaptiveProbe(client, url, engine.name(), true)
            if (!compact) {
              await networkProbe(client, project)
              await networkProbe(client, project, true)
            }
          }
          continue
        }
        for (const mode of engine === chromium ? ["auto", "astc", "etc", "off", "reject"] : ["auto"]) {
          const page = await client.newPage({ viewport: { width: 256, height: 128 } })
          await page.addInitScript((mode) => {
            const gl = WebGL2RenderingContext.prototype,
              ext = gl.getExtension,
              store = gl.texStorage2D
            const put = gl.compressedTexSubImage2D,
              remove = gl.deleteTexture
            const textures = new Set()
            window.probe = { lods: [], atlas: 0, formats: [], uploads: 0, deleted: 0, invalid: 0, expected: 0 }
            const parameter = gl.texParameteri
            gl.texParameteri = function (target, key, level) {
              if (key === this.TEXTURE_MIN_LOD && textures.has(this.getParameter(this.TEXTURE_BINDING_2D))) probe.lods.push(level)
              return parameter.apply(this, arguments)
            }
            gl.getExtension = function (key) {
              if (key.includes("compressed_texture") && (mode === "off" || (["astc", "etc"].includes(mode) && !key.endsWith("_" + mode)))) return null
              const answer = ext.call(this, key)
              if (answer && key === "WEBGL_compressed_texture_s3tc") probe.expected = 0x83f3
              if (answer && key === "WEBGL_compressed_texture_astc") probe.expected = 0x93b0
              if (answer && key === "WEBGL_compressed_texture_etc") probe.expected = 0x9278
              return answer
            }
            gl.texStorage2D = function (t, n, f, w, h) {
              if (w === 1024 && h === 544) {
                textures.add(this.getParameter(this.TEXTURE_BINDING_2D))
                probe.formats.push(f)
              }
              return store.apply(this, arguments)
            }
            gl.compressedTexSubImage2D = function (t, l, x, y, w, h, f, p, o, n) {
              if ((x | y | w | h) % 4 || w * h !== n || n > 65536) probe.invalid++
              if (!textures.has(this.getParameter(this.TEXTURE_BINDING_2D))) probe.atlas += n
              else probe.uploads += n
              if (mode === "reject" && probe.uploads === n) return put.call(this, t, l, x, y, w, h, 0, p, o, n)
              return put.apply(this, arguments)
            }
            gl.deleteTexture = function (tex) {
              if (textures.delete(tex)) probe.deleted++
              return remove.call(this, tex)
            }
          }, mode)
          page.on("pageerror", error => console.error(error))
          page.on("console", line => { if (/Cannot load/.test(line.text())) console.error(line.text()) })
          await page.goto(url)
          await page.waitForFunction(() => window.rendTest)
          const tap = (code) =>
            page.evaluate((code) => {
              for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code }))
            }, code)
          if (mips) assert.equal(await page.evaluate(() => probe.formats.length), 0)
          await tap("Space")
          await page.waitForFunction(() => rendTest.snapshot()[2] === 2 || !failure.hidden)
          if (mips) await page.waitForFunction(() => probe.lods.includes(0))
          const result = await page.evaluate(() => ({
            ...probe,
            ready: Array.from(rendTest.snapshot().slice(3)),
            error: game.getContext("webgl2").getError(),
          }))
          if (bake && result.expected !== 0x83f3) result.expected = 0
          assert.equal(result.atlas, bake && result.expected ? 512*128*85/64 : 0)
          assert.deepEqual(result.ready, [1, 2])
          assert.equal(result.error, 0)
          assert.equal(result.invalid, 0)
          const retry = mode === "reject" && result.expected
          if (mips) assert.deepEqual(result.lods, retry ? [3,3,2,1,0] : [3,2,1,0])
          assert.equal(result.uploads, result.expected ? (retry && mips ? 1024*544/64 : bytes) : 0)
          assert.deepEqual(result.formats, retry ? [result.expected, 0x8058] : [result.expected || 0x8058])
          await tap("Backspace")
          await page.waitForFunction(() => probe.deleted === probe.formats.length)
          if (bake && result.atlas && mode === "auto" && engine === chromium) {
            await page.evaluate(() => {
              const lose = game.getContext("webgl2").getExtension("WEBGL_lose_context")
              game.addEventListener("webglcontextlost", () => setTimeout(() => lose.restoreContext(), 100), { once: true })
              lose.loseContext()
            })
            await page.waitForFunction(bytes => probe.atlas === 2 * bytes, result.atlas)
            assert.equal(await page.evaluate(() => game.getContext("webgl2").getError()), 0)
          }
          console.log(engine.name(), mode, result.formats, result.uploads, "bytes in blocks, released on exit")
          await page.close()
        }
        if (mips && engine === chromium) await networkProbe(client, project)
      } finally {
        await client.close()
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// Hold the full-resolution response until the game has used the prediction.
// A network stall must not delay arrival, trigger a second fetch, or revive
// an evicted place when the detail finally arrives.
async function networkProbe(browser, project, previewOnly = false) {
  const index = await web(project, { online: true })
  const scratch = mkdtempSync(join(root, ".rend/qa/opening-"))
  const { firstPictures: opening } = exportPage(project, "online", 1, join(scratch, "site"))
  rmSync(scratch, { recursive: true })
  assert.equal(opening.count, 0)
  assert.equal(opening.bytes, opening.prefetchBytes)
  assert(opening.prefetchBytes > 0)
  const page = await browser.newPage({ viewport:{ width:512, height:256 } })
  let guesses = 0, details = 0, release
  const hold = new Promise(resolve => { release = resolve })
  try {
    await page.route("https://probe.invalid/**", async route => {
      const path = new URL(route.request().url()).pathname
      if (path === "/") return route.fulfill({ path:index, contentType:"text/html" })
      assert.match(path, /^\/files\/[0-9a-f]{24}\.[a-z0-9]+$/)
      if (path.endsWith(".mip")) {
        assert.equal(readFileSync(join(dirname(index),path)).length, opening.prefetchBytes)
        guesses++
      }
      if (path.endsWith(".rpi")) {
        details++
        await hold
      }
      await route.fulfill({ path:join(dirname(index),path) })
    })
    // Simulate a busy driver without sleeping on the UI thread. Force two
    // real frames of waiting before the first texture can be accepted.
    await page.addInitScript(() => {
      const gl = WebGL2RenderingContext.prototype
      const poll = gl.clientWaitSync
      window.waitingForMip = true
      window.polls = 0
      gl.clientWaitSync = function (fence, flags, timeout) {
        if (timeout !== 0) throw Error("Blocking wait in picture loader")
        if (window.waitingForMip) {
          window.polls++
          return this.TIMEOUT_EXPIRED
        }
        return poll.apply(this, arguments)
      }
    })
    if (previewOnly) await page.addInitScript(() => {
      const gl = WebGL2RenderingContext.prototype
      const extension = gl.getExtension
      gl.getExtension = function(name) {
        return name.includes("compressed_texture") ? null : extension.apply(this,arguments)
      }
    })
    if (adaptive) await page.addInitScript(() => {
      // Compare attempted operations, never elapsed times or network order.
      const request = window.fetch, instantiate = WebAssembly.instantiate
      let started = false
      window.fetch = function(path) {
        if (String(path).endsWith(".mip")) started = true
        return request.apply(this, arguments)
      }
      WebAssembly.instantiate = function() {
        window.prefixBeforeGame ??= started
        return instantiate.apply(this, arguments)
      }
    })
    const warm = page.waitForResponse(response => response.url().endsWith(".mip"))
    await page.goto("https://probe.invalid/?test")
    await warm
    await page.waitForFunction(() => window.rendTest)
    if (adaptive) assert.equal(await page.evaluate(() => window.prefixBeforeGame), true)
    assert.equal(await page.evaluate(() => rendTest.snapshot()[2]), 0)
    assert.equal(details, 0)
    if (previewOnly) await page.evaluate(() => window.dispatchEvent(new Event("memorypressure")))
    const tap = code => page.evaluate(code => {
      for (const type of ["keydown","keyup"]) window.dispatchEvent(new KeyboardEvent(type,{code}))
    }, code)
    await tap("Space")
    await page.waitForFunction(() => window.polls >= 2)
    assert.equal(await page.evaluate(() => rendTest.snapshot()[3]), 0)
    await page.evaluate(() => { window.waitingForMip = false })
    await page.waitForFunction(() => rendTest.snapshot()[2] === 2)
    // Pressure cancels even a warm speculative prefix. A new demand
    // can reuse the HTTP cache but must never request a detail file.
    if (!previewOnly) assert.equal(guesses, 1)
    assert.equal(details, previewOnly ? 0 : 1)
    const shot = decodePng(await page.locator("#game").screenshot())
    const at = 4 * ((shot.height >> 1) * shot.width + (shot.width >> 2))
    const [r,g,b] = shot.data.subarray(at,at+3)
    assert(r > 210 && g < 40 && b < 40, "Missing first-mip marker: " + [r,g,b])
    await tap("Backspace")
    await page.waitForFunction(() => !rendTest.snapshot()[1])
    release()
    await tap("Space")
    await page.waitForFunction(() => rendTest.snapshot()[2] === 4)
    assert.deepEqual(await page.evaluate(() => Array.from(rendTest.snapshot().slice(3))), [1,2])
    if (previewOnly) {
      assert.equal(details,0)
      console.log("online: RGBA preview-only residency skipped detail through eviction and re-entry")
    } else console.log("online: one predicted prefix, first use with detail stalled, eviction and re-entry")
    if (adaptive && !previewOnly) {
      // A module failure can now arrive with a prefix in flight. It
      // must end that request immediately, without waiting for timeout.
      await page.addInitScript(() => {
        const request = window.fetch
        window.fetch = function(path, options) {
          if (!String(path).endsWith(".mip")) return request.apply(this,arguments)
          window.prefix = options.signal
          return new Promise((_,reject) => prefix.addEventListener("abort", () => reject(prefix.reason)))
        }
        WebAssembly.instantiate = async () => { throw Error("Rejected game module") }
      })
      await page.reload()
      await page.waitForFunction(() => !failure.hidden)
      assert.match(await page.locator("#failure").textContent(), /Rejected game module/)
      assert.equal(await page.evaluate(() => window.prefix?.aborted), true)
    }
  } finally {
    release()
    await page.close()
  }
}

// Observe storage and actual rendered pixels through a pressure cycle.
// Reading sampler LOD alone would miss a retained full-size allocation.
// Refuse just the compact shader. The real first list must still render
// exactly once, without a synthetic frame, tick or recording entry.
async function rejectedOpening(browser, url, engine) {
  const page = await browser.newPage()
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype, source = gl.shaderSource
    window.opening = []
    const context = HTMLCanvasElement.prototype.getContext
    const contexts = new Set()
    HTMLCanvasElement.prototype.getContext = function(kind, options) {
      const result = context.apply(this, arguments)
      if (this.id === "game" && kind === "webgl2") {
        contexts.add(result)
        window.devices = contexts.size
        window.early ??= !document.getElementById("bundle")
      }
      return result
    }
    const bitmap = window.createImageBitmap
    window.createImageBitmap = (...args) => {
      opening.push("bitmap")
      return bitmap(...args)
    }
    const storage = gl.texStorage2D
    window.defaults = []
    gl.texStorage2D = function(target, levels, format, width, height) {
      defaults.push([levels,width,height])
      return storage.apply(this, arguments)
    }
    gl.shaderSource = function(shader, text) {
      if (text.includes("#define REND_SIMPLE 1")) text += "\n#error rejected_compact\n"
      source.call(this, shader, text)
    }
    for (const key of ["linkProgram", "getProgramParameter", "texStorage2D", "drawArraysInstanced", "deleteProgram"]) {
      const original = gl[key]
      gl[key] = function(...args) {
        if (key !== "getProgramParameter" || args[1] === this.LINK_STATUS) opening.push(key)
        return original.apply(this,args)
      }
    }
  })
  try {
    await page.goto(url)
    await page.waitForFunction(() => window.rendTest || !failure.hidden)
    const result = await page.evaluate(() => {
      if (!window.rendTest) throw Error(failure.textContent)
      const gl = document.getElementById("game").getContext("webgl2")
      const program = gl.getParameter(gl.CURRENT_PROGRAM)
      const pixels = rendTest.pixels()
      return { early, devices, preserve:gl.getContextAttributes().preserveDrawingBuffer,
        samplers:["uAtlas","uBack","uPage1"].map(name => !!gl.getUniformLocation(program,name)),
        sprite:[...pixels.slice(40*4,41*4)],
        calls:opening, defaults, tick:rendTest.snapshot()[0], recorded:rendTest.stats().recorded,
        pixel:[...pixels.slice(0,4)] }
    })
    assert.equal(result.tick,0)
    assert.equal(result.recorded,0)
    assert.deepEqual(result.pixel,[16,32,48,255])
    assert.deepEqual(result.sprite,[0,0,0,255])
    assert.deepEqual(result.samplers,[false,false,true])
    assert.equal(result.early,true)
    assert.equal(result.devices,1)
    assert.equal(result.preserve,true)
    // Just the transparent texel shared by the streaming slots. The
    // two opaque defaults are constants in the linked fragment shader.
    assert.deepEqual(result.defaults, [[1,1,1]])
    const storage = result.calls.indexOf("texStorage2D")
    assert(result.calls.indexOf("linkProgram") < storage && storage < result.calls.indexOf("getProgramParameter"))
    assert.deepEqual(result.calls.filter(k => k !== "texStorage2D"),
      ["linkProgram","getProgramParameter","deleteProgram","linkProgram","getProgramParameter","drawArraysInstanced"])
    await page.evaluate(() => {
      for (const type of ["keydown","keyup"]) for (const code of ["Space","Backspace"])
        window.dispatchEvent(new KeyboardEvent(type,{code}))
    })
    await page.waitForFunction(() => rendTest.snapshot()[1] === 7)
    assert.deepEqual(await page.evaluate(() => [...rendTest.pixels().slice(0,4)]),[0,0,0,255])
    console.log(engine,"single-draw recovery, opaque defaults without GPU storage, live stream sampler")
  } finally { await page.close() }
}

async function adaptiveProbe(browser, url, engine, fallback = false, record) {
  const page = await browser.newPage({ viewport:{ width:256, height:128 } })
  if (record) await page.addInitScript(() => {
    // Force the local-page worker fallback on both engines.
    window.Blob = class extends Blob {
      constructor(parts, options) {
        super(options?.type === "text/javascript" ? ["self.createImageBitmap=undefined;", ...parts] : parts, options)
      }
    }
    // Keep the first real program pending until both pictures are in
    // the world. Only the completion query may run during that interval.
    const gl = WebGL2RenderingContext.prototype, get = gl.getExtension, query = gl.getProgramParameter
    const completion = 0x91b1
    let native
    window.linking = { hold:true, polls:0, checks:0, clears:0, draws:0, early:[] }
    gl.getExtension = function(name) {
      const ext = get.apply(this,arguments)
      if (name !== "KHR_parallel_shader_compile") return ext
      native = ext
      return ext ?? { COMPLETION_STATUS_KHR:completion }
    }
    gl.getProgramParameter = function(program,key) {
      if (key === completion) {
        linking.polls++
        if (linking.hold) return false
        if (!native) return true
      } else {
        if (key === this.LINK_STATUS) linking.checks++
        if (linking.hold) linking.early.push("query")
      }
      return query.apply(this,arguments)
    }
    for (const name of ["getActiveUniform","getUniformLocation","useProgram","drawArraysInstanced","clear"]) {
      const original = gl[name]
      gl[name] = function() {
        if (name === "clear") linking.clears++
        else if (linking.hold) linking.early.push(name)
        if (name === "drawArraysInstanced") linking.draws++
        return original.apply(this,arguments)
      }
    }
  })
  page.on("pageerror", err => console.error(err))
  page.on("console", msg => { if (/Cannot load|error/i.test(msg.text())) console.error(msg.text()) })
  await page.addInitScript(fallback => {
    const gl = WebGL2RenderingContext.prototype, store = gl.texStorage2D
    if (fallback) {
      const extension = gl.getExtension
      gl.getExtension = function(name) {
        return name.includes("compressed_texture") ? null : extension.apply(this,arguments)
      }
    }
    const parameter = gl.texParameteri, remove = gl.deleteTexture
    const textures = new Set()
    window.probe = { storage:[], done:0, drawn:0, deleted:0, transfers:[], shaders:[], waits:[] }
    const draw = gl.drawArraysInstanced
    gl.drawArraysInstanced = function() {
      const result = draw.apply(this,arguments)
      probe.shown = probe.shaders.length
      // An upload and two recorded arrivals can precede the real draw
      // while the first shader is still linking.
      if (probe.done > probe.drawn && window.rendTest?.snapshot()[2] === 2) probe.drawn = probe.done
      return result
    }
    const source = gl.shaderSource
    gl.shaderSource = function(shader, text) {
      if (text.includes("out vec4 oColor")) {
        probe.shaders.push(text.includes("#define REND_SIMPLE 1") ? "simple" : "full")
      }
      return source.apply(this,arguments)
    }
    // Charge the first real submit of each class 30 ms without blocking
    // the driver. Observe the actual next pass through the exported player.
    const instantiate = WebAssembly.instantiate, charged = [false,false]
    WebAssembly.instantiate = async function (...args) {
      const result = await instantiate.apply(this,args)
      const api = result.instance?.exports
      if (!api?.rend_upload) return result
      function schedule(state,bytes,busy,gap,kind) {
        if (bytes && !charged[kind]) {
          charged[kind] = true
          busy = 30000
        }
        const next = api.rend_upload(state,bytes,busy,gap,kind)
        if (bytes) probe.transfers.push([kind,state&31,bytes,next&31])
        return next
      }
      function wait(pending, frames) {
        probe.waits.push(frames)
        return api.rend_detail_wait(pending, frames)
      }
      return { ...result, instance:{ exports:{ ...api, rend_upload:schedule, rend_detail_wait:wait } } }
    }
    gl.texStorage2D = function(t,n,f,w,h) {
      if (w === h && w >= 256 && w <= 2048 && w === 128*(1 << n)) {
        textures.add(this.getParameter(this.TEXTURE_BINDING_2D))
        probe.storage.push([w,n,f])
      }
      return store.apply(this,arguments)
    }
    gl.texParameteri = function(t,k,v) {
      if (k === this.TEXTURE_MIN_LOD && !v && textures.has(this.getParameter(this.TEXTURE_BINDING_2D))) probe.done++
      return parameter.apply(this,arguments)
    }
    gl.deleteTexture = function(tex) {
      if (textures.delete(tex)) probe.deleted++
      return remove.apply(this,arguments)
    }
  },fallback)
  await page.goto(url)
  await page.waitForFunction(() => window.rendTest || !failure.hidden)
  await page.evaluate(() => {
    if (!window.rendTest) throw Error(failure.textContent)
    // The context opened during unpack preserves the test frame. Reading
    // that frame must not spend another draw or affect upload scheduling.
    const gl = game.getContext("webgl2"), draw = gl.drawArraysInstanced
    gl.drawArraysInstanced = () => { throw Error("Redrew a preserved frame") }
    try {
      const bytes = rendTest.pixels()
      for (let i=0; i<bytes.length; i+=4) {
        if (bytes[i] !== 16 || bytes[i+1] !== 32 || bytes[i+2] !== 48 || bytes[i+3] !== 255) {
          throw Error("Incorrect opening pixel at " + i/4)
        }
      }
    } finally { gl.drawArraysInstanced = draw }
    for (const type of ["keydown","keyup"]) window.dispatchEvent(new KeyboardEvent(type,{code:"Space"}))
  })
  if (record) {
    await page.waitForFunction(() => linking.polls > 0 && rendTest.snapshot()[2] === 2)
    const { polls, ...before } = await page.evaluate(() => linking)
    assert.deepEqual(before,{hold:true,checks:0,clears:1,draws:0,early:[]})
    await page.evaluate(() => { linking.hold = false })
    await page.waitForFunction(() => linking.draws > 0)
    assert.equal(await page.evaluate(() => linking.checks),1)
    console.log(engine,"one clear and two recorded arrivals during",polls,"completion polls")
  }
  for (let i=0; i<4; i++) {
    if (i===1 || i===2) await page.evaluate(type => window.dispatchEvent(new Event(type)),
      i===1 ? "memorypressure" : "pageshow")
    if (i===3) await page.setViewportSize({ width:1024,height:768 })
    await page.waitForFunction(i => probe.drawn > i && probe.deleted >= i && rendTest.snapshot()[2]===2,i,{timeout:12000})
    // Check the preserved framebuffer before asking the browser for
    // the composited page. Never retry a wrong pixel or force a redraw.
    const pixel = await page.evaluate(() => {
      const gl = game.getContext("webgl2"), value = new Uint8Array(4)
      gl.readPixels(gl.drawingBufferWidth >> 2, gl.drawingBufferHeight >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, value)
      return [...value]
    })
    assert(pixel[0]>210 && pixel[1]<40 && pixel[2]<40,"Wrong framebuffer sprite coordinates: "+pixel)
    const shot = decodePng(await page.locator("#game").screenshot())
    const at = 4*((shot.height>>1)*shot.width+(shot.width>>2))
    const [r,g,b] = shot.data.subarray(at,at+3)
    assert(r>210 && g<40 && b<40,"Wrong sprite coordinates: "+[r,g,b])
    const result = await page.evaluate(() => ({...probe,err:game.getContext("webgl2").getError()}))
    assert.equal(result.err,0)
    assert.equal(result.storage.length,i+1)
    const [w,n,f] = result.storage[i]
    if (fallback) assert.equal(f,0x8058)
    const submits = result.transfers.filter(([kind]) => kind === +(f !== 0x8058))
    assert(submits.length >= 2)
    assert.equal(submits[0][3],1)
    assert.equal(submits[1][1],1)
    for (const [,grant,bytes] of submits) assert(bytes <= grant*65536)
    const base = [1,2,1,0][i] + (f === 0x83f3 ? 0 : 1)
    assert.deepEqual([w,n],[2048>>base,4-base])
    assert.deepEqual(result.shaders, i ? ["simple","full"] : ["simple"])
    if (!i) {
      // Switch with a physically reduced page still bound. Both texture
      // selection and uMip must survive replacing the linked program.
      const polls = await page.evaluate(() => {
        if (window.linking) linking.hold = true
        for (const type of ["keydown","keyup"]) for (const code of ["Space","Backspace"]) {
          window.dispatchEvent(new KeyboardEvent(type,{code}))
        }
        return window.linking?.polls
      })
      if (record) {
        await page.waitForFunction(n => linking.polls > n && probe.shaders.length === 2,polls)
        assert.deepEqual(await page.evaluate(() => [linking.checks,probe.shown]),[1,1])
        await page.evaluate(() => { linking.hold = false })
      }
      await page.waitForFunction(() => rendTest.snapshot()[1] === 7 && probe.shown === 2)
      const after = decodePng(await page.locator("#game").screenshot())
      assert.deepEqual(after.data.subarray(at,at+4), shot.data.subarray(at,at+4))
      const center = at + 2*shot.width
      assert.deepEqual([...after.data.subarray(center,center+3)],[0,255,0])
      const mip = await page.evaluate(() => {
        const gl = game.getContext("webgl2"), program = gl.getParameter(gl.CURRENT_PROGRAM)
        return [...gl.getUniform(program, gl.getUniformLocation(program, "uMip1"))]
      })
      assert.deepEqual(mip,[(1<<base)-1,base])
    }
    console.log(engine, w, n, f, "resident, arrivals unchanged")
  }
  if (record) {
    const waits = await page.evaluate(() => probe.waits)
    assert.equal(waits[0],0)
    assert(waits.every(n => n <= 2))
    const saved = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    const path = join(dir,engine+".walk")
    await (await saved).saveAs(path)
    const world = await machine(record)
    const run = replay(world,world.codec.openTape(readFileSync(path)))
    const native = JSON.parse(execFileSync("./rend", ["replay",home,path], { encoding:"utf8" }))
    assert.equal(native.verified,true)
    assert.equal(native.hash,run.hash)
    assert.equal(native.inputs,run.inputs)
    assert.equal(native.metrics.arrivals,2)
    console.log(engine,run.inputs,"recorded inputs, native and Wasm agree",run.hash)
  }
  await page.close()
}
