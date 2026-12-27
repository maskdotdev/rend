// Pictures of a game without a window. A game that draws its own pixels has them already. For one that draws packets this
// opens the block that packet-art.mjs packs, the same one that every player gets, and hands it to tools/shade.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { decodePng } from "../lib/png.mjs"
import { painter, Refused } from "../shade/painter.mjs"
import { artwork, root } from "./build.mjs"
import { packetFiles } from "./packet-art.mjs"
import { quadPainter } from "./quads.mjs"

const SIZED = "#define REND_SIZED_STAGE 1\n" // packPackets puts it before a stage of another size

async function decode(bytes, name) {
  if (!bytes.length) return undefined
  if (bytes.toString("latin1", 0, 4) !== "RIFF") return decodePng(bytes, name)
  // Only a WebP needs the canvas that tools/art already uses.
  if (!existsSync(join(root, "tools/art/node_modules/@napi-rs/canvas"))) {
    console.error(`rend: Reading ${name} needs the picture tools of tools/art. Installing them once with npm ci --prefix tools/art`)
  }
  try {
    const { createCanvas, loadImage } = (await import("../art/pack.mjs")).loadCanvas()
    const image = await loadImage(bytes), { width, height } = image, c = createCanvas(width, height).getContext("2d")
    c.drawImage(image, 0, 0)
    return { width, height, data: Buffer.from(c.getImageData(0, 0, width, height).data.buffer) }
  } catch (error) {
    throw Error(`${name} could not be read. It needs the picture tools of tools/art, so run npm ci --prefix tools/art. ${error.message.split("\n")[0]}`, { cause: error })
  }
}

/** The painter of a game with packets. See painter.mjs for `spots`. */
export async function packetPainter(project, spots) {
  const block = inflateSync(readFileSync(await artwork(project)).subarray(4)), info = block.subarray(-44)
  let at = info.readUInt32LE(4)
  const [vertex, fragment, atlas, lake] = [12, 16, 20, 24].map(size => block.subarray(at, at += info.readUInt32LE(size)))
  // The names of the files, so that an error can say where it is.
  const names = packetFiles({ ...project, presentation: { ...project.presentation, atlas: undefined } })
  const text = vertex.toString(), sized = text.startsWith(SIZED)
  return painter({ width: project.width, height: project.height, spots,
    vertex: [...(sized ? [{ file: "tools/pixels/packet-art.mjs", text: SIZED }] : []), { file: names.vertex, text: sized ? text.slice(SIZED.length) : text }],
    fragment: fragment.toString().split("\n#line 4\n").map((text, i) => ({ file: names.fragment[i], text })),
    atlas: await decode(atlas, "The atlas"), lake: await decode(lake, names.lake ?? "The background"),
    material: [28, 32, 36, 40].map(at => info.readFloatLE(at)) })
}

const quadCameras = new Map()
/** The CPU's camera for a game that draws quads. It gives the RGBA of a list at any size, borrowed until the next call. */
export function quadCamera(project) {
  if (project.presentation.fragment) return Promise.reject(new Refused("The CPU does not know the game's own material"))
  if (!quadCameras.has(project)) quadCameras.set(project, (async () => {
    const block = inflateSync(readFileSync(await artwork(project)).subarray(4)), info = block.subarray(-44)
    let at = info.readUInt32LE(4)
    const [,, atlas, back] = [12, 16, 20, 24].map(size => block.subarray(at, at += info.readUInt32LE(size)))
    const painter = await quadPainter({ atlas: await decode(atlas, "The atlas"), back: await decode(back, project.presentation.background ?? "The background") })
    return (list, width, height) => painter.draw(list, width, height)
  })())
  return quadCameras.get(project)
}

/** What turns the drawing commands of a game into pixels here, or a Refused. See painter.mjs for `spots`, which only make
 *  packets quicker. */
export async function developer(project, spots) {
  if (!project.presentation.quads) return packetPainter(project, spots)
  const draw = await quadCamera(project)
  return list => draw(list, project.width, project.height)
}

const wordsOf = frame => new Uint32Array(frame.buffer, frame.byteOffset, frame.length / 4)

/** Returns a function that gives the RGBA pixels of the world in this machine as it is. */
export async function camera(project, world, spots) {
  if (!project.presentation) return () => world.draw()
  const draw = await developer(project, spots)
  return () => draw(wordsOf(world.draw()))
}

/**
 * Turns copies of what a machine drew into RGBA. A shader that tools/shade refuses goes to Chromium, and `drawnBy` says so.
 */
export async function develop(project, frames) {
  if (!project.presentation) return { pictures: frames }
  let draw
  try { draw = await developer(project) } catch (error) {
    if (!(error instanceof Refused)) throw error
    const { pictures } = await import("./pictures.mjs")
    try {
      return { drawnBy: `Chromium. ${error.message}`, pictures: await pictures(project, async present => {
        const drawn = []
        for (const frame of frames) drawn.push(await present(frame))
        return drawn
      }) }
    } catch (cause) { throw Error(`${error.message}. Chromium could not draw it either. ${cause.message}`, { cause }) }
  }
  return { pictures: frames.map(frame => Buffer.from(draw(wordsOf(frame)))) }
}
