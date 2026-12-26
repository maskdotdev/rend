// Draws a frame of packets into pixels with no browser, window or GPU. Shader text, decoded pictures and the words of a
// frame go in, and RGBA comes out. It knows nothing about projects or files. platform/web/renderer.mjs shows the same
// packets with WebGL, and docs/preview-protocol.md has the layout of a frame.
import { compileShaders, PLACE, Refused } from "./compile.mjs"

export { Refused }
const TICK = 1, COUNT = 32, STAGE = 36, FIRST = 40, WORDS = 12, MOST = 1024
const BLANK = { width: 1, height: 1, data: Uint8Array.from([0, 0, 0, 255]) } // what WebGL reads without a picture

/**
 * Compiles a game's shaders and returns draw(frame), which gives the RGBA bytes of width x height pixels. They are
 * borrowed until the next call. `frame` is a Uint32Array.
 *
 *   vertex, fragment  lists of { file, text }, each read as one text. A line in an error counts within its file
 *   lake, atlas       { width, height, data } with RGBA bytes, or nothing
 *   smooth            read the lake with LINEAR. Without it that depends on whether a shader has uStage, as in
 *                     renderer.mjs
 *   material          the four numbers of uMaterial
 *   spots             { xs, ys }, to draw only the pixels in these columns and rows. Each is exactly as in the whole
 *                     picture and the others stay 0
 *
 * A shader that cannot be drawn faithfully throws Refused, with the file and line.
 */
export async function painter({ width, height, vertex, fragment, lake = BLANK, atlas = BLANK, smooth, material = [0, 1, 1, 0], spots }) {
  // The picture is kept as squares of 2 x 2 pixels, each 16 bytes.
  const evens = (list, size) => list ? [...new Set(list.map(at => at & ~1))].sort((a, b) => a - b) : Array.from({ length: Math.ceil(size / 2) }, (_, i) => 2 * i)
  const xs = evens(spots?.xs, width), ys = evens(spots?.ys, height), pitch = 16 * xs.length
  if (PLACE.columns + 4 * xs.length > PLACE.free) throw Error(`A picture of ${width} x ${height} is too large`)
  let end = PLACE.free + pitch * ys.length
  const pictures = Object.fromEntries([["uLake", lake, smooth], ["uAtlas", atlas, false]].map(([name, { width, height, data }, smooth]) => {
    if (data.length !== width * height * 4 || Math.max(width, height) > 4096) throw Error(`${name} needs RGBA for at most 4096 x 4096 pixels`)
    const at = end
    end += data.length
    return [name, { at, width, height, smooth, data }]
  }))
  const { bytes, position, inputs, lines } = compileShaders({ vertex, fragment, pictures, height })
  const memory = new WebAssembly.Memory({ initial: Math.ceil(end / 65536) })
  const { instance: { exports: { corners, strip } } } = await WebAssembly.instantiate(bytes, { host: { memory } })

  const words = new Uint32Array(memory.buffer, 0, PLACE.free / 4), floats = new Float32Array(memory.buffer, 0, PLACE.free / 4)
  for (const { at, data } of Object.values(pictures)) new Uint8Array(memory.buffer, at).set(data)
  floats.set(material, PLACE.material / 4)
  floats.set(xs, PLACE.columns / 4)
  const squares = new Uint32Array(memory.buffer, PLACE.free, pitch * ys.length / 4), pixels = new Uint32Array(width * height)
  const at = ({ at }, cell, lane) => at / 4 + 4 * cell + lane

  // Which of the four pixels in each square belong to the picture, as [square, side, place in the picture].
  const wanted = (list, sorted, size) => (list ? [...new Set(list)] : Array.from({ length: size }, (_, i) => i)).map(at => [sorted.indexOf(at & ~1), at & 1, at])
  const columns = wanted(spots?.xs, xs, width), rows = wanted(spots?.ys, ys, height)

  /** The squares of a sorted list whose pixels may have their middle in [from, to). */
  const range = (list, from, to) => {
    let first = 0, last = list.length
    while (first < last && list[first] + 1.5 < from) first++
    while (last > first && list[last - 1] + 0.5 >= to) last--
    return [first, last]
  }

  return function draw(frame) {
    const count = frame[COUNT]
    if (!(count >= 1 && count <= MOST && FIRST + count * WORDS <= frame.length)) throw Error("The game drew no valid frame")
    squares.fill(0xff000000)
    floats[PLACE.time / 4] = frame[TICK] / 60
    floats.set([frame[STAGE], frame[STAGE + 1]], PLACE.stage / 4)
    words[PLACE.fault / 4] = 0
    try {
      for (let packet = FIRST; packet < FIRST + count * WORDS; packet += WORDS) {
        words.set(frame.subarray(packet, packet + WORDS), PLACE.packet / 4)
        corners()
        // Corners come as top left, top right, bottom left and bottom right. Hosts snap them to 1/256 of a pixel.
        const snap = value => Math.round(value * 256) / 256
        const left = snap((floats[at(position, 0, 0)] + 1) * width / 2), right = snap((floats[at(position, 0, 1)] + 1) * width / 2)
        const top = snap((1 - floats[at(position, 1, 0)]) * height / 2), bottom = snap((1 - floats[at(position, 1, 2)]) * height / 2)
        const [x0, x1] = range(xs, left, right), [y0, y1] = range(ys, top, bottom)
        if (x0 >= x1 || y0 >= y1) continue
        floats.set([left, right, top, bottom], PLACE.rect / 4)
        let to = PLACE.inputs / 4
        for (const input of inputs) for (let i = 0; i < input.type.n; i++, to += 3) {
          const from = at(input, i, 0)
          words[to] = words[from]
          if (input.flat) continue
          floats[to + 1] = (floats[from + 1] - floats[from]) / (right - left)
          floats[to + 2] = (floats[from + 2] - floats[from]) / (bottom - top)
        }
        for (let y = y0; y < y1; y++) strip(PLACE.columns + 4 * x0, x1 - x0, ys[y], PLACE.free + y * pitch + 16 * x0)
      }
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError) || !words[PLACE.fault / 4]) throw error
      throw new Refused(`${lines[words[PLACE.fault / 4] - 1]}: this loop turns more than 65,536 times for one pixel`)
    }
    for (const [row, down, y] of rows) for (const [column, right, x] of columns) pixels[y * width + x] = squares[row * pitch / 4 + 4 * column + 2 * down + right]
    return Buffer.from(pixels.buffer)
  }
}
