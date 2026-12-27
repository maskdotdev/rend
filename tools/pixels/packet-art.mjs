// A packet presenter travels with a game like any other artwork. Keep the game's own
// atlas and sound table at offset zero. The footer names the four appended blobs by size.
// Never package a source directory or consult a network asset at runtime.
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { encodePng } from "../lib/png.mjs"
import { source } from "./presentation.mjs"

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)))
const read = file => readFileSync(join(root, file))
const limit = 16 << 20

export function packetFiles({ home, renderer, presentation: p }, prepared) {
  const stage = renderer !== "sprites", shader = "engine/shaders/" + renderer
  const files = {
    vertex: p.vertex ? source(home, p.vertex) : shader + ".vert",
    // A game's own shader replaces the one for packets and adds a material to the one for quads.
    fragment: [...(p.quads || !p.fragment ? [shader + ".frag"] : []), ...(p.fragment ?? []).map(file => source(home, file))],
    atlas: prepared ?? (p.atlas && source(home, p.atlas)),
    ...(stage && { lake: p.background && source(home, p.background), ...(!p.material && !p.quads && { material: join(home, "assets/material.json") }) }),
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
  const [vertex, fragment, atlas, lake] = [12, 16, 20, 24].map(size => block.subarray(at, at += info.readUInt32LE(size)))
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

// Comments go and lines stay, so an error still names the right one.
const lean = file => Buffer.from(read(file).toString().replace(/[ \t]*\/\/.*$/gm, ""))
// The web renderer adds three lines of its own and counts errors from the line after them.
const joined = files => Buffer.concat(files.flatMap((file, i) => i ? [Buffer.from("\n" + NEXT), lean(file)] : [lean(file)]))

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

export async function packPackets(project, prefix, prepared) {
  const files = packetFiles(project, prepared), { presentation: p } = project
  const { water, glow, exposure, hue } = files.material ? JSON.parse(read(files.material)) : {}
  const sprites = project.renderer === "sprites", { quads } = p
  const material = p.material ?? (sprites || quads ? [0, 0, 0, 0] : [water, glow, exposure, hue])
  if (material.some(n => !Number.isFinite(n) || !Number.isFinite(Math.fround(n)))) throw Error("Invalid stage material")
  const atlas = files.atlas ? texture(files.atlas, false) : empty(...(quads ? [8, 8] : sprites ? [512, 256] : [1024, 512]))
  const lake = files.lake ? texture(files.lake, true) : sprites ? Buffer.alloc(0) : empty(1, 1)
  const width = atlas.readUInt32BE(16), height = atlas.readUInt32BE(20)
  // Its copies of a half, a quarter and an eighth of the size need whole texels.
  const valid = quads ? width % 8 === 0 && height % 8 === 0 : sprites ? width === 512 && height === 256 : p.largeAtlas
    ? width >= 1024 && height >= 512 && width <= 2048 && height <= 2048 : width === 1024 && height === 512
  if (!valid || atlas.length > (quads ? 12 : 4) << 20) throw Error(`Invalid ${width}x${height} atlas at ${files.atlas}${quads ? ". Both sides need a multiple of 8" : ""}`)
  // Keep the original filtering and projection at the reference size. Other
  // dimensions use the session's logical stage, just like the sprite shader.
  const sized = !sprites && !quads && !p.vertex && (project.width !== 960 || project.height !== 540)
  const vertex = lean(files.vertex)
  const parts = [sized ? Buffer.concat([Buffer.from(SIZED), vertex]) : vertex,
    quads && p.fragment ? Buffer.concat([Buffer.from(MATERIAL + NEXT), joined(files.fragment)]) : joined(files.fragment), atlas, lake]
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
  const bytes = Buffer.concat([own, ...parts])
  const raw = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), footer])
  if (raw.length > limit) throw Error("Combined game and presentation assets exceed 16 MiB")
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  return Buffer.concat([size, deflateSync(raw, { level: 9 })])
}
