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
      const module = ["darkroom", "renderer", "packet-presenter", "quads"].find(name => url === `http://renderer.local/${name}.mjs`)
      if (!module) return route.abort()
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "platform/web", module + ".mjs")) })
    })
    await page.goto("http://renderer.local/")
    const gpu = await page.evaluate(async ({ spots, assets, ...options }) => {
      const bytes = block => Uint8Array.fromBase64 ? Uint8Array.fromBase64(block) : Uint8Array.from(atob(block), c => c.charCodeAt(0))
      const text = ({ buffer }) => {
        const data = new Uint8Array(buffer)
        if (data.toBase64) return data.toBase64()
        let result = ""
        for (let i = 0; i < data.length; i += 32768) result += String.fromCharCode(...data.subarray(i, i + 32768))
        return btoa(result)
      }
      const { width, height } = options, words = block => new Uint32Array(bytes(block).buffer)
      const { darkroom } = await import("/darkroom.mjs")
      const { gl, gpu, draw, check, present, enlarge } = await darkroom(document.querySelector("canvas"), { ...options, assets: bytes(assets) })
      window.present = async block => text(await present(words(block)))
      window.enlarge = async (block, view) => text(await enlarge(words(block), view))
      if (!spots) return gpu
      const { xs, ys } = spots
      check()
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
            await draw(words(blocks[start++]))
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pack ? i * area * 4 : bytesOut)
          }
          if (pack) gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytesOut, 0, count * area * 4)
          for (let i = 0; i < count; i++) for (const y of ys) {
            const row = i * area + (height - 1 - y) * width
            for (let x = 0; x < xs.length; x++) out[to++] = screen[row + xs[x]]
          }
        }
        check()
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
