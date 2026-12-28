// ./rend replay GAME FILE --sheet FILE with --crop, --between or --against, or as a video. Shows how something moves, tick by
// tick or in between, and beside what another build makes of the same inputs. The recording is played to its end in every
// build before anything is drawn, so a picture never shows a run that did not happen.
import { ahead, darkroom } from "./camera.mjs"
import { number } from "./input.mjs"
import { cells, grid, MOST, shoot, still, strip } from "./sheet.mjs"
import { film } from "./video.mjs"

const PICTURES = 3600, WIDEST = 4096 // of a video. Many players show nothing wider
const isVideo = file => /\.mp4$/i.test(file)

/** What the options of a close-up say, or undefined when the usual sheet is wanted. */
export function closeUp({ sheet, crop, zoom, between, against, slow }) {
  const video = isVideo(sheet)
  if (zoom !== undefined && crop === undefined) throw Error("--zoom enlarges a part of the stage. Add --crop X,Y,WIDTH,HEIGHT")
  if (slow !== undefined && !video) throw Error("--slow stretches a video. Give --sheet a name that ends in .mp4")
  if (!video && crop === undefined && between === undefined && against === undefined) return undefined
  const sides = crop?.split(",").map(text => text.trim())
  if (sides && sides.length !== 4) throw Error("--crop needs X,Y,WIDTH,HEIGHT in game pixels")
  const [x, y, w, h] = sides?.map((text, i) => number(text, "crop " + ["X", "Y", "width", "height"][i], Number(i > 1), 8192)) ?? []
  return { video, between: between === undefined ? 1 : number(between, "between", 1, 8), slow: slow === undefined ? 1 : number(slow, "slow", 1, 16),
    ...(crop !== undefined && { view: { x, y, w, h, zoom: zoom === undefined ? 1 : number(zoom, "zoom", 1, 8) } }) }
}

/** The whole recording, unless --at names a part of it. */
export function footage(moments, length, between) {
  const list = moments ?? Array.from({ length: length + 1 }, (_, i) => i)
  if (list.at(-1) - list[0] !== list.length - 1) throw Error("A video shows one stretch without gaps. Write --at FROM-TO")
  const pictures = list.length * between - (list[0] ? 0 : between - 1) // nothing comes before the start
  if (pictures > PICTURES) throw Error(`A video holds up to ${PICTURES} pictures, and these are ${pictures}. Choose a stretch with --at FROM-TO`)
  return list
}

/**
 * Makes the sheet or the video as bytes, with a report. `builds` has one or two { name, world, tape }, where every world is an
 * interactive machine with pictures.
 */
export async function develop(project, builds, moments, { video, between, slow, view }, notes) {
  const options = { between, fill: video || builds.length > 1 }
  const played = builds.map(({ name, world, tape }, i) => {
    let count = 0
    try {
      for (const play = shoot(world, tape, moments, () => Buffer.alloc(0), options); ; count++) {
        const { value, done } = play.next()
        if (done) return { count, report: value }
      }
    } catch (error) {
      if (i && /diverged/.test(error.message)) throw Error(`Build ${name} ends this recording differently, so the two show other runs. inspect --against ${name} finds the first difference`)
      throw error
    }
  })
  const [{ count, report }] = played, names = builds.length > 1 ? builds.map(({ name }, i) => `${i ? "against" : "build"} ${name}`) : []
  const size = view ? { width: view.w * view.zoom, height: view.h * view.zoom } : { width: project.width, height: project.height }
  if (!video && !view) {
    if (count * builds.length > MOST) throw Error(`A sheet holds up to ${MOST} pictures of the whole stage, and these are ${count * builds.length}. Choose fewer, or a part with --crop`)
    Object.assign(size, cells(project, count))
  } else if (!video) {
    const { most } = grid(count, size.width, size.height, builds.length), what = `${size.width} x ${size.height} pixels`
    if (!most) throw Error(`A close-up of ${what} is larger than a sheet. Choose a smaller --crop or --zoom`)
    if (count > most) throw Error(`A sheet has room for ${most} close-ups of ${what}${builds.length > 1 ? " in two builds" : ""}, and these are ${count}. Choose fewer, or a smaller --crop or --zoom`)
  } else {
    const { width } = still(project, [], { ...size, versions: builds.length })
    if (width > WIDEST) throw Error(`A video is at most ${WIDEST} pixels wide, and this one would have ${width}. Choose a smaller --crop${view ? " or --zoom" : ""}`)
  }

  let drawnBy
  /** Gives `take` one moment at a time, drawn, as a list with the picture of each build. */
  const draw = take => darkroom(project, view, async (develop, other) => {
    drawnBy = other
    const plays = builds.map(({ world, tape }) => ({ play: shoot(world, tape, moments, alpha => world.draw(alpha), options) }))
    // The end is known already, so nothing is played after the last picture.
    await ahead(count, () => Promise.all(plays.map(async last => {
      const { value } = last.play.next()
      // While a game stands still it draws the same thing again.
      if (!last.frame?.equals(value.pixels)) Object.assign(last, { frame: value.pixels, picture: develop(value.pixels) })
      return { ...value, pixels: await last.picture }
    })), take)
  })
  if (video) {
    let input // of the tick before, which the pictures on the way from it show
    const bytes = await film(`${60 * between}/${slow}`, add => draw(versions => {
      input = versions[0].input ?? input
      return add(still(project, versions.map(shot => ({ ...shot, input: shot.input ?? input })), { ...size, names }))
    }))
    return { bytes, report, drawnBy, shown: { from: moments[0], to: moments.at(-1), pictures: count, seconds: Number((count * slow / 60 / between).toFixed(2)) } }
  }
  const shots = []
  await draw(versions => { shots.push(versions) })
  const { encodePng } = await import("../lib/png.mjs")
  return { bytes: encodePng({ ...strip(project, report, shots, { ...size, names, notes }), level: 6 }), report, drawnBy,
    shown: { moments: shots.map(([{ pixels, ...moment }]) => moment) } }
}
