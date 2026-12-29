// Draws a game's pictures and letters with a canvas, which shares no code with the packer in Blood. The tests
// compare the two. It reads only recipes that the packer accepts, so it checks none.
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { loadCanvas, unpackReport } from "../tools/art/pack.mjs"
import { packCells } from "../tools/export/resolver.mjs"

const require = createRequire(new URL("../tools/art/package.json", import.meta.url))

function load({ home, width, height, audio }) {
  const assets = join(home, "assets"), path = join(assets, "pack.json")
  const { backdrops = [], sprites = [], fonts = [], sounds = [] } = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
  const at = name => join(assets, name)
  return { width, height, rate: audio?.rate, backdrops: backdrops.map(at), sounds: sounds.map(at), fonts,
    sprites: sprites.map(({ file, ...entry }) => ({ scaled: [entry.width, entry.height], smooth: false, ...entry, path: at(file) })) }
}

// Accept only a plain 44-byte header followed by up to two seconds of mono
// 16-bit PCM. Files with extra chunks need to be exported again.
export function wavSamples(wav, rate) {
  const size = wav.length - 44
  if (size < 2 || size > 2 * rate * 2 || size % 2) throw Error("Expected up to two seconds of 16-bit WAV audio")
  const header = Buffer.from("RIFF....WAVEfmt ....................data....", "latin1")
  header.writeUInt32LE(size + 36, 4)
  header.writeUInt32LE(16, 16) // format chunk length
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // channels
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28) // bytes per second
  header.writeUInt16LE(2, 32) // bytes per sample
  header.writeUInt16LE(16, 34) // bits per sample
  header.writeUInt32LE(size, 40)
  if (!header.equals(wav.subarray(0, 44))) throw Error(`Expected a plain mono 16-bit PCM WAV at ${rate} Hz`)
  return wav.subarray(44)
}

// Sprites use the same four-bit channels as the renderer, predicted before
// premultiplication for better compression.
function frames({ createCanvas }, sheet, { width, height, count = sheet.width / width * sheet.height / height, scaled: [w, h], smooth, diamond }) {
  const columns = sheet.width / width
  const c = createCanvas(w, h).getContext("2d")
  c.imageSmoothingEnabled = smooth
  c.imageSmoothingQuality = "high"
  return Array.from({ length: count }, (_, n) => {
    c.clearRect(0, 0, w, h)
    c.drawImage(sheet, n % columns * width, Math.floor(n / columns) * height, width, height, 0, 0, w, h)
    const rgba = Uint8Array.from(c.getImageData(0, 0, w, h).data, x => Math.round(x / 17))
    if (diamond?.frame === n) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (Math.abs(x - (w - 1) / 2) + Math.abs(y - (h - 1) / 2) > diamond.radius) rgba[(y * w + x) * 4 + 3] = 0
      }
    }
    const tile = trim({ width: w, height: h, rgba })
    return { ...tile, stored: storedWords(tile) }
  })
}

// Sprites are centered on the same point facing left or right. Removing
// matching transparent margins keeps both origins and every texel exact.
function trim(sprite) {
  const { width, height, rgba } = sprite
  let left = width, top = height
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!rgba[4 * (y * width + x) + 3]) continue
    left = Math.min(left, x, width - 1 - x)
    top = Math.min(top, y, height - 1 - y)
  }
  if (!(left || top)) return sprite
  const w = width - left * 2, h = height - top * 2
  const pixels = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const from = 4 * ((y + top) * width + left)
    pixels.set(rgba.subarray(from, from + w * 4), y * w * 4)
  }
  return { width: w, height: h, rgba: pixels }
}

// The player keeps one header word per row, then only the texels between
// the row's first and last visible ones. A header has 16 bits for the start.
function storedWords({ width, height, rgba }) {
  let words = height
  for (let y = 0; y < height; y++) {
    const visible = x => rgba[4 * (y * width + x) + 3]
    let left = 0, right = width
    while (left < width && !visible(left)) left++
    while (right > left && !visible(right - 1)) right--
    words += right - left
  }
  return words
}

function register({ GlobalFonts }, family) {
  const font = family + "-latin-700-normal.woff2"
  const path = require.resolve(`@fontsource/${family}/files/${font}`)
  if (!GlobalFonts.registerFromPath(path, family)) throw Error("Cannot load " + font)
}

// Letters need only coverage, at four bits per texel.
function letters({ createCanvas }, { family, size }) {
  const style = `700 ${size}px "${family}"`
  const ruler = createCanvas(1, 1).getContext("2d")
  ruler.font = style
  const ascent = ruler.measureText("M").actualBoundingBoxAscent
  const height = Math.ceil(size * 1.45)
  return Array.from({ length: 95 }, (_, i) => {
    const letter = String.fromCharCode(32 + i)
    const advance = Math.ceil(ruler.measureText(letter).width)
    const width = advance + 4
    const c = createCanvas(width, height).getContext("2d")
    c.font = style
    c.textBaseline = "alphabetic"
    c.fillStyle = "#fff"
    c.fillText(letter, 2, Math.round((height + ascent) / 2))
    const { data } = c.getImageData(0, 0, width, height)
    const mask = Buffer.alloc(Math.ceil(width * height / 2))
    for (let k = 0; k < width * height; ++k) mask[k >> 1] |= Math.round(data[4 * k + 3] / 17) << (k % 2 * 4)
    return { width, height, advance, mask }
  })
}

/** The trimmed sprites and glyph masks, as readPictureCells gives them. */
export async function canvasCells(project) {
  const { sprites, fonts } = load(project)
  if (!sprites.length && !fonts.length) return { tiles: [], type: [] }
  const canvas = loadCanvas(), sheets = new Map()
  for (const { path } of sprites) if (!sheets.has(path)) sheets.set(path, await canvas.loadImage(path))
  for (const family of new Set(fonts.map(font => font.family))) register(canvas, family)
  return { tiles: sprites.flatMap(entry => frames(canvas, sheets.get(entry.path), entry)), type: fonts.flatMap(font => letters(canvas, font)) }
}

/** The finished game.rpk with cells from the canvas. */
export async function packCanvas(project) {
  const { width, height, rate, backdrops, sounds } = load(project), { tiles, type } = await canvasCells(project)
  const parts = []
  const words = (...values) => {
    const bytes = Buffer.alloc(values.length * 4)
    values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
    parts.push(bytes)
  }
  const blob = bytes => { words(bytes.length); parts.push(bytes) }
  words(width, height, backdrops.length, tiles.length, type.length, sounds.length)
  for (const path of backdrops) blob(readFileSync(path))
  for (const tile of tiles) { words(tile.width, tile.height, tile.stored); blob(tile.rgba) }
  for (const letter of type) {
    words(letter.width, letter.height, letter.advance)
    blob(letter.mask)
  }
  for (const path of sounds) blob(wavSamples(readFileSync(path), rate))
  return unpackReport(packCells(Buffer.concat(parts)))
}
