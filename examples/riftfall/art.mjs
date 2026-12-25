// Only this build tool needs a canvas library, fonts or the original SFX.
// The installed player reads one contiguous block with word-addressed offsets.
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { deflateSync, inflateSync } from "node:zlib"
import { packPlate } from "../../tools/lib/plates.mjs"
import { decodeCue, encodeCue } from "../../tools/lib/cue.mjs"
import { packTiles } from "../../tools/lib/tiles.mjs"
import { assets, sheets, murals } from "./layout.mjs"

const require = createRequire(new URL("../fractara/package.json", import.meta.url))
const { createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas")
const source = resolve(process.env.FRACTARA_ROOT || join(homedir(), "code/games/fractara"))
const sound = join(source, "assets/runtime-source/sfx")
const cues = [
  ["sword-swing-a", 0.32], ["hit-a", 0.25], ["dodge-b", 0.36], ["judgement", 0.91],
  ["hurt-a", 0.4], ["wick-glint", 0.26], ["ui-loot-pickup", 0.18], ["fallen", 1.35],
  ["reward-first-victory", 1.8], ["room-door", 0.65], ["contagion", 0.55], ["ui-deny", 0.3],
]
export const recordings = cues.map(([name]) => join(sound, name + "-v1.mp3"))
const imageCount = 64 + 95 * 5
const headerWords = 64 + imageCount * 4

const context = (w, h) => createCanvas(w, h).getContext("2d")
function samples(name, duration) {
  const original = join(sound, name + "-v1.mp3")
  const fade = "afade=t=out:st=" + (duration - .08) + ":d=0.08"
  return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", original,
    "-af", fade, "-t", String(duration), "-ac", "1", "-ar", "22050", "-f", "s16le", "-"])
}

// Keep the original PCM whenever the predictor misses a sharp transient.
// Test every clip against the actual 16-bit signal before including it.
export function soundBlock(pcm) {
  for (const width of [5, 6, 7]) {
    const stream = encodeCue(pcm, width)
    if (stream.length >= pcm.length) break
    const decoded = decodeCue(stream, pcm.length / 2, width)
    let noise = 0, energy = 0, peak = 0
    for (let at = 0; at < pcm.length; at += 2) {
      const x = pcm.readInt16LE(at)
      const error = x - decoded.readInt16LE(at)
      peak = Math.max(peak, Math.abs(error))
      noise += error * error
      energy += x * x
    }
    if (peak < 1000 && noise * 1585 <= energy) return { stream, width, decoded }
  }
  return { stream: pcm, width: 0, decoded: pcm }
}

function glyphs(add) {
  for (const family of ["cinzel", "fira-sans"]) {
    const font = family + "-latin-700-normal.woff2"
    const path = require.resolve("@fontsource/" + family + "/files/" + font)
    if (!GlobalFonts.registerFromPath(path, family)) throw Error("Cannot load " + font)
  }
  for (const [size, face] of [[14, "fira-sans"], [16, "fira-sans"], [19, "cinzel"], [30, "cinzel"], [12, "fira-sans"]]) {
    const sheet = context(64, 52)
    sheet.font = '700 ' + size + 'px "' + face + '"'
    sheet.textBaseline = "alphabetic"
    sheet.fillStyle = "#fff"
    const m = sheet.measureText("M")
    const h = Math.ceil(size * 1.45)
    for (let code = 32; code <= 126; ++code) {
      const letter = String.fromCharCode(code)
      const advance = Math.ceil(sheet.measureText(letter).width)
      sheet.clearRect(0, 0, 64, 52)
      sheet.fillText(letter, 2, Math.round((h + m.actualBoundingBoxAscent) / 2))
      add(sheet.getImageData(0, 0, advance + 4, h), advance)
    }
  }
}

function sprites(pic, spec, add, small) {
  const { w, h, columns, count } = spec
  if (pic.width !== w * columns || pic.height !== h * count / columns) throw Error("Wrong sheet size for " + spec.kind)
  const [vw, vh] = small || [w, h]
  const c = context(vw, vh)
  c.imageSmoothingQuality = "high"
  for (let n = 0; n < count; n++) {
    c.clearRect(0, 0, vw, vh)
    c.drawImage(pic, n % columns * w, Math.floor(n / columns) * h, w, h, 0, 0, vw, vh)
    add(c.getImageData(0, 0, vw, vh))
  }
}

