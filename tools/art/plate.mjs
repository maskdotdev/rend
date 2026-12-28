// Turns a full-resolution painting into a backdrop for pack.mjs. Keep the
// painting out of the game folder. Builds read only the resulting plate.
import { readFileSync, writeFileSync } from "node:fs"
import { extname } from "node:path"
import { parseArgs } from "node:util"
import { deflateSync } from "node:zlib"
import { packMural } from "../lib/mural.mjs"
import { paintPlate } from "../export/resolver.mjs"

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

const input = readFileSync(painting)
const tuning = { chromaQuality: quality - 6, lumaMargin: 0.16, chromaMargin: 0.23 }
// Source paintings can exceed the game's texture limits. Route only
// recognized out-of-profile PNGs to the optional importer. A decoder
// error in a supported format must still stop the build.
const png = input[0] === 137
const externalPng = png && input.length >= 33 && (
  input.readUInt32BE(16) > 4096 || input.readUInt32BE(20) > 4096 ||
  input[28] === 1 || input[24] === 16 || input[25] === 0 && [1, 2, 4].includes(input[24]))
let words
if (png && !externalPng || input.toString("ascii", 0, 4) === "RIFF") {
  const settings = Buffer.alloc(40)
  settings.writeUInt32LE(width)
  settings.writeUInt32LE(height, 4)
  for (const [i, v] of [quality, tuning.chromaQuality, tuning.lumaMargin, tuning.chromaMargin].entries())
    settings.writeDoubleLE(v, 8 + 8 * i)
  words = paintPlate(Buffer.concat([settings, input]))
} else {
  // Keep the optional importer for JPEG and other non-native sources.
  const { loadCanvas } = await import("./pack.mjs")
  const { createCanvas, loadImage } = loadCanvas()
  const c = createCanvas(width, height).getContext("2d")
  c.imageSmoothingQuality = "high"
  c.drawImage(await loadImage(input), 0, 0, width, height)
  words = Buffer.from(packMural(c.getImageData(0, 0, width, height).data, width, height, quality, tuning).buffer)
}
writeFileSync(output, deflateSync(words, { level: 9 }))
