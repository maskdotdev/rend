// Packs a game's assets into the one contiguous block that every Rend pixel
// player reads. The game supplies assets/pack.json and the files it lists:
//
//   backdrops  up to six full-screen .mrl plates. Make them with plate.mjs.
//   sprites    .webp or .png sheets in rows of equal frames. "count" leaves out
//              blank frames at the end, "scaled" resizes every frame and
//              "diamond" cuts one frame to a radius in output pixels. Texels
//              stay exact unless "smooth" is true, which suits painted art and
//              softens it slightly even at its original size.
//   fonts      a family from this folder's package.json and a pixel size
//   sounds     up to twelve plain mono 16-bit .wav clips
//
// All four are optional. The game finds each item by its position: backdrops
// and sounds in their own lists, then every sprite frame followed by the
// characters 32 to 126 of each font.
//
// A game with its own art format lists "prepared" instead of these four:
//
//   from       a folder under examples/ whose art.mjs exports packArt(out, options). It
//              writes files to that folder and returns every path it read.
//              options.renderer names the presenter being built.
//   art        the .rpk file it writes. A length in bytes or words, then one
//              zlib stream, which the game receives unchanged.
//   icon       an optional .icns file it writes, used when export.json has "icon"
//   cues       optional number of clips in the standard Rend sound table
//
// prepare.mjs runs that module in its own process, and build.mjs keeps the
// files in .rend/art until the module or anything it read changes.
//
// The block is a run of 32-bit words. All offsets are absolute.
//   0..3    magic, length, version, and a flag the player sets
//   4..15   offset and length of each backdrop
//   16..18  sprite stream offset, its length, and the length of the rows it expands into.
//           Both start at the same offset, and the longer one sets the size of the area.
//   24..47  offset and sample count of each sound
//   48..59  code width of each sound, or 0 for PCM
//   64..    offset, width, height and advance of each image
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { extname, isAbsolute, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { decodeCue, encodeCue } from "../lib/cue.mjs"
import { packPlate } from "../lib/plates.mjs"
import { packTiles } from "../lib/tiles.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const here = fileURLToPath(new URL("./", import.meta.url))
const require = createRequire(new URL("./package.json", import.meta.url))
const tools = ["art/pack.mjs", "art/package.json", "art/package-lock.json",
  "lib/cue.mjs", "lib/plates.mjs", "lib/rans.mjs", "lib/tiles.mjs"].map(name => join(root, "tools", name))

const MAGIC = 0x31544652, VERSION = 6
const PLATES = 4, SPRITES = 16, SOUNDS = 24, WIDTHS = 48, IMAGES = 64
const MAX_PLATES = 6, MAX_SOUNDS = 12, MAX_SIDE = 256, MAX_BYTES = 6 * 1024 * 1024

function check(ok, where, why) {
  if (!ok) throw Error(where + " " + why)
}

function whole(value, where, min, max) {
  check(Number.isInteger(value) && value >= min && value <= max, where, `must be a whole number from ${min} to ${max}`)
}

function object(value, where, required, optional = []) {
  check(value && typeof value === "object" && !Array.isArray(value), where, "must be an object")
  for (const key of required) check(Object.hasOwn(value, key), where, `needs "${key}"`)
  for (const key of Object.keys(value)) {
    check(required.includes(key) || optional.includes(key), where, `has an unknown field "${key}"`)
  }
}

function named(name, where, types) {
  check(typeof name === "string" && name, where, "must be a file name")
  check(!isAbsolute(name) && !name.split(/[\\/]/).includes(".."), where, `must stay inside assets: ${name}`)
  check(types.includes(extname(name)), where, `must be a ${types.join(" or ")} file: ${name}`)
}

// Links may point anywhere, so check where a file really is as well as its name.
function locate(assets, name, where, types) {
  named(name, where, types)
  const path = join(assets, name)
  let real
  try { real = realpathSync(path) }
  catch (error) { throw Error(`${where} cannot be found: ${path}`, { cause: error }) }
  check(real.startsWith(realpathSync(assets) + sep), where, `must stay inside assets: ${name}`)
  check(statSync(real).isFile(), where, `is not a file: ${path}`)
  return path
}

// A game without an assets folder has an empty recipe. Nothing here runs or
// opens what the recipe names.
function readRecipe(home) {
  check(typeof home === "string" && home, "project.home", "must be the game's folder")
  const folder = resolve(root, home), assets = join(folder, "assets"), path = join(assets, "pack.json")
  check(existsSync(folder), "project.home", "cannot be found: " + folder)
  let recipe = {}
  if (existsSync(assets)) {
    check(existsSync(path), path, "is missing. Use {} for a game without packed assets.")
    locate(assets, "pack.json", path, [".json"])
    try { recipe = JSON.parse(readFileSync(path, "utf8")) }
    catch (error) { throw Error(`${path} is not valid JSON: ${error.message}`, { cause: error }) }
  }
  const prepared = recipe?.prepared, where = path + ": prepared"
  object(recipe, path, [], prepared === undefined ? ["backdrops", "sprites", "fonts", "sounds"] : ["prepared"])
  if (prepared !== undefined) {
    object(prepared, where, ["from", "art"], ["icon", "cues"])
    if (prepared.cues !== undefined) whole(prepared.cues, where + ".cues", 1, MAX_SOUNDS)
    check(typeof prepared.from === "string" && /^[a-z][a-z0-9_]{0,47}$/.test(prepared.from), where + ".from",
      "must be the name of a folder under examples/")
    output(prepared.art, where + ".art", ".rpk")
    if (prepared.icon !== undefined) output(prepared.icon, where + ".icon", ".icns")
  }
  return { assets, path, recipe }
}

function output(name, where, type) {
  check(typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*\.[a-z]+$/.test(name) && extname(name) === type, where,
    `must be a plain ${type} file name`)
}

/** The checked "prepared" entry of a game's recipe, or null. */
export const preparation = home => readRecipe(home).recipe.prepared ?? null

function readList({ path, recipe }, key, max, read) {
  const entries = Object.hasOwn(recipe, key) ? recipe[key] : []
  check(Array.isArray(entries), `${path}: ${key}`, "must be a list")
  check(entries.length <= max, `${path}: ${key}`, `has ${entries.length} entries. The limit is ${max}.`)
  return entries.map((entry, i) => read(entry, `${path}: ${key}[${i}]`))
}

// Where the player finds a game's sounds. This reads only pack.json, so the
// clips it names need not exist yet.
export function soundLayout(home) {
  const source = readRecipe(home)
  if (source.recipe.prepared?.cues) return { count: source.recipe.prepared.cues, table: SOUNDS }
  const sounds = readList(source, "sounds", MAX_SOUNDS, (name, where) => named(name, where, [".wav"]))
  return { count: sounds.length, table: SOUNDS }
}

// Check the whole recipe before installing or decoding anything.
function load({ home, width, height, audio } = {}) {
  const source = readRecipe(home), { assets, path } = source
  whole(width, "project.width", 1, 4096)
  whole(height, "project.height", 1, 4096)
  const result = { path, width, height, rate: 0, files: [] }
  if (existsSync(path)) result.files.push(path)

  function list(key, max, read) {
    result[key] = readList(source, key, max, read)
  }
  function file(name, where, ...types) {
    const source = locate(assets, name, where, types)
    result.files.push(source)
    return source
  }
  list("backdrops", MAX_PLATES, (name, where) => file(name, where, ".mrl"))
  list("sprites", Infinity, (entry, where) => {
    object(entry, where, ["file", "width", "height"], ["count", "scaled", "smooth", "diamond"])
    const { width, height, count, scaled = [width, height], smooth = false, diamond } = entry
    whole(width, where + ".width", 1, 4096)
    whole(height, where + ".height", 1, 4096)
    if (count !== undefined) whole(count, where + ".count", 1, 65535)
    check(Array.isArray(scaled) && scaled.length === 2, where + ".scaled", "must be [width, height]")
    for (const side of scaled) whole(side, where + ".scaled", 1, 4096)
    check(typeof smooth === "boolean", where + ".smooth", "must be true or false")
    if (diamond !== undefined) {
      object(diamond, where + ".diamond", ["frame", "radius"])
      whole(diamond.frame, where + ".diamond.frame", 0, 65534)
      whole(diamond.radius, where + ".diamond.radius", 1, 8192)
    }
    return { where, path: file(entry.file, where + ".file", ".webp", ".png"), width, height, count, scaled, smooth, diamond }
  })
  const installed = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).devDependencies
  list("fonts", Infinity, (entry, where) => {
    object(entry, where, ["family", "size"])
    const { family, size } = entry
    check(typeof family === "string" && Object.hasOwn(installed, "@fontsource/" + family), where + ".family",
      `is not a font in tools/art/package.json: ${family}`)
    whole(size, where + ".size", 4, 128)
    return { where, family, size }
  })
  list("sounds", MAX_SOUNDS, (name, where) => file(name, where, ".wav"))

  // The host plays a fixed number of sounds, so the list has to match it.
  const sounds = source.recipe.prepared?.cues ?? result.sounds.length
  check(sounds === (audio?.count ?? 0), `${path}: sounds`, `has ${sounds} entries but project.audio.count is ${audio?.count}`)
  if (sounds) {
    check(audio.table === SOUNDS, "project.audio.table", `must be ${SOUNDS} for version ${VERSION} art`)
    whole(audio.rate, "project.audio.rate", 8000, 48000)
    result.rate = audio.rate
  }
  return result
}

