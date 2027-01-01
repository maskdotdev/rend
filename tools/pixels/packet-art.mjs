// Opens the block that tools/kiln/build/src/packet.blood packs, names the files that go into it and joins a
// game's own shader to the shared one. The game's own atlas and sound table start at zero, and a footer names the
// blobs behind them by size.
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"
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
export function quadShader(text, pages, clips = false, outlines = true, fontFirst = 0, round = false) {
  // Only a build in Blood opens the lines for painted pieces and for the numbers of a picture.
  return text.replace(/\/\/ @ROUND@ /g, round ? "" : "// @ROUND@ ").replace(/^ *\/\/ @(PIECES|BESIDE|LIBRARY|VALUES|ROUND)@ .*\n/gm, "").replace(/^( *)\/\/ @(PAGES?|PICK|CLIPS|OUTLINES|FONTS)@ (.*)\n/gm, (_, indent, which, line) => {
    if (which === "FONTS") return fontFirst ? indent + line.replaceAll("@N@", String(fontFirst)) + "\n" : ""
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
