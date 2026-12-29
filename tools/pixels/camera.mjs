// The quads of platform/quads in WebAssembly, for tools and checks that measure a game without a window. ./rend replay draws
// with the same Blood as a native program.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { decodeWebP } from "../export/resolver.mjs"
import { decodePng } from "../lib/png.mjs"
import { artwork, root } from "./build.mjs"
import { opened } from "./packet-art.mjs"
import { quadPainter } from "./quads.mjs"
import { backgroundPages } from "../../platform/web/quads.mjs"

async function decode(bytes, name) {
  if (!bytes.length) return undefined
  if (bytes.toString("latin1", 0, 4) !== "RIFF") return decodePng(bytes, name)
  try { return decodeWebP(bytes) }
  catch (error) { throw Error(`${name} could not be read. ${error.message}`, { cause: error }) }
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
  if (project.presentation.fragment) return Promise.reject(Error("The CPU does not know the game's own material"))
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