// Every file that can change the packed bytes. The lockfile covers fonts and the canvas.
// `prepared` is the file made for a recipe that asks for one.
export function artInputs(project, prepared) {
  return [...new Set([...tools, ...load(project).files, ...(prepared ? [prepared] : [])])]
}

// Games without sprites or letters never need the canvas library.
export function loadCanvas() {
  if (!existsSync(join(here, "node_modules/@napi-rs/canvas"))) {
    execFileSync("npm", ["ci", "--prefix", "tools/art", "--no-fund", "--no-audit"],
      { cwd: root, stdio: ["ignore", 2, 2] })
  }
  return require("@napi-rs/canvas")
}

async function reading(path, read) {
  try { return await read(path) }
  catch (error) { throw Error(`Cannot read ${path}: ${error.message}`, { cause: error }) }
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

// Keep the original PCM whenever the predictor misses a sharp transient.
// Test every clip against the actual 16-bit signal before including it.
function soundBlock(pcm) {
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
    if (peak < 1000 && noise * 1585 <= energy) return { stream, width }
  }
  return { stream: pcm, width: 0 }
}

function sized(image, where) {
  check(image.width <= MAX_SIDE && image.height <= MAX_SIDE, where,
    `makes a ${image.width} × ${image.height} image. The limit is ${MAX_SIDE} × ${MAX_SIDE}.`)
  return image
}

