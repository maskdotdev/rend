// Pictures of a game without a window. A game that draws its own pixels has them already. For one that draws packets this
// opens the block that packet-art.mjs packs, the same one that every player gets, and hands it to tools/shade.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { decodePng } from "../lib/png.mjs"
import { painter, Refused } from "../shade/painter.mjs"
import { artwork, root } from "./build.mjs"
import { opened, packetFiles, shaderParts } from "./packet-art.mjs"
import { quadPainter } from "./quads.mjs"
import { backgroundPages } from "../../platform/web/quads.mjs"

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
  const { vertex, fragment, atlas, lake, material } = opened(readFileSync(await artwork(project)))
  // The names of the files, so that an error can say where it is.
  const names = packetFiles({ ...project, presentation: { ...project.presentation, atlas: undefined } })
  return painter({ width: project.width, height: project.height, spots,
    vertex: shaderParts(vertex.toString(), [names.vertex]), fragment: shaderParts(fragment.toString(), names.fragment),
    atlas: await decode(atlas, "The atlas"), lake: await decode(lake, names.lake ?? "The background"),
    material })
}

const quadCameras = new Map()
/** The CPU's camera for a game that draws quads. It gives the RGBA of a list at any size, borrowed until the next call. */
export function quadCamera(project) {
  if (project.presentation.fragment) return Promise.reject(new Refused("The CPU does not know the game's own material"))
  if (!quadCameras.has(project)) quadCameras.set(project, (async () => {
    const { atlas, lake: back } = opened(readFileSync(await artwork(project)))
    const pages = await Promise.all(atlas.map((page, i) => decode(page, "Atlas page " + i)))
    const pictures = project.pictures && { places: project.pictures.places, load(id) {
      const file = project.pictures.files[id - 1]
      if (!file) throw Error("Unknown picture " + id + ". Check pictures.files.")
      return decode(readFileSync(join(root, file)), file)
    } }
    const walls = backgroundPages(back)
    const names = [project.presentation.background].flat()
    const painter = await quadPainter({ atlas: pages, pictures,
      back: await Promise.all(walls.map((bytes, i) => decode(bytes, names[i] ?? "The background"))) })
    return (list, width, height, spots) => painter.draw(list, width, height, spots)
  })())
  return quadCameras.get(project)
}

/** Turn a game's commands into pixels here, or throw Refused. With the flash meter's spots, only the chosen
 *  intersections have defined colors. Screenshots always request the complete picture. */
export async function developer(project, spots) {
  if (!project.presentation.quads) return packetPainter(project, spots)
  const draw = await quadCamera(project)
  return list => draw(list, project.width, project.height, spots)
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
  const pictures = []
  for (const frame of frames) pictures.push(Buffer.from(await draw(wordsOf(frame))))
  return { pictures }
}