// Glyphs need only coverage. Sprites use the same four-bit channels as
// the renderer, predicted before premultiplication for better compression.
function mask({ width, height, data }) {
  const bytes = Buffer.alloc(Math.ceil(width * height / 2))
  for (let i = 0; i < width * height; ++i) bytes[i >> 1] |= Math.round(data[4 * i + 3] / 17) << (i % 2 * 4)
  return bytes
}

function tile({ width, height, data }) {
  const rgba = Uint8Array.from(data, x => Math.round(x / 17))
  return { width, height, rgba }
}

// Sprites are centered on the same point facing left or right. Removing
// matching transparent margins keeps both origins and every texel exact.
function trim(sprite) {
  const { width, height, rgba } = sprite
  let left = width >> 1, top = height >> 1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!rgba[4 * (y * width + x) + 3]) continue
    left = Math.min(left, x, width - 1 - x)
    top = Math.min(top, y, height - 1 - y)
  }
  const w = width - left * 2, h = height - top * 2
  if (!w || !h) throw Error("Empty sprite")
  if (!(left || top)) return sprite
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
  if (words > 65535) throw Error("Sprite is too large for its row headers.")
  return words
}

export async function pack() {
  const words = new Uint32Array(headerWords)
  words[0] = 0x31544652
  words[2] = 6
  const parts = [Buffer.from(words.buffer)]
  let next = headerWords, index = 0
  function push(data) {
    const offset = next, pad = -data.length & 3
    parts.push(data)
    if (pad) parts.push(Buffer.alloc(pad))
    next += (data.length + pad) / 4
    return offset
  }
  const tiles = []
  let decoded = 0, stored = 0
  function add(image, advance = 0) {
    const offset = advance ? push(mask(image)) : next + stored
    if (!advance) {
      const sprite = tile(image)
      // Clip the portrait to its diamond once, outside the frame loop.
      if (index === 44) {
        for (let y = 0; y < 56; y++) for (let x = 0; x < 56; x++) {
          if (Math.abs(x - 27.5) + Math.abs(y - 27.5) > 35) sprite.rgba[(y * 56 + x) * 4 + 3] = 0
        }
      }
      image = trim(sprite)
      tiles.push(image)
      decoded += image.width * image.height
      stored += storedWords(image)
    }
    words.set([offset, image.width, image.height, advance], 64 + 4 * index++)
  }
  // Smaller deflate blocks adapt to the different distributions of the
  // entropy-coded plates, sprites, type masks and sound samples.
  const compress = bytes => deflateSync(bytes, { level: 9, memLevel: 6 })
  const report = {}
  let part = 1
  function measured(name) {
    const bytes = Buffer.concat(parts.slice(part))
    report[name] = { bytes: bytes.length, compressed: compress(bytes).length }
    part = parts.length
  }

  for (const [id, name] of murals.entries()) {
    const bytes = packPlate(inflateSync(readFileSync(join(assets, name + ".mrl"))), 960, 540)
    words.set([push(bytes), bytes.length / 4], 4 + id * 2)
  }
  measured("rooms")
  const textures = await Promise.all(sheets.map(s => loadImage(join(assets, s.kind + ".webp"))))
  for (let i = 0; i < 5; ++i) sprites(textures[i], sheets[i], add)
  sprites(textures[1], sheets[1], add, [24, 16])
  sprites(textures[5], sheets[5], add)
  sprites(textures[5], sheets[5], add, [30, 30])
  const stream = packTiles(tiles)
  if (decoded > 960 * 540) throw Error("Sprites grew beyond the player's scratch frame.")
  if (stream.length > stored * 4) throw Error("Tile data grew beyond its final area.")
  // The player expands the entropy-coded stream in its scratch frame, then
  // writes the trimmed rows over this region once. Deflate represents the
  // empty tail at ~1 byte per KiB.
  words.set([next, stream.length / 4, stored], 16)
  push(stream)
  push(Buffer.alloc(stored * 4 - stream.length))
  measured("fightersAndItems")
  glyphs(add)
  if (index !== imageCount) throw Error("Missing sprites or letters")
  measured("type")
  for (const [i, cue] of cues.entries()) {
    const pcm = samples(...cue)
    const { stream, width } = soundBlock(pcm)
    const region = Buffer.alloc(pcm.length)
    stream.copy(region)
    words.set([push(region), pcm.length / 2], 24 + 2 * i)
    words[48 + i] = width
  }
  measured("effects")
  words[1] = next
  const raw = Buffer.concat(parts)
  if (raw.length > 6 * 1024 * 1024) throw Error("Art grew beyond the player limit.")
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return { bytes: Buffer.concat([size, compress(raw)]), report }
}
