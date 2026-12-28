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

const LARGEST = 8192, DRAWN = 4096 // the longest side of a stage that a graphics card and the processor draw

/** A piece of a picture of this size in RGBA, with every pixel repeated `zoom` times to each side. */
function cut(from, width, { x, y, w, h }, zoom) {
  const pixels = wordsOf(from.byteOffset % 4 ? Buffer.from(new Uint8Array(from).buffer) : from)
  const to = new Uint32Array(w * h * zoom * zoom), row = w * zoom
  for (let line = 0; line < h; line++) {
    const at = line * zoom * row, start = (y + line) * width + x
    if (zoom === 1) to.set(pixels.subarray(start, start + w), at)
    else for (let i = 0, next = at; i < w; i++, next += zoom) to.fill(pixels[start + i], next, next + zoom)
    for (let n = 1; n < zoom; n++) to.copyWithin(at + n * row, at, at + row)
  }
  return Buffer.from(to.buffer)
}

/** Whether a stage of this size has the piece, and room for it at this zoom. */
function holds({ x, y, w, h, zoom }, width, height, largest = LARGEST) {
  if (x + w > width || y + h > height) throw Error(`--crop ${[x, y, w, h].join()} reaches outside the stage, which has ${width} x ${height} pixels here`)
  const most = Math.floor(largest / Math.max(width, height))
  if (zoom > most) throw Error(`--zoom goes up to ${most} on a stage of ${width} x ${height}`)
}

/** Runs `work` for every item with a few of them on their way at once, and gives `take` the results in order. */
export async function ahead(count, work, take, most = 4) {
  const waiting = []
  for (let i = 0; i < count || waiting.length;) {
    if (i < count && waiting.length < most) {
      const next = Promise.resolve(work(i++))
      next.catch(() => {}) // the first failure below is the one that counts
      waiting.push(next)
    } else await take(await waiting.shift())
  }
}

/**
 * Opens what can turn copies of what a machine drew into RGBA, gives `use` that function and closes it again. A shader that
 * tools/shade refuses goes to Chromium, and the second argument of `use` says so. With `view`, { x, y, w, h, zoom }, a picture
 * is only that piece of the stage. Quads are really drawn larger. Other games have no more pixels, so each is repeated.
 * Every picture has memory of its own, and the next may be asked for before the last is there.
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
    // A camera lends its memory only until it draws again.
    if (view && quads) {
      const { zoom } = view, big = { x: view.x * zoom, y: view.y * zoom, w: view.w * zoom, h: view.h * zoom }
      const spots = { xs: Array.from({ length: big.w }, (_, i) => big.x + i), ys: Array.from({ length: big.h }, (_, i) => big.y + i) }
      const camera = await quadCamera(project)
      draw = frame => camera.inTurn(async () => {
        const [across, down] = stage(frame)
        holds(view, across, down, DRAWN)
        // Chosen pixels cost more each than whole rows and visit every quad, so they pay only for a narrow piece of some height.
        const narrow = 4 * view.w <= across && 32 * view.h >= down, part = narrow ? spots : { first: big.y, rows: big.h }
        return cut(await camera(wordsOf(frame), across * zoom, down * zoom, part), across * zoom, narrow ? big : { ...big, y: 0 }, 1)
      })
    } else if (quads) {
      const camera = await quadCamera(project)
      draw = frame => camera.inTurn(async () => Buffer.from(await camera(wordsOf(frame), width, height)))
    } else {
      const camera = await packetPainter(project)
      draw = inTurn(async frame => Buffer.from(await camera(wordsOf(frame))))
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    const { pictures } = await import("./pictures.mjs"), failed = cause => Error(`${error.message}. Chromium could not draw it either. ${cause.message}`, { cause })
    let open = false
    try {
      return await pictures(project, (present, gpu) => {
        open = true
        return use(piece(async frame => {
          if (view && quads) holds(view, ...stage(frame))
          try { return await present(frame, quads ? view : undefined) } catch (cause) { throw failed(cause) }
        }), `Chromium${gpu ? ` with WebGL on ${gpu}` : ""}. ${error.message}`)
      }, { card: true })
    } catch (cause) { throw open ? cause : failed(cause) }
  }
  return use(piece(draw))
}

/** Turns copies of what a machine drew into RGBA. `drawnBy` names a renderer other than the CPU. */
export function develop(project, frames) {
  return darkroom(project, undefined, async (draw, drawnBy) => {
    const pictures = []
    await ahead(frames.length, i => draw(frames[i]), picture => { pictures.push(picture) })
    return { ...(drawnBy && { drawnBy }), pictures }
  })
}
