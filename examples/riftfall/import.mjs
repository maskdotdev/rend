// One-time authoring step for the original illustrations. Ordinary builds use the
// resulting game assets directly. Never ship or load the full-resolution paintings.
import { createRequire } from "node:module"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { packMural } from "../../tools/lib/mural.mjs"
import { murals, sheets, assets } from "./layout.mjs"

const require = createRequire(new URL("../fractara/package.json", import.meta.url))
const { createCanvas, loadImage } = require("@napi-rs/canvas")
const originals = process.argv[2]
if (!originals) throw Error("Pass the directory of full-resolution PNG masters.")

for (const [id, name] of murals.entries()) {
  const image = await loadImage(join(originals, name + ".png"))
  const c = createCanvas(960, 540).getContext("2d")
  c.imageSmoothingQuality = "high"
  c.drawImage(image, 0, 0, 960, 540)
  const frame = c.getImageData(0, 0, 960, 540)
  const quality = id === 0 ? 82 : 76
  const words = packMural(frame.data, 960, 540, quality,
    { chromaQuality: quality - 6, lumaMargin: 0.16, chromaMargin: 0.23 })
  writeFileSync(join(assets, name + ".mrl"), deflateSync(Buffer.from(words.buffer), { level: 9 }))
}

// Align to the ground even when a swing extends above the rest of the sheet.
// A common scale within each row preserves the weight shift of the four poses.
for (const { name, kind, columns, top, bottom, w, h, count, scale } of sheets) {
  const image = await loadImage(join(originals, name + ".png"))
  const source = createCanvas(image.width, image.height).getContext("2d")
  source.drawImage(image, 0, 0)
  const dst = createCanvas(w * columns, h * count / columns).getContext("2d")
  for (let i = 0; i < count; ++i) {
    const row = Math.floor(i / columns), col = i % columns
    const x0 = Math.round(image.width * col / columns)
    const x1 = Math.round(image.width * (col + 1) / columns)
    const y0 = top[row], y1 = bottom[row]
    const width = x1 - x0, height = y1 - y0
    const { data } = source.getImageData(x0, y0, width, height)
    let l = width, t = height, r = -1, b = -1
    for (let y = 0; y < height; ++y) for (let x = 0; x < width; ++x) {
      if (data[(y * width + x) * 4 + 3] < 64) continue
      l = Math.min(x, l)
      t = Math.min(y, t)
      r = Math.max(x, r)
      b = Math.max(y, b)
    }
    if (l > r) throw Error("Empty frame in " + name)
    const sw = r - l + 1, sh = b - t + 1
    const ratio = Math.min((w - 2) / sw, (h - 2) / sh, scale || Infinity)
    const dw = Math.round(sw * ratio), dh = Math.round(sh * ratio)
    let pic = image, clip = [x0 + l, y0 + t, sw, sh]
    for (let factor = 2 ** Math.floor(Math.log2(1 / ratio)); factor >= 1; factor /= 2) {
      const c = createCanvas(dw * factor, dh * factor).getContext("2d")
      c.imageSmoothingQuality = "high"
      c.drawImage(pic, ...clip, 0, 0, dw * factor, dh * factor)
      pic = c.canvas
      clip = [0, 0, pic.width, pic.height]
    }
    const bottomAligned = kind !== "symbols"
    dst.drawImage(pic, col * w + Math.floor((w - dw) / 2),
      row * h + (bottomAligned ? h - dh - 2 : Math.floor((h - dh) / 2)))
  }
  writeFileSync(join(assets, kind + ".webp"), dst.canvas.toBuffer("image/webp", 100))
}
