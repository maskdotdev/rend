// A packet presenter travels with a game like any other artwork. Keep the game's own
// atlas and sound table at offset zero. The footer names the four appended blobs by size.
// Never package a source directory or consult a network asset at runtime.
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { encodePng } from "../lib/png.mjs"
import { atlasPages } from "../../platform/web/quads.mjs"
import { source } from "./presentation.mjs"

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)))
const read = file => readFileSync(join(root, file))
const limit = 16 << 20

export function packetFiles({ home, renderer, presentation: p }, prepared) {
  const stage = renderer !== "sprites", shader = "engine/shaders/" + renderer
  const lake = Array.isArray(p.background) ? p.background.map(path => source(home, path)) : p.background && source(home, p.background)
  const files = {
    vertex: p.vertex ? source(home, p.vertex) : shader + ".vert",
    // A game's own shader replaces the one for packets and adds a material to the one for quads.
    fragment: [...(p.quads || !p.fragment ? [shader + ".frag"] : []), ...(p.fragment ?? []).map(file => source(home, file))],
    atlas: Array.isArray(p.atlas) ? p.atlas.map(file => source(home, file)) : prepared ?? (p.atlas && source(home, p.atlas)),
    ...(stage && { lake, ...(!p.material && !p.quads && { material: join(home, "assets/material.json") }) }),
  }
  const inputs = Object.values(files).flat().filter(Boolean)
  for (const file of inputs) {
    if (realpathSync(join(root, file)) !== join(root, file)) throw Error(`${file} must be in the repository without links`)
  }
  return { ...files, inputs }
}

/** The parts of a finished game.rpk. */
export function opened(bytes) {
  const block = inflateSync(bytes.subarray(4)), info = block.subarray(-44)
  let at = info.readUInt32LE(4)
  const [vertex, fragment, sprites, lake] = [12, 16, 20, 24].map(size => block.subarray(at, at += info.readUInt32LE(size)))
  const atlas = info.readUInt32LE(8) === 3 ? atlasPages(sprites) : sprites
  return { vertex, fragment, atlas, lake, material: [28, 32, 36, 40].map(at => info.readFloatLE(at)) }
}

const SIZED = "#define REND_SIZED_STAGE 1\n", MATERIAL = "#define REND_MATERIAL 1\n", NEXT = "#line 4\n"

/** Takes the text of a packed shader apart into { file, text }, so that an error can name the file and its line. */
export function shaderParts(text, files) {
  const first = [SIZED, MATERIAL].find(line => text.startsWith(line)) ?? ""
  const rest = text.slice(first.length).split(NEXT)
  if (first === MATERIAL) rest.shift()
  return [...(first ? [{ file: "tools/pixels/packet-art.mjs", text: first }] : []), ...rest.map((text, i) => ({ file: files[i], text }))]
}

// GLSL ES 3 needs a literal sampler at each read. Expand the marked lines of the two shared shaders
// for just the pages, clips and outlines in this game. CLIPS, OUTLINES and PAGES are lines for all of them, PAGE one for
// each page and PICK the one to run.
export function quadShader(text, pages, clips = false, outlines = true) {
  return text.replace(/^( *)\/\/ @(PAGES?|PICK|CLIPS|OUTLINES)@ (.*)\n/gm, (_, indent, which, line) => {
    if (which === "CLIPS" || which === "OUTLINES") return (which === "CLIPS" ? clips : outlines) ? indent + line + "\n" : ""
    if (pages <= 1) return ""
    if (which === "PAGES") return indent + line + "\n"
    const own = n => line.replaceAll("@N@", String(n)) + "\n"
    if (which === "PAGE") return Array.from({ length: pages - 1 }, (_, i) => indent + own(i + 1)).join("")
    // An outline reads nine times for a pixel, so each comparison leaves out half of the pages.
    const pick = (first, last, indent) => {
      if (first === last) return indent + own(first)
      const middle = (first + last + 1) >> 1
      return `${indent}if (vPage < ${middle}u) {\n` + pick(first, middle - 1, indent + "    ") + `${indent}}\n` + pick(middle, last, indent)
    }
    return `${indent}if (vPage > 0u) {\n` + pick(1, pages - 1, indent + "    ") + `${indent}}\n`
  })
}

// Comments go and lines stay, so an error still names the right one.
function lean(file, pages, clips, outlines) {
  const text = read(file).toString()
  return Buffer.from((pages ? quadShader(text, pages, clips, outlines) : text).replace(/[ \t]*\/\/.*$/gm, ""))
}

