// Builds a one-button sprite game for the low memory player: a module that can never leave its two
// pages of memory, and an atlas of palette indices that is ready to upload.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { crc32, inflateSync } from "node:zlib"
import { finishBundle, smoke } from "./project.mjs"

const [WIDTH, HEIGHT, COLORS] = [512, 256, 256]
const STRIDE = WIDTH * 4
const PALETTE_BYTES = COLORS * 4
const MAX_PNG_BYTES = 16 << 20
const MAX_MODULE_BYTES = 16384
const MEMORY_BYTES = 2 * 65536
const linker = fileURLToPath(new URL("light-link", import.meta.url))
const bad = (problem, cause) => Error(`atlas.png ${problem}`, { cause })

/**
 * Converts a 512×256 RGBA PNG to 256 BGRA colors followed by one index per pixel, row by row.
 * Colors keep their straight alpha and the order they first appear in. Unused ones are zero.
 */
export function packAtlas(png) {
  const pixels = unfilter(inflate(imageData(png)))
  const atlas = Buffer.alloc(PALETTE_BYTES + WIDTH * HEIGHT)
  const colors = new Map()
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const rgba = pixels.readUInt32BE(i * 4)
    let index = colors.get(rgba)
    if (index === undefined) {
      index = colors.size
      if (index === COLORS) throw bad(`has more than ${COLORS} colors, counting each alpha value. Reduce its palette.`)
      colors.set(rgba, index)
      atlas.writeUInt32LE((rgba << 24 | rgba >>> 8) >>> 0, index * 4)
    }
    atlas[PALETTE_BYTES + i] = index
  }
  return atlas
}

function* chunks(png) {
  if (png.length > MAX_PNG_BYTES) throw bad("is over 16 MiB")
  if (png.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n") throw bad("is not a PNG")
  for (let at = 8; at < png.length;) {
    const size = at + 12 <= png.length ? png.readUInt32BE(at) : Infinity
    const end = at + 12 + size
    if (end > png.length) throw bad("is cut short. Save it again.")
    const type = png.toString("latin1", at + 4, at + 8)
    if (crc32(png.subarray(at + 4, end - 4)) !== png.readUInt32BE(end - 4)) {
      throw bad(`has a damaged ${JSON.stringify(type)} chunk at byte ${at}. Save it again.`)
    }
    yield { type, body: png.subarray(at + 8, end - 4) }
    at = end
  }
}

/** Checks the layout of the file and returns its compressed pixels. */
function imageData(png) {
  const parts = []
  let last
  for (const { type, body } of chunks(png)) {
    if (last === "IEND") throw bad("has data after its end")
    if ((last === undefined) !== (type === "IHDR")) throw bad("must begin with its only IHDR chunk")
    if (type === "IHDR") checkHeader(body)
    else if (type === "IDAT") {
      if (parts.length && last !== "IDAT") throw bad("has other chunks between its IDAT chunks")
      parts.push(body)
    } else if (type === "IEND") {
      if (body.length) throw bad("has an IEND chunk that is not empty")
    } else if (type !== "PLTE" && !/^[a-z]/.test(type)) { // for RGBA, PLTE is only a hint
      throw bad(`needs the unknown chunk ${JSON.stringify(type)}`)
    }
    last = type
  }
  if (last !== "IEND") throw bad("is cut short. Save it again.")
  if (!parts.length) throw bad("has no pixels")
  return Buffer.concat(parts)
}

function checkHeader(header) {
  if (header.length !== 13) throw bad(`has a ${header.length}-byte IHDR chunk, expected 13`)
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)]
  if (width !== WIDTH || height !== HEIGHT) throw bad(`is ${width}×${height}, expected ${WIDTH}×${HEIGHT}`)
  const [depth, color, compression, filter, interlace] = header.subarray(8)
  if (depth !== 8 || color !== 6) {
    throw bad(`has bit depth ${depth} and color type ${color}. Save it as 8-bit RGBA (color type 6).`)
  }
  if (compression || filter) throw bad(`has compression ${compression} and filter method ${filter}, expected 0`)
  if (interlace) throw bad("is interlaced. Save it without interlacing.")
}

