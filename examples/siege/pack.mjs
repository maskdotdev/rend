// The runtime directly addresses the packed field. No game-sized intermediate
// atlas is needed at startup or when drawing. See src/art.blood for the reader.
import { deflateSync } from "node:zlib"
import { encodeTerrain, storeTerrain } from "./terrain.mjs"
import { encodeIndices } from "./terrain-codec.mjs"

const WIDTH = 1536, HEIGHT = 864, ROWS = 1024
const SPRITES = 132 // 4 × 30 fighter poses, then 12 projectiles
const MAX_COLORS = 0xc000
const HUD_SPLIT = 1062 // Start of the agent button. The reader can also seek here inside the glyphs.

// Keep the frequently drawn fighters in full color. Each row carries its
// original horizontal offset and width, right down to the last faint pixel.
function sprites(sheet, legion) {
  const rows = [], pixels = []
  for (let sprite = 0; sprite < SPRITES; sprite++) {
    const at = (HEIGHT + (sprite / 30 | 0) * 32) * WIDTH + sprite % 30 * 32
    for (let y = 0; y < 32; y++) {
      const start = at + y * WIDTH
      let left = 0, end = 32
      while (end && !sheet[start + end - 1]) end--
      while (left < end && !sheet[start + left]) left++
      // Close-ups only need the visible span. Round its width up to a
      // SIMD group, extending left when the last pixel hits the right edge.
      // The small formations still use one tightly packed square per pose.
      if (legion && sprite < 30) {
        const width = (end - left + 3) & ~3
        left = Math.min(left, 32 - width)
        end = left + width
      } else if (legion && sprite < 102) {
        const inset = (sprite - 30) % 18 >= 14 ? 8 : 10
        const active = y >= inset && y < 32 - inset
        if (end && (!active || left < inset || end > 32 - inset)) throw new Error("Miniature exceeds tile")
        if (active) { left = inset; end = 32 - inset }
      }
      rows.push((end - left) << 5 | left)
      for (let x = left; x < end; x++) pixels.push(sheet[start + x])
    }
  }
  return { rows, pixels }
}

// The panels and spell discs share a lossless palette. Long gradients often
// contain short horizontal runs. Reserve the first 2,048 slots for the colors
// that benefit most from a single 16-bit repeat code.
function overlays(sheet) {
  const runs = [], hits = new Map(), offsets = []
  for (let y = 0; y < ROWS; y++) {
    const row = sheet.subarray((y + HEIGHT) * WIDTH, (y + HEIGHT + 1) * WIDTH)
    const skip = y < 128 ? 960 : y < 160 ? 384 : 0 // packed separately above
    offsets.push(runs.length)
    for (let x = 0; x < WIDTH;) {
      const color = x < skip ? 0 : row[x]
      let end = x < skip ? skip : x + 1
      // Give the small controls on the right an exact entry point.
      const limit = (y < 160 || y >= 952) && x < HUD_SPLIT ? HUD_SPLIT : WIDTH
      while (end < limit && row[end] === color) end++
      const count = end - x
      hits.set(color, (hits.get(color) ?? 0) + Number(count >= 2 && count <= 8))
      runs.push(color, count)
      x = end
    }
  }
  if (hits.size > MAX_COLORS) throw new Error("The siege overlay palette is full")
  const colors = [...hits.keys()].sort((a, b) => hits.get(b) - hits.get(a) || a - b)
  const index = new Map(colors.map((color, i) => [color, i]))
  const tokens = [], rows = []
  for (let i = 0; i < runs.length; i += 2) {
    if (i === offsets[rows.length]) rows.push(tokens.length)
    const id = index.get(runs[i]), length = runs[i + 1]
    if (length === 1) tokens.push(id)
    else if (length <= 8 && id < 2048) tokens.push(MAX_COLORS + (length - 2) * 2048 + id)
    else tokens.push(0xf800 + length - 1, id)
  }
  rows.push(tokens.length)
  return { colors, rows, tokens: Uint16Array.from(tokens) }
}

// A little-endian word count followed by a zlib stream. FLD5 and FLD6
// carry opaque RGB terrain and premultiplied RGBA foregrounds.
export function packField(sheet, { legion = false, compact = false } = {}) {
  if (!(sheet instanceof Uint32Array) || sheet.length !== WIDTH * (HEIGHT + ROWS)) {
    throw new Error("Expected the complete 1536 × 1888 siege sheet")
  }
  const ground = encodeTerrain(sheet.subarray(0, WIDTH * HEIGHT), WIDTH, HEIGHT)
  const stamps = sprites(sheet, legion), panels = overlays(sheet)
  const tiles = ground.length / 48
  const spritesAt = 10 + tiles * 12
  const palette = spritesAt + stamps.pixels.length
  const indices = palette + panels.colors.length
  const table = indices + tiles * 32
  const runs = table + stamps.rows.length + panels.rows.length
  const words = new Uint32Array(runs + Math.ceil(panels.tokens.length / 2))
  if (words.byteLength > 2 * 1024 * 1024) throw new Error("The siege field exceeds 2 MiB in memory")
  words.set([legion ? 0x36444c46 : 0x35444c46, words.length, palette, panels.colors.length])
  const ink = 992 * WIDTH + 400
  words.set(sheet.subarray(ink, ink + 6), 4)
  storeTerrain(ground, words.subarray(10, spritesAt), words.subarray(indices, table))
  if (legion && compact) {
    const encoded = encodeIndices(ground)
    if (encoded) {
      words[0] = 0x37444c46 // FLD7. Only the index encoding changes.
      words.set(encoded, indices)
    }
  }
  words.set(stamps.pixels, spritesAt)
  words.set(panels.colors, palette)
  words.set(stamps.rows, table)
  words.set(panels.rows, table + stamps.rows.length)
  new Uint16Array(words.buffer, runs * 4).set(panels.tokens)
  // Deflate the original sprite colors and the differences between adjacent
  // palette entries. Both row tables store lengths. Rebuild offsets on load.
  for (let i = indices - 1; i > palette; i--) words[i] -= words[i - 1]
  for (let i = runs - 1; i > table + stamps.rows.length; i--) words[i] -= words[i - 1]
  const size = Buffer.alloc(4)
  size.writeUInt32LE(words.length)
  return Buffer.concat([size, deflateSync(words, { level: 9 })])
}