/** The lines of a shader with `fract(sin(...) * 43758.5)`, the usual noise from a sine. Other spellings pass unseen. */
export function sineNoise(text) {
  const code = text.replace(/\/\*[^]*?\*\/|\/\/.*/g, comment => comment.replace(/[^\n]/g, " ")), lines = []
  for (const { 0: start, index } of code.matchAll(/\bfract\s*\(\s*sin\s*\(/g)) {
    let at = index + start.length
    for (let open = 1; open && at < code.length; at++) open += code[at] === "(" ? 1 : code[at] === ")" ? -1 : 0
    const factor = code.slice(at).match(/^\s*\*\s*([\d.]+(?:e\+?\d+)?)/i)
    if (factor && Number(factor[1]) >= 100) lines.push(code.slice(0, index).split("\n").length)
  }
  return lines
}

// The web renderer adds three lines of its own and counts errors from the line after them.
const joined = (files, pages, clips, outlines) => Buffer.concat(files.flatMap((file, i) => i ? [Buffer.from("\n" + NEXT), lean(file)] : [lean(file, pages, clips, outlines)]))

// Every presenter expects both pictures. A game without one gets an empty picture, which compresses to nothing.
const empty = (width, height) => encodePng({ width, height, data: Buffer.alloc(width * height * 3), channels: 3 })

function texture(file, background) {
  const bytes = read(file)
  if (bytes.length < 32 || bytes.length > limit) throw Error(`Invalid texture size at ${file}`)
  const png = bytes.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452"
  const webp = background && bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 16) === "WEBPVP8 " && bytes.readUInt32LE(4) === bytes.length - 8
  if (!png && !webp) throw Error(`Expected a PNG atlas or a PNG or WebP background at ${file}`)
  const width = png ? bytes.readUInt32BE(16) : bytes.readUInt16LE(26) & 16383
  const height = png ? bytes.readUInt32BE(20) : bytes.readUInt16LE(28) & 16383
  if (!width || !height || width > 4096 || height > 4096) throw Error(`Invalid dimensions at ${file}`)
  return bytes
}

// The web player takes the original file. Check the header here and again in an offline download.
export function checkPictureFile(file, bytes) {
  const bad = () => { throw Error(`Supply a valid still PNG or WebP at ${file}.`) }
  if (bytes.length > 12 << 20) throw Error(`Reduce ${file} to at most 12 MiB`)
  if (bytes.length < 25) bad()
  let width, height
  if (file.endsWith(".png")) {
    if (bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
        bytes.toString("hex", bytes.length - 12) !== "0000000049454e44ae426082") bad()
    width = bytes.readUInt32BE(16)
    height = bytes.readUInt32BE(20)
  } else {
    if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) + 8 !== bytes.length ||
        bytes.toString("ascii", 8, 12) !== "WEBP" || bytes.readUInt32LE(16) > bytes.length - 20) bad()
    const type = bytes.toString("ascii", 12, 16)
    if (type === "VP8 " && bytes.length >= 30 && bytes.readUIntBE(23, 3) === 0x9d012a) {
      width = bytes.readUInt16LE(26) & 16383
      height = bytes.readUInt16LE(28) & 16383
    } else if (type === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      width = 1 + (bits & 16383)
      height = 1 + (bits >>> 14 & 16383)
    } else if (type === "VP8X" && bytes.length > 30 && !(bytes[20] & 2)) {
      width = 1 + bytes.readUIntLE(24, 3)
      height = 1 + bytes.readUIntLE(27, 3)
    } else bad()
  }
  if (!width || !height || width % 8 || height % 8 || Math.max(width, height) > 4096) {
    throw Error(`Make both sides of ${file} multiples of 8 up to 4096.`)
  }
}

export function pictureBytes(file) {
  const path = join(root, file)
  if (realpathSync(path) !== path) throw Error(`Supply a picture at ${file} without links.`)
  const bytes = read(file)
  checkPictureFile(file, bytes)
  return bytes
}

// One PNG as before, or a count and one byte length per PNG, all little-endian, then the PNGs.
export function packAtlas(pages) {
  if (pages.length < 1 || pages.length > 14) throw Error("Supply 1 to 14 pages for the atlas.")
  if (pages.length === 1) return pages[0]
  const table = Buffer.alloc((pages.length + 1) * 4)
  table.writeUInt32LE(pages.length)
  pages.forEach((page, i) => table.writeUInt32LE(page.length, 4 + 4 * i))
  if (pages.reduce((size, page) => size + page.length, table.length) > limit) throw Error("Reduce the atlas pages to fit the 16 MiB artwork limit")
  return Buffer.concat([table, ...pages])
}