function inflate(data) {
  const size = (STRIDE + 1) * HEIGHT
  let result
  try {
    result = inflateSync(data, { maxOutputLength: size, info: true })
  } catch (error) {
    if (error.code === "ERR_BUFFER_TOO_LARGE") throw bad(`has more than ${size} bytes of pixels`, error)
    throw bad(`has damaged pixels: ${error.message}`, error)
  }
  const { buffer, engine } = result
  if (buffer.length !== size) throw bad(`has ${buffer.length} bytes of pixels, expected ${size}`)
  if (engine.bytesWritten !== data.length) throw bad("has extra data after its pixels")
  return buffer
}

/** Undoes the filter named by the byte in front of each row. */
function unfilter(rows) {
  const pixels = Buffer.alloc(STRIDE * HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    const from = y * (STRIDE + 1)
    const filter = rows[from]
    if (filter > 4) throw bad(`has unknown filter ${filter} in row ${y}`)
    for (let x = 0; x < STRIDE; x++) {
      const at = y * STRIDE + x
      const left = x < 4 ? 0 : pixels[at - 4]
      const up = y === 0 ? 0 : pixels[at - STRIDE]
      const corner = x < 4 || y === 0 ? 0 : pixels[at - STRIDE - 4]
      pixels[at] = rows[from + 1 + x] + predict(filter, left, up, corner)
    }
  }
  return pixels
}

function predict(filter, left, up, corner) {
  switch (filter) {
    case 0: return 0
    case 1: return left
    case 2: return up
    case 3: return (left + up) >> 1
  }
  const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
  return a <= b && a <= c ? left : b <= c ? up : corner
}

/** Throws unless the module is small, imports nothing and is confined to exactly two pages of memory. */
export function checkLightModule(wasm) {
  if (wasm.length > MAX_MODULE_BYTES) {
    throw Error(`game.wasm is ${wasm.length} bytes. The light player accepts at most ${MAX_MODULE_BYTES}.`)
  }
  const module = new WebAssembly.Module(wasm)
  if (WebAssembly.Module.imports(module).length) throw Error("game.wasm must not import anything")
  const { memory } = new WebAssembly.Instance(module).exports
  if (!(memory instanceof WebAssembly.Memory)) throw Error("game.wasm must export its memory")
  if (memory.buffer.byteLength !== MEMORY_BYTES) {
    throw Error(`game.wasm starts with ${memory.buffer.byteLength} bytes of memory, expected ${MEMORY_BYTES}`)
  }
  try {
    memory.grow(1)
  } catch (error) {
    if (error instanceof RangeError) return
    throw error
  }
  throw Error(`game.wasm can grow its memory past ${MEMORY_BYTES} bytes. Link it with tools/export/light-link.`)
}

/** Like buildGame, for the light player. The bundle must be a new or empty folder. */
export function buildLight(project, bundle, run) {
  const { name, title, home, arcade, sprites } = project
  if (!arcade || !sprites) throw Error(`The light player needs a one-button sprite game, and ${title} is not one`)
  const art = join(home, "assets")
  const atlas = packAtlas(readFileSync(join(art, "atlas.png")))
  const game = join(bundle, "game")
  if (!mkdirSync(game, { recursive: true })) throw Error(`${game} already exists. Build into an empty folder.`)
  const module = join(game, "game.wasm")
  const env = { BLOOD_CPU: "-mno-simd128", BLOOD_WASM_LD: linker }
  if (process.env.BLOOD_WASM_LD) env.REND_LIGHT_LD = process.env.BLOOD_WASM_LD
  run("./tools/build-wasm", [name + ".frame", module], { env })
  const wasm = readFileSync(module)
  checkLightModule(wasm)
  smoke(wasm, sprites)
  writeFileSync(join(game, "atlas.r8"), atlas)
  return finishBundle(project, bundle, { "game.wasm": wasm, "atlas.r8": atlas })
}
