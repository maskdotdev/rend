// Stamps the glyphs that Canvas.text draws into free space of a game's atlas.
//
//   node tools/art/letters.mjs examples/NAME/assets/atlas.png '{"x":664,"y":0,"w":20,"h":27,"columns":18}'
//
// Replaces that area of the PNG and prints the matching `Letters` value for the game's Blood
// source. Glyphs are white with a dark edge, so any tint stays readable over a painted scene.
// `family` and `weight` choose a font from tools/art/package.json.
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { artPng } from "./png.mjs"
import { decodePng } from "../lib/png.mjs"
import { paintGroups, subset } from "./woff.mjs"

const require = createRequire(new URL("./package.json", import.meta.url))
const FIRST = 32
const COUNT = 59

export function stampLetters(surface, area) {
  const { x, y, w, h, columns, family = "cinzel", weight = 900, size = Math.round(h * 0.78) } = area
  if (![x, y, w, h, columns].every(Number.isInteger) || x < 0 || y < 0 || w < 4 || h < 4 || columns < 1)
    throw Error("Expected a letter grid with whole coordinates and positive dimensions.")
  const rows = Math.ceil(COUNT / columns)
  const target = surface.canvas ?? surface
  const width = columns * w, height = rows * h
  if (x + width > target.width || y + height > target.height) throw Error("The letters do not fit in the atlas.")
  const file = require.resolve(`@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`)
  const codes = Array.from({ length: COUNT }, (_, i) => FIRST + i)
  const glyphs = paintGroups([{ tables: subset(file), codes }], size, [w, h])
  const patch = surface.canvas ? surface.createImageData(width, height) : null
  const widths = []
  const image = patch ?? surface
  const offset = patch ? 0 : y * image.width + x
  for (let row = 0; !patch && row < height; row++) {
    const at = 4 * (offset + row * image.width)
    image.data.fill(0, at, at + width * 4)
  }
  for (const [i, code] of codes.entries()) {
    const glyph = glyphs.get(code)
    widths.push(glyph.advance)
    const left = offset + i % columns * w + Math.floor(i / columns) * h * image.width
    for (let row = 0; row < h; row++) {
      image.data.set(glyph.rgba.subarray(4 * row * w, 4 * (row + 1) * w), 4 * (left + row * image.width))
    }
  }
  if (patch) surface.putImageData(patch, x, y)
  const table = widths.map((n, i) => (i % 20 === 0 ? "\n        " : " ") + n).join(",")
  return `rend.Letters { x: ${x}, y: ${y}, w: ${w}, h: ${h}, columns: ${columns}, widths: [${table},\n    ] }`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, area] = process.argv.slice(2)
  if (!path || !area) throw Error("Usage: node tools/art/letters.mjs ATLAS.png '{\"x\":0,\"y\":0,\"w\":20,\"h\":27,\"columns\":18}'")
  const image = decodePng(readFileSync(path), path)
  console.log(stampLetters(image, JSON.parse(area)))
  writeFileSync(path, artPng(image))
}
