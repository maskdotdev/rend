// Build-time packer for the "mural" image format.
//
// words[0..63]    luma quantization steps, natural row-major order
// words[64..127]  chroma quantization steps, natural row-major order
// words[128..]    block tokens as little-endian packed bytes, zero padded
//
// Tiles are 16x16 in reading order, each holding six 8x8 DCT blocks:
// Y top-left, Y top-right, Y bottom-left, Y bottom-right, Cb, Cr (4:2:0).

import { muralWords } from "../export/resolver.mjs"
import { endianness } from "node:os"

const MAX_SIZE = 4096

/**
 * Pack opaque RGBA pixels into mural words.
 *
 * @param {Uint8ClampedArray|Uint8Array} rgba width * height * 4 bytes; alpha is ignored
 * @param {number} width 1..4096
 * @param {number} height 1..4096
 * @param {number} [quality] JPEG-style quality, 1..100
 * @param {{chromaQuality?: number, lumaMargin?: number, chromaMargin?: number}} [tuning]
 *        Optional chroma quality and extra width of the zero bin in quantization steps.
 * @returns {Uint32Array}
 */
export function packMural(rgba, width, height, quality = 82, tuning) {
  return packMurals([rgba], width, height, quality, tuning)[0]
}

export function packMurals(images, width, height, quality = 82,
  { chromaQuality = quality, lumaMargin = 0, chromaMargin = 0 } = {}) {
  if (!Number.isInteger(width) || width < 1 || width > MAX_SIZE ||
      !Number.isInteger(height) || height < 1 || height > MAX_SIZE) {
    throw new RangeError(`mural: size must be 1..${MAX_SIZE}, got ${width}x${height}`)
  }
  for (const rgba of images) if (rgba.length !== width * height * 4) {
    throw new RangeError(`mural: expected ${width * height * 4} RGBA bytes, got ${rgba.length}`)
  }
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new RangeError(`mural: quality must be 1..100, got ${quality}`)
  }

  if (!Number.isFinite(chromaQuality) || chromaQuality < 1 || chromaQuality > 100) {
    throw new RangeError("mural: chroma quality must be 1..100")
  }
  for (const width of [lumaMargin, chromaMargin]) {
    if (!Number.isFinite(width) || width < 0 || width > 0.5) throw new RangeError("mural: margin must be 0..0.5")
  }

  const stride = 40 + width * height * 4
  if (images.length > 64 || images.length * stride > (64 << 20) + 40) throw RangeError("mural: batch too large")
  const input = Buffer.allocUnsafe(stride * images.length)
  for (const [index, rgba] of images.entries()) {
    const at = index * stride
    input.writeUInt32LE(width, at)
    input.writeUInt32LE(height, at + 4)
    const settings = [quality, chromaQuality, lumaMargin, chromaMargin]
    for (const [i, n] of settings.entries()) input.writeDoubleLE(n, at + 8 + i * 8)
    input.set(rgba, at + 40)
  }
  const bytes = muralWords(input)
  let at = 0
  const result = images.map(() => {
    const length = bytes.readUInt32LE(at)
    at += 4
    if (length % 4 || at + length > bytes.length) throw Error("Invalid mural stream")
    const words = new Uint32Array(length / 4)
    const data = Buffer.from(words.buffer)
    bytes.copy(data, 0, at, at + length)
    if (endianness() === "BE") data.swap32()
    at += length
    return words
  })
  if (at !== bytes.length) throw Error("Unexpected data after murals")
  return result
}
