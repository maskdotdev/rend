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

const LARGEST = 8192 // the longest side that every renderer can draw

/** A piece of a picture of this size in RGBA, with every pixel repeated `zoom` times to each side. */
function cut(from, width, { x, y, w, h }, zoom) {
  const to = Buffer.alloc(w * h * zoom * zoom * 4), row = w * zoom * 4
  for (let line = 0; line < h; line++) {
    const at = line * zoom * row, start = ((y + line) * width + x) * 4
    if (zoom === 1) to.set(from.subarray(start, start + row), at)
    else for (let i = 0; i < w * zoom; i++) for (let c = 0; c < 4; c++) to[at + 4 * i + c] = from[start + 4 * Math.floor(i / zoom) + c]
    for (let n = 1; n < zoom; n++) to.copyWithin(at + n * row, at, at + row)
  }
  return to
}

/** Whether a stage of this size has the piece, and room for it at this zoom. */
function holds({ x, y, w, h, zoom }, width, height) {
  if (x + w > width || y + h > height) throw Error(`--crop ${[x, y, w, h].join()} reaches outside the stage, which has ${width} x ${height} pixels here`)
  const most = Math.floor(LARGEST / Math.max(width, height))
  if (zoom > most) throw Error(`--zoom goes up to ${most} on a stage of ${width} x ${height}`)
}

/**
 * Opens what can turn copies of what a machine drew into RGBA, gives `use` that function and closes it again. A shader that
 * tools/shade refuses goes to Chromium, and the second argument of `use` says so. With `view`, { x, y, w, h, zoom }, a picture
 * is only that piece of the stage. Quads are really drawn larger. Other games have no more pixels, so each is repeated.
 */
export async function darkroom(project, view, use) {
  const { width, height } = project, quads = !!project.presentation?.quads
  const stage = frame => quads ? [...wordsOf(frame).subarray(36, 38)] : [width, height]
  const piece = draw => !view || quads ? draw : async frame => {
    holds(view, width, height)
    return cut(await draw(frame), width, view, view.zoom)
  }
  if (!project.presentation) return use(piece(frame => frame))
  let draw
  try {
    if (view && quads) {
      const { zoom } = view, big = { x: view.x * zoom, y: view.y * zoom, w: view.w * zoom, h: view.h * zoom }
      const spots = { xs: Array.from({ length: big.w }, (_, i) => big.x + i), ys: Array.from({ length: big.h }, (_, i) => big.y + i) }
      const camera = await quadCamera(project)
      draw = async frame => {
        const [across, down] = stage(frame)
        holds(view, across, down)
        return cut(await camera(wordsOf(frame), across * zoom, down * zoom, spots), across * zoom, big, 1)
      }
    } else {
      const camera = await developer(project)
      draw = frame => camera(wordsOf(frame))
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    const { pictures } = await import("./pictures.mjs"), failed = cause => Error(`${error.message}. Chromium could not draw it either. ${cause.message}`, { cause })
    let open = false
    try {
      return await pictures(project, present => {
        open = true
        return use(piece(async frame => {
          if (view && quads) holds(view, ...stage(frame))
          try { return await present(frame, quads ? view : undefined) } catch (cause) { throw failed(cause) }
        }), `Chromium. ${error.message}`)
      })
    } catch (cause) { throw open ? cause : failed(cause) }
  }
  return use(piece(draw))
}

/** Turns copies of what a machine drew into RGBA. `drawnBy` names a renderer other than the CPU. */
export function develop(project, frames) {
  return darkroom(project, undefined, async (draw, drawnBy) => {
    const pictures = []
    for (const frame of frames) pictures.push(Buffer.from(await draw(frame)))
    return { ...(drawnBy && { drawnBy }), pictures }
  })
}
