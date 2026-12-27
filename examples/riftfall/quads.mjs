// Build-time only. Both renderers use exactly the same trimmed frames, letter
// advances and sound cues. The GPU build ships a texture and the small table
// needed to address it. It has no copy of the CPU's compressed sprite stream.
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync, inflateSync } from "node:zlib"
import { pictureCells, pack } from "../../tools/art/pack.mjs"
import { palettePng } from "../../tools/art/palette.mjs"

function sprite({ width, height, rgba }) {
  const pixels = Buffer.from(rgba)
  for (let i = 0; i < pixels.length; i += 4) {
    if (!rgba[i + 3]) pixels.writeUInt32LE(0, i)
    else for (let j = 0; j < 4; j++) pixels[i + j] *= 17
  }
  return { width, height, pixels }
}

// Remove clear margins without moving a centered actor, changing a letter's advance,
// or clipping either the outline or the one-texel border read by the filter.
function trim(tile, mode) {
  const { pixels, width: w, height: h } = tile
  let x0 = w, x1 = 0, y0 = h, y1 = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pixels[4 * (y * w + x) + 3]) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1)
    y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1)
  }
  if (!x1) return { width: 1, height: h, pixels: Buffer.alloc(4 * h), advance: tile.advance ?? 0 }
  const actor = mode === "actor" || mode === "standing", padding = actor ? 3 : 1
  const top = mode === "band" || mode === "standing" ? 0 : Math.max(0, Math.min(y0, h - y1) - padding)
  const left = mode === "letter" ? 0 : Math.max(0, (actor ? Math.min(x0, w - x1) : x0) - padding)
  const width = (actor ? w - left : Math.min(w, x1 + padding)) - left, height = h - 2 * top
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const start = ((top + y) * w + left) * 4
    pixels.copy(data, y * width * 4, start, start + width * 4)
  }
  return { width, height, pixels: data, advance: mode === "band" ? left : tile.advance }
}

function letter({ width, height, advance, mask }) {
  const pixels = Buffer.alloc(4 * width * height)
  for (let i = 0; i < width * height; i++) {
    const coverage = mask[i >> 1] >> (i % 2 * 4) & 15
    if (coverage) pixels.writeUInt32BE(0xffffff00 + coverage * 17, 4 * i)
  }
  return trim({ width, height, pixels, advance }, "letter")
}

// The knight's 12 poses. Recolor the fabric once, as in paint.blood.
// The third costume is the translucent echo, tinted before it fades.
function costume(source, kit) {
  const pixels = Buffer.from(source.pixels)
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3]
    if (!a) continue
    if (kit === 3) {
      const light = Math.round(Math.max(r, g, b) * a / 255)
      pixels.set([52 + light * 180 / 255, 18 + light * 170 / 255, 104 + light * 151 / 255], i)
    } else if ((r - g) * a > 15 * 255 && b > g) {
      pixels.set(kit === 1 ? [g, (3 * r + b) / 4, r] : [(r + b) / 2, g, r], i)
    }
  }
  return { ...source, pixels }
}

// Cache the shapes from stages.blood once. Each half of a carpet needs a
// tintable fill, a dark edge and an inlaid thread. Use the same mask on
// both sides of the hall. No wall-sized texture per chamber.
function masks() {
  const cells = []
  function mask(w, h, coverage, band = false) {
    const pixels = Buffer.alloc(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const alpha = Math.round(Math.min(1, coverage(x, y)) * 15)
      if (alpha > 0) pixels.writeUInt32BE(0xffffff00 + alpha * 17, 4 * (y * w + x))
    }
    const tile = { width: w, height: h, pixels }
    cells.push(band ? trim(tile, "band") : tile)
  }
  for (const [width, start, span] of [
    [140, () => 0, y => 67 + Math.floor(y / 5)],
    [20, () => 0, y => 9 + Math.floor(y / 40)],
    [196, y => Math.floor(y / 3), y => 36 + Math.floor(y / 9)],
  ]) {
    // Split the diagonals into eight bands. A thread one pixel wide no longer needs
    // a mostly transparent 196 × 352 rectangle. Its table row stores the left inset.
    for (let top = 0; top < 352; top += 44) for (let layer = 0; layer < 3; layer++) mask(width, 44, (x, row) => {
      const y = top + row, delta = x - start(y) - span(y)
      const on = layer === 0 ? x >= start(y) && delta < 0 : layer === 1 ? delta >= -2 && delta < 2 : delta === 0
      return on ? Math.min(107, y * 5, 351 - y) / 107 : 0
    }, true)
  }
  // Soft shafts of light can use a half-size mask. The center is brighter.
  mask(184, 185, (x, y) => {
    const dx = 2 * x - 80 - (y - 50), w = 28 + 2 * y / 3
    if (Math.abs(dx) > w) return 0
    const strength = 1 + (Math.abs(dx) < w / 2 ? 1.5 : 0) + (dx >= 7 && dx < 7 + w / 4 ? 1 : 0) +
      (Math.abs(dx + .8 * w) < 2 ? 1.5 : 0)
    return strength / 3.5 * (1 - y / 185)
  })
  mask(96, 95, (x, y) => {
    const dx = 2 * x - 24 - (128 - 2 * y) / 3, w = 94 + y / 2
    return dx >= 0 && dx < w ? (dx >= 9 && dx < 9 + w / 4 ? 1 : 5 / 9) * (1 - y / 95) : 0
  })
  mask(64, 1, x => (64 - x) / 64)
  mask(1, 64, (_, y) => (y + 1) / 64)
  return cells
}

