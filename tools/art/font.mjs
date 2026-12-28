import { pathToFileURL } from "node:url"
import { command, stamp } from "./fonts.mjs"
import { fontDistances } from "../export/resolver.mjs"

// A caller supplying its own high-resolution masks can send them in
// bounded batches. Only the small destination masks survive a flush.
export function glyphBatch() {
  let buffers = [], outputs = [], bytes = 0
  function flush() {
    if (!bytes) return
    const result = fontDistances(Buffer.concat(buffers, bytes))
    let at = 0
    for (const alpha of outputs) {
      alpha.set(result.subarray(at, at + alpha.length))
      at += alpha.length
    }
    if (result.length !== at) throw Error("Invalid glyph batch length")
    buffers = []
    outputs = []
    bytes = 0
  }
  function add(data, w, h, fine) {
    const input = Buffer.alloc(12 + w * h * fine * fine / 8)
    input.writeUInt32LE(w)
    input.writeUInt32LE(h, 4)
    input.writeUInt32LE(fine, 8)
    for (let j = 12, i = 3; j < input.length; j++, i += 32) {
      let value = 0
      for (let k = 0; k < 8; k++) value |= (data[i + k * 4] >> 7) << k
      input[j] = value
    }
    const alpha = new Uint8Array(w * h)
    buffers.push(input)
    outputs.push(alpha)
    bytes += input.length
    if (bytes >= 1 << 20) flush()
    return alpha
  }
  return { add, flush }
}


export const stampFont = (surface, options) => stamp("latin", surface, options)

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) command("latin")
