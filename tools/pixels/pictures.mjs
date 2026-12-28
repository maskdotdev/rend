// Evidence and --frame ask the same presenter as the game to turn verified draws into
// pictures. No player, input loop, save or game-specific state decoder runs in this page.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { artwork, root } from "./build.mjs"
import { usedWords } from "./machine.mjs"

export function commands(frame) {
  const head = Uint32Array.from({ length: 40 }, (_, i) => frame.readUInt32LE(4 * i)), end = 4 * usedWords(head)
  if (!head[32] && head[0] !== 5 || end > frame.length) throw Error("Invalid draw packet count")
  return frame.subarray(0, end)
}

export async function loadPlaywright() {
  const { resolve } = createRequire(import.meta.url)
  let file
  try { file = resolve("playwright", { paths: [join(root, ".rend/qa"), root] }) }
  catch { throw Error("Browser evidence and WebGL capture need Playwright in .rend/qa") }
  return import(pathToFileURL(file).href).then(module => module.default)
}

/** One page with the game's own presenter and artwork. With `spots` it can answer with just those columns and rows. */
async function studio(project, spots, args = []) {
  const { chromium } = await loadPlaywright()
  const data = inflateSync(readFileSync(await artwork(project)).subarray(4), { maxOutputLength: 16 << 20 })
  const browser = await chromium.launch({ args })
  try {
    const page = await browser.newPage()
    // Only local modules and the original pictures. No external requests.
    await page.route("**/*", async route => {
      const url = route.request().url()
      if (url === "http://renderer.local/") return route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" })
      const id = url.match(/^http:\/\/renderer\.local\/picture\/(\d+)$/)?.[1]
      const file = project.pictures?.files[id - 1]
      if (file) return route.fulfill({ contentType: file.endsWith(".webp") ? "image/webp" : "image/png", body: readFileSync(join(root, file)) })
      const module = ["renderer", "packet-presenter", "quads"].find(name => url === `http://renderer.local/${name}.mjs`)
      if (!module) return route.abort()
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "platform/web", module + ".mjs")) })
    })
    await page.goto("http://renderer.local/")
    const gpu = await page.evaluate(async ({ width, height, quads, sprites, large, assets, first, places, spots }) => {
      const canvas = document.querySelector("canvas")
      canvas.width = width
      canvas.height = height
      // An isolated draw may come from anywhere in a run. Decode the named files directly,
      // independently of the streaming player's worker and uploads.
      const pages = []
      const pictures = places && { sample(gl, program) {
        for (let i = first; i < first + places; i++) gl.uniform1i(program["uPage" + i] ?? null, i + 2)
      }, attach(gl, texture) {
        for (let i = first; i < first + places; i++) {
          const unit = i + 2
          let held = 0, page
          pages.push(async list => {
            const id = list[18 + i]
            if (!id || id === held) return
            const bitmap = await createImageBitmap(await (await fetch("/picture/" + id)).blob(),
              { colorSpaceConversion: "none", premultiplyAlpha: "premultiply" })
            if (page) gl.deleteTexture(page)
            page = texture(unit, bitmap, 3)
            held = id
            bitmap.close()
            renderer.wake()
          })
        }
      } }
      // The presenter draws nothing for a list like the last one, so between two pictures the canvas has to keep the first.
      let lost = false
      const renderer = quads ? (await import("/quads.mjs")).quadPresenter(canvas, { pictures, preserve: true, lost() { lost = true } })
        : (await import("/packet-presenter.mjs")).packetPresenter(width, height, sprites, large)
      const ctx = quads ? null : canvas.getContext("2d", { alpha: false, willReadFrequently: true })
      const bytes = block => Uint8Array.fromBase64 ? Uint8Array.fromBase64(block) : Uint8Array.from(atob(block), c => c.charCodeAt(0))
      ;(await renderer.prepare(bytes(assets))).commit()
      const text = ({ buffer }) => {
        const data = new Uint8Array(buffer) // clamped bytes have no toBase64
        if (data.toBase64) return data.toBase64()
        let result = ""
        for (let i = 0; i < data.length; i += 32768) result += String.fromCharCode(...data.subarray(i, i + 32768))
        return btoa(result)
      }
      async function show(list) {
        if (pages.length) await Promise.all(pages.map(load => load(list)))
        renderer.draw(list, ctx)
      }
      const draw = block => show(new Uint32Array(bytes(block).buffer))
      const resize = (width, height) => {
        if (canvas.width !== width) canvas.width = width
        if (canvas.height !== height) canvas.height = height
      }
      const gl = quads && canvas.getContext("webgl2")
      let piece = "" // of the stage, when the canvas holds nothing else
      // Pictures may be asked for before the last one is there. They still share one canvas.
      let turn = Promise.resolve()
      const inTurn = work => (...args) => {
        const next = turn.then(() => work(...args))
        turn = next.catch(() => {})
        return next
      }
      window.present = inTurn(async block => {
        if (piece) {
          piece = ""
          gl.disable(gl.SCISSOR_TEST)
          renderer.wake()
        }
        resize(width, height)
        await draw(block)
        return text(quads ? renderer.read() : ctx.getImageData(0, 0, width, height).data)
      })
      // The light is a small picture of its own, which a piece of the stage needs whole.
      if (gl) {
        const bind = gl.bindFramebuffer
        gl.bindFramebuffer = (target, frame) => {
          bind.call(gl, target, frame)
          if (piece) gl[frame ? "disable" : "enable"](gl.SCISSOR_TEST)
        }
      }
      let found, turned
      // A piece of the stage, on a canvas that is `zoom` times as large. The card fills no pixel outside of it.
      window.enlarge = inTurn(async (block, { x, y, w, h, zoom }) => {
        const list = new Uint32Array(bytes(block).buffer), [across, down] = list.subarray(36, 38)
        const place = [x * zoom, (down - y - h) * zoom, w * zoom, h * zoom], [, , wide, high] = place, row = wide * 4
        if (piece !== String(place)) {
          piece = String(place)
          gl.enable(gl.SCISSOR_TEST)
          gl.scissor(...place)
          renderer.wake()
          found = new Uint8Array(row * high)
          turned = new Uint8Array(row * high)
        }
        resize(across * zoom, down * zoom)
        await show(list)
        if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) throw Error(`WebGL has no room for ${canvas.width} x ${canvas.height} pixels`)
        gl.readPixels(...place, gl.RGBA, gl.UNSIGNED_BYTE, found)
        for (let line = 0; line < high; line++) turned.set(found.subarray(line * row, (line + 1) * row), (high - 1 - line) * row)
        const error = gl.getError()
        if (error || gl.isContextLost()) throw Error(`WebGL could not draw or read the picture (error ${error})`)
        return text(turned)
      })
      if (!gl) return ""
      const info = gl.getExtension("WEBGL_debug_renderer_info"), gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
      if (!spots) return gpu
      const { xs, ys } = spots
      if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) throw Error(`WebGL has no room for ${width} x ${height} pixels`)
      // Queue a few reads before waiting for the GPU. Cap staging at 4 MiB on
      // each side. A large picture keeps the original single-buffer path.
      const area = width * height, capacity = Math.max(1, Math.min(8, Math.floor((1 << 20) / area)))
      const screen = new Uint32Array(area * capacity), bytesOut = new Uint8Array(screen.buffer)
      const pack = capacity > 1 && gl.createBuffer()
      if (pack) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack)
        gl.bufferData(gl.PIXEL_PACK_BUFFER, bytesOut.length, gl.STREAM_READ)
      }
      window.sample = async blocks => {
        const out = new Uint32Array(blocks.length * xs.length * ys.length)
        let to = 0
        for (let start = 0; start < blocks.length;) {
          const count = pack ? Math.min(capacity, blocks.length - start) : 1
          for (let i = 0; i < count; i++) {
            await draw(blocks[start++])
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pack ? i * area * 4 : bytesOut)
          }
          if (pack) gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytesOut, 0, count * area * 4)
          for (let i = 0; i < count; i++) for (const y of ys) {
            const row = i * area + (height - 1 - y) * width
            for (let x = 0; x < xs.length; x++) out[to++] = screen[row + xs[x]]
          }
        }
        // A card that is gone draws nothing, which must never pass for a calm picture.
        if (lost || gl.isContextLost()) throw Error("The browser took the graphics card away")
        const error = gl.getError()
        if (error !== gl.NO_ERROR) throw Error(`WebGL could not draw or read the samples (error ${error})`)
        const wrong = gl.getError()
        if (wrong) throw Error("WebGL reports error " + wrong)
        return text(out)
      }
      return gpu
    }, { spots, width: project.width, height: project.height, quads: !!project.presentation.quads, sprites: project.renderer === "sprites",
      first: project.pictures?.first, places: project.pictures?.places, large: !!project.presentation.largeAtlas, assets: data.toString("base64") })
    return { page, gpu, version: browser.version(), close: () => browser.close() }
  } catch (error) {
    await browser.close()
    throw error
  }
}