// Sprites use the same four-bit channels as the renderer, predicted before
// premultiplication for better compression.
function frames({ createCanvas }, sheet, { where, path, width, height, count, scaled: [w, h], smooth, diamond }) {
  const columns = sheet.width / width, rows = sheet.height / height
  check(Number.isInteger(columns) && Number.isInteger(rows), where,
    `has ${width} × ${height} frames, which do not divide the ${sheet.width} × ${sheet.height} sheet ${path}`)
  const total = count ?? columns * rows
  check(total <= columns * rows, where + ".count", `is ${total} but the sheet has ${columns * rows} frames`)
  check(!diamond || diamond.frame < total, where + ".diamond.frame", `must be below ${total}`)
  const c = createCanvas(w, h).getContext("2d")
  c.imageSmoothingEnabled = smooth
  c.imageSmoothingQuality = "high"
  return Array.from({ length: total }, (_, n) => {
    c.clearRect(0, 0, w, h)
    c.drawImage(sheet, n % columns * width, Math.floor(n / columns) * height, width, height, 0, 0, w, h)
    const rgba = Uint8Array.from(c.getImageData(0, 0, w, h).data, x => Math.round(x / 17))
    if (diamond?.frame === n) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (Math.abs(x - (w - 1) / 2) + Math.abs(y - (h - 1) / 2) > diamond.radius) rgba[(y * w + x) * 4 + 3] = 0
      }
    }
    const name = `${where} frame ${n}`
    const tile = sized(trim({ width: w, height: h, rgba }, name), where)
    return { ...tile, stored: storedWords(tile, name) }
  })
}

