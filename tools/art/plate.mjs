// Turns a full-resolution painting into a backdrop for pack.mjs. Keep the
// painting out of the game folder. Builds read only the resulting plate.
import { writeFileSync } from "node:fs"
import { extname } from "node:path"
import { parseArgs } from "node:util"
import { deflateSync } from "node:zlib"
import { packMural } from "../lib/mural.mjs"
import { loadCanvas } from "./pack.mjs"

const usage = "Usage: node tools/art/plate.mjs PAINTING OUTPUT.mrl [--size 960x540] [--quality 76]"
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  size: { type: "string", default: "960x540" }, quality: { type: "string", default: "76" },
} })
const [painting, output] = positionals
const [width, height] = (/^\d+x\d+$/.test(values.size) ? values.size.split("x") : []).map(Number)
const quality = Number(values.quality)
if (positionals.length !== 2 || extname(output) !== ".mrl") throw Error(usage)
if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 4096)) throw Error("Size must be WIDTHxHEIGHT, up to 4096x4096.")
if (!Number.isInteger(quality) || quality < 7 || quality > 100) throw Error("Quality must be a whole number from 7 to 100.")

const { createCanvas, loadImage } = loadCanvas()
const c = createCanvas(width, height).getContext("2d")
c.imageSmoothingQuality = "high"
c.drawImage(await loadImage(painting), 0, 0, width, height)
const words = packMural(c.getImageData(0, 0, width, height).data, width, height, quality,
  { chromaQuality: quality - 6, lumaMargin: 0.16, chromaMargin: 0.23 })
writeFileSync(output, deflateSync(Buffer.from(words.buffer), { level: 9 }))
