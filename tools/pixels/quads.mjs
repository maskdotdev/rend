// Draws quad lists without a graphics card, through the CPU renderer in platform/quads. Its bytes are the same on
// every computer, so other renderers are compared with them.
import { readFileSync } from "node:fs"
import { quadModule } from "./build.mjs"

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
 *  `draw` returns the RGBA bytes of a picture, borrowed until the next one. In another shape than that of the stage it
 *  has black around it. */
export async function quadPainter({ atlas, back } = {}) {
  const { instance: { exports: renderer } } = await WebAssembly.instantiate(readFileSync(await quadModule()), {})
  renderer.__wasm_call_ctors?.()
  const room = words => {
    const at = renderer.blood_alloc(Math.max(words, 1) * 4, 16) >>> 0
    if (!at) throw Error("The renderer has no memory left.")
    return [at, words]
  }
  const load = (picture, words) => {
    const place = room(words)
    if (words) new Uint8Array(renderer.memory.buffer, place[0]).set(premultiplied(picture.data))
    return place
  }
  const texels = atlas ? atlas.width * atlas.height / 64 * 85 : 0
  if (texels % 1) throw Error("The sides of an atlas must be multiples of 8.")
  const sprites = load(atlas, texels), wall = load(back, back ? back.width * back.height : 0)
  if (atlas && renderer.rq_prepare(...sprites, atlas.width) !== 1) throw Error("The sides of an atlas must be multiples of 8 up to 8192.")

  // Memory for the largest list and picture so far.
  const rooms = {}
  const reuse = (name, words) => {
    if (!(rooms[name]?.[1] >= words)) {
      if (rooms[name]) renderer.blood_free(rooms[name][0], rooms[name][1] * 4)
      rooms[name] = room(words)
    }
    return [rooms[name][0], words]
  }
  return {
    draw(list, width, height) {
      // The stage as large as it fits, in whole pixels and in the middle.
      const [stageWidth, stageHeight] = list.subarray(36, 38), flat = width * stageHeight > height * stageWidth
      const w = flat ? Math.floor(height * stageWidth / stageHeight) : width
      const h = flat ? height : Math.floor(width * stageHeight / stageWidth)
      const words = reuse("list", list.length), stage = reuse("stage", w * h)
      const light = reuse("light", Math.ceil(w / 4) * Math.ceil(h / 4))
      new Uint32Array(renderer.memory.buffer, ...words).set(list)
      if (renderer.rq_draw(...words, ...sprites, atlas?.width ?? 0, ...wall, back?.width ?? 0, w, h, 0, ...light, ...stage) !== 1) {
        throw Error("The renderer refused the list.")
      }
      const drawn = new Uint8Array(renderer.memory.buffer, stage[0], w * h * 4)
      if (w === width && h === height) return drawn
      const picture = new Uint8Array(width * height * 4), left = width - w >> 1, top = height - h >> 1
      for (let i = 3; i < picture.length; i += 4) picture[i] = 255
      for (let y = 0; y < h; y++) picture.set(drawn.subarray(y * w * 4, (y + 1) * w * 4), ((top + y) * width + left) * 4)
      return picture
    },
  }
}