// Keep a single background in its original format. A list has a directory followed by
// independent images so that changing scenes never requires decoding a whole sheet.
export function backgroundBytes(images) {
  if (!images.length || images.length > 64 || images.some(image => !image.length) ||
      images.reduce((sum, image) => sum + image.length, 8 + images.length * 4) > limit) throw Error("Invalid background list")
  const head = Buffer.alloc(8 + images.length * 4)
  head.write("RBG1")
  head.writeUInt32LE(images.length, 4)
  images.forEach((image, i) => head.writeUInt32LE(image.length, 8 + i * 4))
  return Buffer.concat([head, ...images])
}

export async function packPackets(project, prefix, prepared) {
  const files = packetFiles(project, prepared), { presentation: p } = project
  const { water, glow, exposure, hue } = files.material ? JSON.parse(read(files.material)) : {}
  const sprites = project.renderer === "sprites", { quads } = p
  const material = p.material ?? (sprites || quads ? [0, 0, 0, 0] : [water, glow, exposure, hue])
  if (material.some(n => !Number.isFinite(n) || !Number.isFinite(Math.fround(n)))) throw Error("Invalid stage material")
  const pages = [files.atlas].flat().map(file => {
    const page = file ? texture(file, false) : empty(...(quads ? [8, 8] : sprites ? [512, 256] : [1024, 512]))
    const width = page.readUInt32BE(16), height = page.readUInt32BE(20)
    // Its copies of a half, a quarter and an eighth of the size need whole texels.
    const valid = quads ? width % 8 === 0 && height % 8 === 0 : sprites ? width === 512 && height === 256 : p.largeAtlas
      ? width >= 1024 && height >= 512 && width <= 2048 && height <= 2048 : width === 1024 && height === 512
    if (!valid) throw Error(`Invalid ${width}x${height} atlas at ${file}${quads ? ". Both sides need a multiple of 8" : ""}`)
    if (page.length > (quads ? 12 : 4) << 20) throw Error(`Reduce ${file} to at most ${quads ? 12 : 4} MiB`)
    return page
  })
  const lake = Array.isArray(files.lake) ? backgroundBytes(files.lake.map(file => texture(file, true))) :
    files.lake ? texture(files.lake, true) : sprites ? Buffer.alloc(0) : empty(1, 1)
  const atlas = packAtlas(pages)
  // Keep the original filtering and projection at the reference size. Other
  // dimensions use the session's logical stage, just like the sprite shader.
  const sized = !sprites && !quads && !p.vertex && (project.width !== 960 || project.height !== 540)
  const shaders = [p.vertex && files.vertex, ...(p.fragment ? files.fragment.slice(-p.fragment.length) : [])].filter(Boolean)
  for (const file of shaders) for (const line of sineNoise(read(file).toString())) {
    console.error(`${file}:${line}: Noise from fract(sin(...)) differs between graphics cards. docs/drawing.md has one from whole numbers under "A shader of your own".`)
  }
  const count = quads && pages.length + (project.pictures?.places ?? 0)
  const vertex = lean(files.vertex, count, p.clips), fragment = joined(files.fragment, count, p.clips, p.outlines)
  const parts = [sized ? Buffer.concat([Buffer.from(SIZED), vertex]) : vertex,
    quads && p.fragment ? Buffer.concat([Buffer.from(MATERIAL + NEXT), fragment]) : fragment, atlas, lake]
  for (const code of parts.slice(0, 2)) {
    if (!code.length || code.length > 256 << 10 || code.includes(0)) throw Error("Invalid shader size or encoding")
    new TextDecoder("utf-8", { fatal: true }).decode(code)
  }
  const own = prefix ? inflateSync(prefix.subarray(4), { maxOutputLength: limit }) : Buffer.alloc(0)
  if (prefix && (own.length !== prefix.readUInt32LE(0) || own.length % 4)) throw Error("Invalid game artwork size")
  const footer = Buffer.alloc(44)
  footer.write("RPA1")
  footer.writeUInt32LE(own.length, 4)
  footer.writeUInt32LE(quads ? 3 : sprites ? 1 : p.largeAtlas ? 2 : 0, 8)
  parts.forEach((part, i) => footer.writeUInt32LE(part.length, 12 + 4 * i))
  material.forEach((n, i) => footer.writeFloatLE(n, 28 + 4 * i))
  if (quads && p.sharp) footer.writeUInt32LE(1, 28) // No custom material, only level zero.
  const bytes = Buffer.concat([own, ...parts])
  const raw = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), footer])
  if (raw.length > limit) throw Error("Combined game and presentation assets exceed 16 MiB")
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return Buffer.concat([size, deflateSync(raw, { level: 9 })])
}
