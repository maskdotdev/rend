// Prepare independent half-size Rend murals from the six new paintings and
// five original rooms. The game decodes only the mural for its current hall.
// Usage: node tools/riftfall/plates.mjs PAINTINGS DECODED_ARENAS OUTPUT
// Include plate-0.png to prepare the full-size cover for quads too.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { loadCanvas } from "../art/pack.mjs"
import { packMurals } from "../lib/mural.mjs"

const [paintings, arenas, out] = process.argv.slice(2)
if (!out) throw Error("Supply the paintings, original 960x540 frames and output directory")
const { loadImage, createCanvas } = loadCanvas()
// The first five slots keep the quick run's order. Fracture, the tree,
// the altar and the forge also serve as dungeon stages.
const rooms = [1, 2, 3, 4, 5, "ancestral-pit", "under-city-works", "iron-monastery",
  "hunters-blind", "dragon-lair", "bloom-conservatory"]
const plates = join(out, "chambers")
mkdirSync(plates, { recursive: true })

// Encode each painting separately. No padded seams and no second compression of an existing WebP.
function background(canvas, page) {
  const encoded = canvas.toBuffer("image/webp", 67)
  let start = 12
  while (start + 8 <= encoded.length && encoded.toString("ascii", start, start + 4) !== "VP8 ") {
    start += 8 + (encoded.readUInt32LE(start + 4) + 1 & ~1)
  }
  if (start + 8 > encoded.length || start + 8 + (encoded.readUInt32LE(start + 4) + 1 & ~1) !== encoded.length) {
    throw Error("Expected a plain opaque WebP")
  }
  // Only the image chunk, without the encoder's color profile.
  const bytes = Buffer.concat([encoded.subarray(0, 12), encoded.subarray(start)])
  bytes.writeUInt32LE(bytes.length - 8, 4)
  writeFileSync(join(plates, page + ".webp"), bytes)
}

const cover = join(arenas, "plate-0.png")
if (existsSync(cover)) {
  const title = await loadImage(cover)
  if (title.width !== 960 || title.height !== 540) throw Error("Expected the 960×540 cover")
  const canvas = createCanvas(960, 540)
  canvas.getContext("2d").drawImage(title, 0, 0)
  background(canvas, 0)
}

const sheets = []
for (const [at, room] of rooms.entries()) {
  const ctx = createCanvas(480, 270).getContext("2d")
  ctx.imageSmoothingQuality = "high"
  const file = typeof room === "string" ? join(paintings, room + ".png") : join(arenas, "plate-" + room + ".png")
  ctx.drawImage(await loadImage(file), 0, 0, 480, 270)
  background(ctx.canvas, at + 1)
  sheets.push(ctx.getImageData(0, 0, 480, 270).data)
}
const murals = packMurals(sheets, 480, 270, 68, { chromaQuality: 62, lumaMargin: 0.16, chromaMargin: 0.23 })
for (const [at, data] of murals.entries()) {
  writeFileSync(join(plates, (at + 1) + ".mrl"), deflateSync(Buffer.from(data.buffer), { level: 9 }))
}
