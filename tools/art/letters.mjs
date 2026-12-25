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

const require = createRequire(new URL("./package.json", import.meta.url))
const FIRST = 32
const COUNT = 59

export function stampLetters(g, GlobalFonts, area) {
  const { x, y, w, h, columns, family = "cinzel", weight = 900, size = Math.round(h * 0.78) } = area
  const name = family + weight
  if (!GlobalFonts.has(name)) {
    const path = require.resolve(`@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`)
    if (!GlobalFonts.registerFromPath(path, name)) throw Error("Cannot load " + path)
  }
  const rows = Math.ceil(COUNT / columns)
  if (x + columns * w > g.canvas.width || y + rows * h > g.canvas.height)
    throw Error("The letters do not fit in the atlas.")
  g.clearRect(x, y, columns * w, rows * h)
  g.save()
  g.font = `${size}px ${name}`
  g.textBaseline = "alphabetic"
  g.lineJoin = "round"
  const edge = Math.max(2, h / 9)
  const widths = []
  for (let i = 0; i < COUNT; i++) {
    const letter = String.fromCharCode(FIRST + i)
    const advance = g.measureText(letter).width
    // Squeeze the few letters that are wider than a cell, such as W.
    const fit = Math.min(1, (w - edge) / advance)
    widths.push(Math.max(1, Math.round(advance * fit + edge * 0.35)))
    if (letter === " ") continue
    const left = x + (i % columns) * w
    const top = y + Math.floor(i / columns) * h
    g.save()
    g.beginPath()
    g.rect(left, top, w, h)
    g.clip()
    g.translate(left + edge / 2, top + h * 0.79)
    g.scale(fit, 1)
    g.lineWidth = edge
    g.strokeStyle = "#1a0b16"
    g.strokeText(letter, 0, 0)
    g.fillStyle = "#fff"
    g.fillText(letter, 0, 0)
    g.restore()
  }
  g.restore()
  const table = widths.map((n, i) => (i % 20 === 0 ? "\n        " : " ") + n).join(",")
  return `rend.Letters { x: ${x}, y: ${y}, w: ${w}, h: ${h}, columns: ${columns}, widths: [${table},\n    ] }`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, area] = process.argv.slice(2)
  if (!path || !area) throw Error("Usage: node tools/art/letters.mjs ATLAS.png '{\"x\":0,\"y\":0,\"w\":20,\"h\":27,\"columns\":18}'")
  const { createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas")
  const image = await loadImage(readFileSync(path))
  const canvas = createCanvas(image.width, image.height)
  const g = canvas.getContext("2d")
  g.drawImage(image, 0, 0)
  console.log(stampLetters(g, GlobalFonts, JSON.parse(area)))
  writeFileSync(path, canvas.toBuffer("image/png"))
}
