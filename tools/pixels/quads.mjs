// Draws quad lists without a graphics card, through the CPU renderer in platform/quads. Its bytes are the same on
// every computer, so other renderers are compared with them.
import { readFileSync } from "node:fs"
import { quadModule } from "./build.mjs"
import { backgroundImages } from "../../platform/web/quads.mjs"

/** Straight RGBA as premultiplied, rounded to the nearest. */
function premultiplied(data) {
  const out = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(data[i + c] * alpha / 255)
    out[i + 3] = alpha
  }
  return out
}

/** `atlas` and `back` are { width, height, data } with straight RGBA, as decodePng returns them. Either may be missing.
 *  `atlas` may also be a list of such pictures in page order.
 *  A list of backgrounds can have a different size per page.
 *  `draw` returns the RGBA bytes of a picture, borrowed until the next one. In another shape than that of the stage it
 *  has black around it. A `part` is { xs, ys }, and then only the intersections of these columns and rows are defined,
 *  or { first, rows }, which gives just these rows of a picture in the shape of the stage. */
export async function quadPainter({ atlas, back, pictures } = {}) {
  const { instance: { exports: renderer } } = await WebAssembly.instantiate(readFileSync(await quadModule()), {})
  renderer.__wasm_call_ctors?.()
  const room = words => {
    const at = renderer.blood_alloc(Math.max(words, 1) * 4, 16) >>> 0
    if (!at) throw Error("The renderer has no memory left.")
    return [at, words]
  }
  const pages = atlas ? [atlas].flat() : []
  const first = pages.length, count = first + (pictures?.places ?? 0)
  if (count > 14) throw Error("Use at most 14 pages in the atlas.")
  const walls = backgroundImages(back)
  const size = pic => pic ? pic.width * pic.height : 0
  const [address] = room(Math.max(...walls.map(size)))
  let shown = -1
  // Memory for the largest list and picture so far.
  const rooms = {}
  const reuse = (name, words) => {
    if (!(rooms[name]?.[1] >= words)) {
      if (rooms[name]) renderer.blood_free(rooms[name][0], rooms[name][1] * 4)
      rooms[name] = room(words)
    }
    return [rooms[name][0], words]
  }
  // A table entry with zero width and length is an empty place. Reuse this allocation until
  // a different set of pages needs more room.
  const files = new Uint32Array(count)
  let sprites
  async function load(list) {
    let changed = !sprites
    for (let i = first; i < count; i++) {
      const file = list[18 + i]
      if (files[i] === file) continue
      pages[i] = file ? await pictures.load(file) : null
      files[i] = file
      changed = true
    }
    if (changed) prepare()
  }
  function prepare() {
    const table = count > 1 ? 1 + 2 * count : 0
    let words = table
    for (const page of pages) {
      if (!page) continue
      const { width, height } = page
      if (!width || !height || width % 8 || height % 8 || width > 8192 || height > 8192) {
        throw Error("The sides of an atlas must be multiples of 8 up to 8192.")
      }
      words += width * height / 64 * 85
    }
    sprites = reuse("sprites", words)
    const info = new Uint32Array(renderer.memory.buffer, sprites[0], table)
    if (table) info[0] = count
    let at = sprites[0] + 4 * table
    for (let i = 0; i < count; i++) {
      const page = pages[i], size = page ? page.width * page.height / 64 * 85 : 0
      if (table) info.set([page?.width ?? 0, size], 1 + 2 * i)
      if (!page) continue
      new Uint8Array(renderer.memory.buffer, at, page.data.length).set(premultiplied(page.data))
      if (renderer.rq_prepare(at, size, page.width) !== 1) throw Error("Cannot make the smaller copies of atlas page " + i)
      at += size * 4
    }
  }
  function draw(list, width, height, part) {
    if (list.length < 40) throw Error("Incomplete quad list")
    const index = list[17] & 0xffff
    if (index >= walls.length) throw Error("Missing background page")
    const back = walls[index], wall = [address, size(back)]
    if (index !== shown) {
      if (back) new Uint8Array(renderer.memory.buffer, address, wall[1] * 4).set(premultiplied(back.data))
      shown = index
    }
    // The stage as large as it fits, in whole pixels and in the middle.
    const [stageWidth, stageHeight] = list.subarray(36, 38), flat = width * stageHeight > height * stageWidth
    const w = flat ? Math.floor(height * stageWidth / stageHeight) : width
    const h = flat ? height : Math.floor(width * stageHeight / stageWidth)
    const bars = w !== width || h !== height, { first = 0, rows = h } = part ?? {}
    if (![first, rows].every(Number.isInteger) || first < 0 || rows < 1 || first + rows > h || rows < h && bars) throw Error("Invalid rows of a picture")
    const words = reuse("list", list.length), stage = reuse("stage", w * rows)
    const light = reuse("light", Math.ceil(w / 4) * Math.ceil(h / 4))
    new Uint32Array(renderer.memory.buffer, ...words).set(list)
    // A fitted picture with bars is uncommon in the meter. Draw it whole so positions stay in screen space.
    const selected = part?.xs && !bars
    const flags = selected ? reuse("mask", w + h) : [first]
    if (selected) {
      const mask = new Uint32Array(renderer.memory.buffer, ...flags)
      mask.fill(0)
      for (const x of part.xs) {
        if (!Number.isInteger(x) || x < 0 || x >= w) throw Error("Invalid sample column")
        mask[x] = 1
      }
      for (const y of part.ys) {
        if (!Number.isInteger(y) || y < 0 || y >= h) throw Error("Invalid sample row")
        mask[w + y] = 1
      }
    }
    const render = selected ? renderer.rq_sample : renderer.rq_draw
    if (render(...words, ...sprites, count === 1 ? pages[0].width : 0, ...wall, back?.width ?? 0, w, h, ...flags, ...light, ...stage) !== 1) {
      throw Error("The renderer refused the list. Check the quad kinds, pages and source rectangles.")
    }
    const drawn = new Uint8Array(renderer.memory.buffer, stage[0], w * rows * 4)
    if (!bars) return drawn
    const picture = new Uint8Array(width * height * 4), left = width - w >> 1, top = height - h >> 1
    for (let i = 3; i < picture.length; i += 4) picture[i] = 255
    for (let y = 0; y < h; y++) picture.set(drawn.subarray(y * w * 4, (y + 1) * w * 4), ((top + y) * width + left) * 4)
    return picture
  }
  if (!pictures) {
    prepare()
    return { draw }
  }
  return { async draw(list, width, height, part) {
    await load(list)
    return draw(list, width, height, part)
  } }
}
