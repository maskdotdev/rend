// Only this build tool needs a canvas library, fonts or the original SFX.
// The installed player reads one contiguous block with word-addressed offsets.
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { deflateSync, inflateSync } from "node:zlib"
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
const imageCount = 64 + 95 * 5
const headerWords = 64 + imageCount * 4

const context = (w, h) => createCanvas(w, h).getContext("2d")
function samples(name, duration) {
  const original = join(sound, name + "-v1.mp3")
  const fade = "afade=t=out:st=" + (duration - .08) + ":d=0.08"
  return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", original,
    "-af", fade, "-t", String(duration), "-ac", "1", "-ar", "22050", "-f", "s16le", "-"])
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

// Quantize the premultiplied edge colors. Keep the whole coverage range
// and discard inconsequential low bits before the final deflate pass.
function tile(image, mask) {
  const pixels = Buffer.from(image.data.buffer)
  for (let i = 0; i < pixels.length; i += 4) {
    const a = Math.round(pixels[i + 3] / 17) * 17
    for (let k = 0; k < 3; k++) pixels[i + k] = mask ? a : Math.round(Math.round(pixels[i + k] / 17) * a / 15)
    pixels[i + 3] = a
  }
  return pixels
}

export async function pack() {
  const words = new Uint32Array(headerWords)
  words[0] = 0x31544652
  words[2] = 1
  const parts = [Buffer.from(words.buffer)]
  let next = headerWords, index = 0
  function push(data) {
    const offset = next, pad = -data.length & 3
    parts.push(data)
    if (pad) parts.push(Buffer.alloc(pad))
    next += (data.length + pad) / 4
    return offset
  }
  function add(image, advance = 0) {
    const offset = push(tile(image, advance !== 0))
    words.set([offset, image.width, image.height, advance], 64 + 4 * index++)
  }
  const report = {}
  let part = 1
  function measured(name) {
    const bytes = Buffer.concat(parts.slice(part))
    report[name] = { bytes: bytes.length, compressed: deflateSync(bytes, { level: 9 }).length }
    part = parts.length
  }

  for (const [id, name] of murals.entries()) {
    const bytes = inflateSync(readFileSync(join(assets, name + ".mrl")))
    words.set([push(bytes), bytes.length / 4], 4 + id * 2)
  }
  measured("rooms")
  const textures = await Promise.all(sheets.map(s => loadImage(join(assets, s.kind + ".webp"))))
  for (let i = 0; i < 5; ++i) sprites(textures[i], sheets[i], add)
  sprites(textures[1], sheets[1], add, [24, 16])
  sprites(textures[5], sheets[5], add)
  sprites(textures[5], sheets[5], add, [30, 30])
  measured("fightersAndItems")
  glyphs(add)
  if (index !== imageCount) throw Error("Missing sprites or letters")
  measured("type")
  for (const [i, cue] of cues.entries()) {
    const pcm = samples(...cue)
    words.set([push(pcm), pcm.length / 2], 24 + 2 * i)
  }
  measured("effects")
  words[1] = next
  const raw = Buffer.concat(parts)
  if (raw.length > 6 * 1024 * 1024) throw Error("Art grew beyond the player limit.")
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return { bytes: Buffer.concat([size, deflateSync(raw, { level: 9 })]), report }
}
