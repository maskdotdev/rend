// Packs what a typed game shows and plays besides its rules. The shaders, pictures and recordings become one
// block that the web player and a hot reload read in the same way. platform/web/packets.mjs opens it.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"

const root = fileURLToPath(new URL("../../", import.meta.url))
const read = file => readFileSync(join(root, file))
const vertex = "engine/shaders/stage.vert", packets = "engine/shaders/draw.frag", plain = "engine/shaders/plain.frag"
const SIDE = 2048 // every WebGL 2 device takes a texture this large

/** Every file that decides the block, relative to the repository. */
export const mediaFiles = ({ art, sounds }) =>
  [vertex, packets, art.material ?? plain, art.atlas, art.backdrop, ...Object.values(sounds?.recordings ?? {})].filter(Boolean)

// Comments go and lines stay, so an error still names the right one.
const lean = text => text.replace(/[ \t]*\/\/.*$/gm, "")

/** The shared vertex shader maps a stage of 960 x 540. Other sizes only change those two numbers. */
function stage({ width, height }) {
  const text = read(vertex).toString()
  for (const half of ["480.0", "270.0"]) {
    if (text.split(half).length !== 2) throw Error(`${vertex} no longer has one ${half}, half a side of its stage`)
  }
  return lean(text).replace("480.0", (width / 2).toFixed(1)).replace("270.0", (height / 2).toFixed(1))
}

function picture(file, name) {
  const bytes = read(file), png = bytes.toString("latin1", 1, 4) === "PNG"
  if (!png && bytes.toString("latin1", 8, 12) !== "WEBP") throw Error(`${file} is not a PNG or WebP picture`)
  if (png && file.endsWith(".webp") || !png && file.endsWith(".png")) throw Error(`${file} has the wrong ending for its contents`)
  if (name === "atlas") {
    const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    if (width > SIDE || height > SIDE) throw Error(`${file} is ${width} x ${height}. An atlas may have up to ${SIDE} on each side`)
  }
  return bytes
}

/** The block, as its raw length in bytes and one zlib stream. */
export function packMedia(project) {
  const { art, sounds } = project, material = art.material ?? plain
  const files = {
    vert: stage(project),
    // The renderer adds three lines of its own, and its errors count from the line after them.
    frag: `${lean(read(packets).toString())}\n#line 4\n${lean(read(material).toString())}`,
    ...(art.atlas && { atlas: picture(art.atlas, "atlas") }),
    ...(art.backdrop && { lake: picture(art.backdrop, "backdrop") }),
  }
  const parts = [...Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]),
    ...Object.entries(sounds?.recordings ?? {}).map(([name, file]) => ["sound/" + name, read(file)])]
  const list = Buffer.from(JSON.stringify(parts.map(([name, data]) => [name, data.length])))
  const head = Buffer.alloc(4)
  head.writeUInt32LE(list.length)
  const raw = Buffer.concat([head, list, ...parts.map(([, data]) => data)])
  const whole = Buffer.concat([raw, Buffer.alloc(-raw.length & 3)]), size = Buffer.alloc(4)
  size.writeUInt32LE(whole.length)
  return Buffer.concat([size, deflateSync(whole, { level: 9 })])
}
