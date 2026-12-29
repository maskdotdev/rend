// The WebAssembly painters for tools and checks that measure a game without a window. ./rend replay draws in Blood and shares
// no code with these. For a game with packets this opens the block that packet-art.mjs packs and hands it to tools/shade.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { decodeWebP } from "../export/resolver.mjs"
import { decodePng } from "../lib/png.mjs"
import { painter, Refused } from "../shade/painter.mjs"
import { artwork, root } from "./build.mjs"
import { opened, packetFiles, shaderParts } from "./packet-art.mjs"
import { quadPainter } from "./quads.mjs"
import { backgroundPages } from "../../platform/web/quads.mjs"

async function decode(bytes, name) {
  if (!bytes.length) return undefined
  if (bytes.toString("latin1", 0, 4) !== "RIFF") return decodePng(bytes, name)
  try { return decodeWebP(bytes) }
  catch (error) { throw Error(`${name} could not be read. ${error.message}`, { cause: error }) }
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

const inTurn = work => {
  let turn = Promise.resolve()
  return (...args) => {
    const next = turn.then(() => work(...args))
    turn = next.catch(() => {})
    return next
  }
}

const quadCameras = new Map()
/** The CPU's camera for a game that draws quads. It gives the RGBA of a list at any size, borrowed until the next call. Whoever
 *  shares it with others draws and copies in one piece of work for its `inTurn`. See quads.mjs for a part of a picture. */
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
    return Object.assign((list, width, height, part) => painter.draw(list, width, height, part), { inTurn: inTurn(work => work()) })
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