/** Chromium headless defaults to software on macOS. This prefers the system's graphics card and falls back to the default,
 *  which headless machines have too. */
async function fast(project, spots) {
  if (process.platform === "darwin") {
    try { return await studio(project, spots, ["--use-angle=metal"]) }
    catch (error) {
      if (!/WebGL|context|graphics card/i.test(error.message)) throw error
    }
  }
  return studio(project, spots)
}

/** Gives `use` a function that draws a frame, and the name of what draws. It can take the next frames before the first is
 *  there, which saves most of the way to the browser. A game with quads also takes a piece of the stage,
 *  { x, y, w, h, zoom }, and with `card` the graphics card draws it where there is one. Without it Chromium draws in software
 *  on a Mac, so that a comparison gives the same on each of them. */
export async function pictures(project, use, { card = false } = {}) {
  if (!project.presentation) return use(null)
  const { page, gpu, close } = await (card && project.presentation.quads ? fast : studio)(project)
  try {
    return await use(async (frame, view) => Buffer.from(await page.evaluate(([data, view]) => view ? window.enlarge(data, view) : window.present(data),
      [commands(frame).toString("base64"), view]), "base64"), gpu)
  } finally {
    await close()
  }
}

/** The first line of what went wrong, without the name of the call that Playwright puts before it. */
export const pageError = ({ message }) => message.split("\n")[0].replace(/^\w+\.\w+: (?:Error: )?/, "").trim()