// Three reusable fire masks. Sample the two stone veins from embers.blood at
// radius 64. The luminous front expands over the stationary cracks and rim.
function embers() {
  const grit = (x, y) => {
    const a = Math.imul(x, 1597334677) + Math.imul(y, -482951495)
    return Math.imul(a ^ a >>> 15, -2048144777) >>> 24
  }
  const vein = (x, y) => {
    const left = x >> 4, top = y >> 4, u = x & 15, v = y & 15
    const row = j => grit(left, j) * (16 - u) + grit(left + 1, j) * u
    return ((row(top) * (16 - v) + row(top + 1) * v) >> 8) - 128
  }
  const width = 160, height = 100
  const layers = Array.from({ length: 3 }, () => ({ width, height, pixels: Buffer.alloc(width * height * 4) }))
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pos = ((x - 79.5) / 4) ** 2 + ((y - 49.5) / 2.5) ** 2
    const n = vein(x + (y >> 1), y * 2), f = vein(3 * x + 1024 - y, x + 4 * y), z = grit(x, y) - 128
    const rock = n + f / 2 + z / 8
    const seam = Math.max(0, 23 - Math.abs(n + f / 2 + z / 32)) ** 2
    const heat = Math.max(42, 121 + rock)
    const t = Math.max(0, Math.min(1, (86 + 2 * (256 - pos) + .75 * rock) / 256))
    const cover = t * t * (3 - 2 * t)
    const core = cover * (.22 * heat + .17 * seam + .7 * Math.max(0, rock - 63))
    const d = (256 - pos) * 4, crest = Math.max(0, Math.min(d * 2 + 88, 344 - d))
    const rim = crest * crest * Math.max(0, Math.min(226, 134 + n - f + z / 4)) / 65536
    const wave = Math.max(0, 1 - Math.abs(pos - 220 + rock / 2 + f / 4) / 80) * (80 + heat)
    for (const [i, power] of [core * 1.75, rim, wave].entries()) {
      const level = Math.round(Math.min(255, power) / 17)
      if (level) layers[i].pixels.writeUInt32BE(0xffffff00 + 17 * level, 4 * (y * width + x))
    }
  }
  return layers
}

// Place each rectangle at the lowest free position. Only the three fire masks
// have fixed coordinates. The table keeps its original order.
function sheet(cells) {
  const width = 1024, skyline = new Uint16Array(width)
  const fire = embers()
  for (const tile of [...fire, ...[...cells].sort((a, b) => b.height - a.height || b.width - a.width)]) {
    let left = 0, top = Infinity
    for (let x = 0; x + tile.width <= width; ++x) {
      let y = 0
      for (let i = x; i < x + tile.width; ++i) {
        y = Math.max(y, skyline[i])
        if (y >= top) { x = i; break }
      }
      if (y < top) { top = y; left = x }
    }
    tile.x = left
    tile.y = top
    skyline.fill(top + tile.height, left, left + tile.width)
  }
  const height = Math.max(...skyline) + 7 & ~7
  if (height > 2048) throw Error("Riftfall cast exceeds its sheet")
  const data = Buffer.alloc(width * height * 4)
  for (const tile of [...fire, ...cells]) {
    const stride = tile.width * 4
    for (let j = 0; j < tile.height; j++) {
      tile.pixels.copy(data, 4 * ((tile.y + j) * width + tile.x), stride * j, stride * (j + 1))
    }
  }
  return { width, height, data }
}

export async function packCast(project, { sprites, fonts, sounds }) {
  const recipe = join(project.home, "assets/pack.json")
  writeFileSync(recipe, JSON.stringify({ sprites, fonts, sounds }))
  const { tiles, type } = await pictureCells(project)
  if (tiles.length !== 110 || type.length !== 475) throw Error("Unexpected Riftfall cast or fonts")
  // The map and portraits use the height of a standing sprite to set its baseline.
  const cast = tiles.map((tile, i) => trim(sprite(tile), i < 12 ? "actor" : "standing"))
  const cells = [...cast.slice(0, 100), ...type.map(letter), ...cast.slice(100)]
  for (let k = 1; k <= 3; k++) for (const pose of cast.slice(0, 12)) cells.push(costume(pose, k))
  cells.push(...masks())
  const atlas = sheet(cells)
  writeFileSync(join(project.home, "cast.png"), palettePng(atlas.data, atlas.width, atlas.height))

  // Keep Rend's sound table and cue streams. Insert only the geometry and
  // font advances before them. Positions replace the offset of each CPU row.
  writeFileSync(recipe, JSON.stringify({ sounds }))
  const sound = inflateSync((await pack(project)).bytes.subarray(4))
  const table = new Uint32Array(4 * cells.length)
  for (const [i, t] of cells.entries()) table.set([t.x | t.y << 16, t.width, t.height, t.advance ?? 0], i * 4)
  const raw = Buffer.concat([sound.subarray(0, 256), Buffer.from(table.buffer), sound.subarray(256)])
  const header = new Uint32Array(raw.buffer, raw.byteOffset, 64)
  header[1] = raw.length / 4
  header[16] += table.length
  header[19] = 64 + 4 * 575
  header[20] = 0x32714652 // RFq2
  header[21] = cells.length
  header[22] = atlas.width
  header[23] = atlas.height
  for (let i = 0; i < 12; i++) header[24 + i * 2] += table.length
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return Buffer.concat([size, deflateSync(raw, { level: 9 })])
}