// Sprites are centered on the same point facing left or right. Removing
// matching transparent margins keeps both origins and every texel exact.
function trim(sprite, where) {
  const { width, height, rgba } = sprite
  let left = width, top = height
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!rgba[4 * (y * width + x) + 3]) continue
    left = Math.min(left, x, width - 1 - x)
    top = Math.min(top, y, height - 1 - y)
  }
  check(left < width, where, "is empty")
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
function storedWords({ width, height, rgba }, where) {
  let words = height
  for (let y = 0; y < height; y++) {
    const visible = x => rgba[4 * (y * width + x) + 3]
    let left = 0, right = width
    while (left < width && !visible(left)) left++
    while (right > left && !visible(right - 1)) right--
    words += right - left
  }
  check(words <= 65535, where, `needs ${words} words for its rows. The limit is 65535. Make it smaller with "scaled".`)
  return words
}

function register({ GlobalFonts }, family) {
  const font = family + "-latin-700-normal.woff2"
  const path = require.resolve(`@fontsource/${family}/files/${font}`)
  if (!GlobalFonts.registerFromPath(path, family)) throw Error("Cannot load " + font)
}

// Letters need only coverage, at four bits per texel.
function letters({ createCanvas }, { where, family, size }) {
  const style = `700 ${size}px "${family}"`
  const ruler = createCanvas(1, 1).getContext("2d")
  ruler.font = style
  const ascent = ruler.measureText("M").actualBoundingBoxAscent
  const height = Math.ceil(size * 1.45)
  return Array.from({ length: 95 }, (_, i) => {
    const letter = String.fromCharCode(32 + i)
    const advance = Math.ceil(ruler.measureText(letter).width)
    const { width } = sized({ width: advance + 4, height }, where)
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

// The game receives the stream as it was compressed. Only the length in front becomes a count of bytes.
function repack(path) {
  const bytes = readFileSync(path)
  const { buffer: raw, engine } = inflateSync(bytes.subarray(4), { info: true, maxOutputLength: MAX_BYTES })
  const length = bytes.readUInt32LE(0)
  if (!raw.length || raw.length % 4 || ![raw.length, raw.length / 4].includes(length)) throw Error("its length is wrong")
  if (engine.bytesWritten !== bytes.length - 4) throw Error("it has data after the art")
  bytes.writeUInt32LE(raw.length)
  return { bytes, report: { prepared: { bytes: raw.length, compressed: bytes.length - 4 } } }
}

// Presentation adapters can use the same trimmed sprites and glyph masks
// before packing, without decoding the pixel stream a second time.
export function pictureCells(project) {
  const { sprites, fonts } = load(project)
  return cells(sprites, fonts)
}

async function cells(sprites, fonts) {
  const canvas = sprites.length || fonts.length ? loadCanvas() : null
  const sheets = new Map()
  for (const { path } of sprites) if (!sheets.has(path)) sheets.set(path, await reading(path, canvas.loadImage))
  const tiles = sprites.flatMap(entry => frames(canvas, sheets.get(entry.path), entry))
  for (const family of new Set(fonts.map(font => font.family))) register(canvas, family)
  const type = fonts.flatMap(font => letters(canvas, font))
  return { tiles, type }
}

export async function pack(project, prepared) {
  const { path: recipe, width, height, rate, backdrops, sprites, fonts, sounds } = load(project)
  if (preparation(project.home)) {
    check(prepared, recipe, "needs its prepared art")
    return reading(prepared, repack)
  }
  const { tiles, type } = await cells(sprites, fonts)

  const words = new Uint32Array(IMAGES + 4 * (tiles.length + type.length))
  words[0] = MAGIC
  words[2] = VERSION
  const parts = [Buffer.from(words.buffer)]
  let next = words.length, image = IMAGES
  function push(data) {
    const offset = next, pad = -data.length & 3
    parts.push(data)
    if (pad) parts.push(Buffer.alloc(pad))
    next += (data.length + pad) / 4
    return offset
  }
  function add(offset, { width, height, advance = 0 }) {
    words.set([offset, width, height, advance], image)
    image += 4
  }
  // Smaller deflate blocks adapt to the different distributions of the
  // entropy-coded plates, sprites, type masks and sound samples.
  const compress = bytes => deflateSync(bytes, { level: 9, memLevel: 6 })
  const report = {}
  let part = 1
  function measured(name) {
    const bytes = Buffer.concat(parts.slice(part))
    report[name] = { bytes: bytes.length, compressed: bytes.length && compress(bytes).length }
    part = parts.length
  }

  for (const [i, path] of backdrops.entries()) {
    const bytes = await reading(path, () => packPlate(inflateSync(readFileSync(path)), width, height))
    words.set([push(bytes), bytes.length / 4], PLATES + i * 2)
  }
  measured("rooms")

  let decoded = 0, stored = 0
  for (const tile of tiles) {
    add(next + stored, tile)
    decoded += tile.width * tile.height
    stored += tile.stored
  }
  if (decoded > width * height) {
    throw Error(`${recipe}: sprites have ${decoded} texels. The player's ${width} × ${height} scratch frame holds ` +
      `${width * height}. Use fewer or smaller sprites.`)
  }
  const stream = tiles.length ? packTiles(tiles) : Buffer.alloc(0)
  // The player expands the entropy-coded stream in its scratch frame, then
  // writes the trimmed rows over this region once. The code tables alone take
  // 772 bytes, so the stream of a tiny sprite is longer than its rows. Deflate
  // represents the empty tail at ~1 byte per KiB.
  words.set([next, stream.length / 4, stored], SPRITES)
  push(stream)
  push(Buffer.alloc(Math.max(0, stored * 4 - stream.length)))
  measured("fightersAndItems")

  for (const letter of type) add(push(letter.mask), letter)
  measured("type")

  for (const [i, path] of sounds.entries()) {
    const pcm = await reading(path, () => wavSamples(readFileSync(path), rate))
    const { stream, width: bits } = soundBlock(pcm)
    if (bits && Math.ceil(stream.length / 4) > width * height) {
      throw Error(`${path} is too long to unpack in the player's ${width} × ${height} scratch frame.`)
    }
    const region = Buffer.alloc(pcm.length)
    stream.copy(region)
    words.set([push(region), pcm.length / 2], SOUNDS + 2 * i)
    words[WIDTHS + i] = bits
  }
  measured("effects")

  words[1] = next
  const raw = Buffer.concat(parts)
  if (raw.length > MAX_BYTES) {
    throw Error(`${recipe}: assets take ${raw.length} bytes unpacked. The player's limit is ${MAX_BYTES}. Use fewer or smaller ones.`)
  }
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return { bytes: Buffer.concat([size, compress(raw)]), report }
}
