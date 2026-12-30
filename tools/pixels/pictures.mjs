// Evidence compares what a player showed with a picture that Blood draws from the same packets.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { drawFrame } from "../export/resolver.mjs"
import { root } from "./build.mjs"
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

/** Gives `use` a function that draws a frame in Blood, as ./rend replay --frame does. */
export async function pictures(project, use) {
  if (!project.presentation) return use(null)
  const folder = mkdtempSync(join(tmpdir(), "rend-frame-"))
  let count = 0
  try {
    return await use(async frame => {
      const from = join(folder, "frame-" + ++count), to = from + ".rgba"
      writeFileSync(from, commands(frame))
      await drawFrame(project, from, to)
      return readFileSync(to)
    })
  } finally {
    rmSync(folder, { recursive: true })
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
export async function checkPicture(present, frame, shown, packets, label, bgra = false, width = 0) {
  if (!present) {
    if (!frame.equals(shown)) throw Error(`${label} drew another picture`)
    return 0
  }
  if (!packets || !commands(frame).equals(packets)) throw Error(`${label} produced different drawing commands`)
  const expected = await present(frame)
  if (shown.length !== expected.length) throw Error(`${label} produced the wrong picture size`)
  // A page with quads has to stay within the limits of docs/drawing.md, also in its worst corner.
  if (width) {
    const by = difference(expected, shown, width)
    if (!by.same) throw Error(`${label} drew another picture (mean ${by.mean.toFixed(3)}, ${(100 * by.off).toFixed(3)}% of pixels off by more than 8, worst square ${by.square.toFixed(3)})`)
    return by.mean
  }
  let sum = 0, changed = 0
  for (let i = 0; i < shown.length; i += 4) {
    const delta = Math.abs(shown[i + (bgra ? 2 : 0)] - expected[i]) + Math.abs(shown[i + 1] - expected[i + 1]) +
      Math.abs(shown[i + (bgra ? 0 : 2)] - expected[i + 2])
    sum += delta
    if (delta > 48) changed++
  }
  const mean = 4 * sum / (3 * shown.length)
  if (mean > 2 || changed > shown.length / 400) {
    throw Error(`${label} drew another picture (mean channel difference ${mean.toFixed(3)}, ${changed} pixels over tolerance)`)
  }
  return mean
}