/** The flash meter's pixels of a game with quads, drawn by its real presenter. `sample` takes lists in base64 and gives
 *  the RGBA at the chosen columns and rows, picture after picture. `drawnBy` names the renderer that ran. */
export async function sampler(project, spots) {
  if (!project.presentation?.quads) throw Error("Only a game with quads is sampled in Chromium")
  const { page, gpu, version, close } = await fast(project, spots)
  return { drawnBy: `Chromium ${version} with WebGL on ${gpu}`, close, async sample(lists) {
    const samples = Buffer.from(await page.evaluate(lists => window.sample(lists), lists), "base64")
    if (samples.length !== lists.length * spots.xs.length * spots.ys.length * 4) throw Error("Chromium returned incomplete samples")
    return samples
  } }
}

/** Collects the frames of one run, since asking the browser for each would cost a round trip. `deliver` gets samples and
 *  how many pictures they show, in order. After a failure nothing more is drawn, and `finish` says what arrived before. */
export function batches(sample, deliver, { most = 32, room = 4 << 20 } = {}) {
  let lists = [], size = 0, shown = 0, failure = ""
  let delivered, writeError
  async function flush() {
    if (failure || !lists.length) return
    const batch = lists
    let samples
    lists = []
    size = 0
    try { samples = await sample(batch) } catch (error) {
      failure = pageError(error) || "It gave no reason."
      return
    }
    // Overlap the pipe to the Blood meter with the next draw. Do not
    // queue another write until the previous one has drained.
    await delivered
    if (writeError) throw writeError
    delivered = Promise.resolve(deliver(samples, batch.length)).catch(error => { writeError = error || Error("Sample delivery failed") })
    shown += batch.length
  }
  return {
    async add(frame) {
      if (failure) return
      const list = commands(frame).toString("base64") // a copy, since the game draws over its memory
      if (lists.length && size + list.length > room) await flush()
      lists.push(list)
      size += list.length
      if (lists.length >= most) await flush()
    },
    async finish() {
      await flush()
      await delivered
      if (writeError) throw writeError
      return { shown, failure }
    },
  }
}

/** How far two RGBA pictures of quads are apart, over every pixel and color: the mean, the share of pixels that are off by
 *  more than 8, the worst value and the mean of the worst square of 8 x 8 pixels. `same` holds the limits of
 *  docs/drawing.md. Two honest renderers stay below them. One missing thing shows only in its own square. */
export function difference(expected, shown, width) {
  if (shown.length !== expected.length) throw Error("The pictures have different sizes")
  const SIDE = 8, pixels = shown.length / 4, across = Math.ceil(width / SIDE), squares = new Float64Array(across * Math.ceil(pixels / width / SIDE))
  let sum = 0, worst = 0, off = 0
  for (let i = 0, at = 0; i < pixels; i++, at += 4) {
    const red = Math.abs(shown[at] - expected[at]), green = Math.abs(shown[at + 1] - expected[at + 1]), blue = Math.abs(shown[at + 2] - expected[at + 2])
    if (!(red | green | blue)) continue
    const most = Math.max(red, green, blue), x = i % width
    sum += red + green + blue
    if (most > worst) worst = most
    if (most > 8) off++
    squares[Math.floor((i - x) / width / SIDE) * across + Math.floor(x / SIDE)] += red + green + blue
  }
  const mean = sum / (3 * pixels), square = squares.reduce((a, b) => Math.max(a, b), 0) / (3 * SIDE * SIDE)
  return { mean, worst, off: off / pixels, square, same: mean <= 1 && off <= pixels / 1000 && square <= 3 }
}

// Compare commands exactly. GPU texture sampling and shader arithmetic may differ by
// a few levels across APIs. Check the presented colors separately and report both.
export async function checkPicture(present, frame, shown, packets, label, bgra = false) {
  if (!present) {
    if (!frame.equals(shown)) throw Error(`${label} drew another picture`)
    return 0
  }
  if (!packets || !commands(frame).equals(packets)) throw Error(`${label} produced different drawing commands`)
  const expected = await present(frame)
  if (shown.length !== expected.length) throw Error(`${label} produced the wrong picture size`)
  let difference = 0, changed = 0
  for (let i = 0; i < shown.length; i += 4) {
    const delta = Math.abs(shown[i + (bgra ? 2 : 0)] - expected[i]) + Math.abs(shown[i + 1] - expected[i + 1]) +
      Math.abs(shown[i + (bgra ? 0 : 2)] - expected[i + 2])
    difference += delta
    if (delta > 48) changed++
  }
  const mean = 4 * difference / (3 * shown.length)
  if (mean > 2 || changed > shown.length / 400) {
    throw Error(`${label} drew another picture (mean channel difference ${mean.toFixed(3)}, ${changed} pixels over tolerance)`)
  }
  return mean
}
