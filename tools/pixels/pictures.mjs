// Evidence and --frame ask the same presenter as the game to turn verified draws into
// pictures. No player, input loop, save or game-specific state decoder runs in this page.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { artwork, root } from "./build.mjs"
import { usedWords } from "./presentation.mjs"

export function commands(frame) {
  const head = Uint32Array.from({ length: 40 }, (_, i) => frame.readUInt32LE(4 * i)), end = 4 * usedWords(head)
  if (!head[32] || end > frame.length) throw Error("Invalid draw packet count")
  return frame.subarray(0, end)
}

export async function loadPlaywright() {
  const { resolve } = createRequire(import.meta.url)
  let file
  try { file = resolve("playwright", { paths: [join(root, ".rend/qa"), root] }) }
  catch { throw Error("Browser evidence and WebGL capture need Playwright in .rend/qa") }
  return import(pathToFileURL(file).href).then(module => module.default)
}

export async function pictures(project, use) {
  if (!project.presentation) return use(null)
  const { chromium } = await loadPlaywright()
  const data = inflateSync(readFileSync(await artwork(project)).subarray(4), { maxOutputLength: 16 << 20 })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    // Two local ES modules, served entirely from the checkout. No external requests.
    await page.route("**/*", async route => {
      const url = route.request().url()
      if (url === "http://renderer.local/") return route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" })
      const module = ["renderer", "packet-presenter", "quads"].find(name => url === `http://renderer.local/${name}.mjs`)
      if (!module) return route.abort()
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "platform/web", module + ".mjs")) })
    })
    await page.goto("http://renderer.local/")
    await page.evaluate(async ({ width, height, quads, sprites, large, assets }) => {
      const canvas = document.querySelector("canvas")
      canvas.width = width
      canvas.height = height
      const renderer = quads ? (await import("/quads.mjs")).quadPresenter(canvas) : (await import("/packet-presenter.mjs")).packetPresenter(width, height, sprites, large)
      const ctx = quads ? null : canvas.getContext("2d", { alpha: false, willReadFrequently: true })
      const bytes = block => Uint8Array.from(atob(block), c => c.charCodeAt(0))
      ;(await renderer.prepare(bytes(assets))).commit()
      window.present = block => {
        renderer.draw(new Uint32Array(bytes(block).buffer), ctx)
        const data = quads ? renderer.read() : ctx.getImageData(0, 0, width, height).data
        let result = ""
        for (let i = 0; i < data.length; i += 32768) result += String.fromCharCode(...data.subarray(i, i + 32768))
        return btoa(result)
      }
    }, { width: project.width, height: project.height, quads: !!project.presentation.quads, sprites: project.renderer === "sprites",
      large: !!project.presentation.largeAtlas, assets: data.toString("base64") })
    return await use(async frame => Buffer.from(await page.evaluate(data => window.present(data),
      commands(frame).toString("base64")), "base64"))
  } finally {
    await browser.close()
  }
}

/** How far two RGBA pictures of quads are apart, over every pixel and color. `same` holds the limits of docs/drawing.md. */
export function difference(expected, shown) {
  if (shown.length !== expected.length) throw Error("The pictures have different sizes")
  let sum = 0, worst = 0, off = 0
  for (let i = 0; i < shown.length; i += 4) {
    const red = Math.abs(shown[i] - expected[i]), green = Math.abs(shown[i + 1] - expected[i + 1]), blue = Math.abs(shown[i + 2] - expected[i + 2])
    const most = Math.max(red, green, blue)
    sum += red + green + blue
    if (most > worst) worst = most
    if (most > 8) off++
  }
  const pixels = shown.length / 4, mean = sum / (3 * pixels)
  return { mean, worst, off: off / pixels, same: mean <= 0.25 && off <= pixels / 1000 }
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
