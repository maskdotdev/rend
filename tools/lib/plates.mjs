// Lossless transcode of mural v1 streams into entropy-packed v3 plates.
//
// words[0..127]  quantization steps, exactly as in v1
// words[128..]   rANS stream with 32 shared tables:
//                0..1 DC category, 2..3 last high bits, 4..5 last low bits,
//                6..7 last AC, then 8..19 luma AC and 20..31 chroma AC

import { Writer } from "./rans.mjs"

const MAX_SIZE = 4096
const HEADER_BYTES = 128 * 4
const TABLE_COUNT = 32
const MAX_CATEGORY = 11
const MAX_LEVEL = 1023

const TOKEN_END = 0
const TOKEN_LAST_COMPACT = 192
const TOKEN_SKIP_BASE = 187
const TOKEN_LITERAL = 255
const LITERAL_BIAS = 1024

// DC predictor of each block in a tile: Y0 Y1 Y2 Y3 Cb Cr.
const BLOCK_COMPONENTS = [0, 0, 0, 0, 1, 2]

function check(ok, message) {
  if (!ok) throw new RangeError(`plate: ${message}`)
}

function checkHeader(source) {
  check(source.length >= HEADER_BYTES && source.length % 4 === 0, "bad source length")
  for (let i = 0; i < HEADER_BYTES; i += 4) {
    const step = source.readUInt32LE(i)
    check(step >= 1 && step <= 255, `bad quantization step ${step}`)
  }
}

function checkPadding(source, pos) {
  check(source.length - pos < 4, "trailing data")
  while (pos < source.length) check(source[pos++] === 0, "nonzero padding")
}

/** Read one v1 block into levels, in scan order; returns the new position. */
function readBlock(source, pos, levels) {
  levels.fill(0)
  let k = 0
  for (;;) {
    check(pos < source.length, "truncated block")
    const token = source[pos++]
    if (token === TOKEN_END) return pos

    let value = 0
    if (token === TOKEN_LITERAL) {
      check(pos + 2 <= source.length, "truncated literal")
      value = source.readUInt16LE(pos) - LITERAL_BIAS
      check(value <= MAX_LEVEL, `level ${value} out of range`)
      pos += 2
    } else if (token <= TOKEN_LAST_COMPACT) {
      const code = token - 1
      const magnitude = ((code & 31) >> 1) + 1
      value = code & 1 ? -magnitude : magnitude
      k += code >> 5
    } else {
      k += token - TOKEN_SKIP_BASE
      check(k < 64, "block overrun")
      continue
    }
    check(k < 64, "block overrun")
    levels[k++] = value
  }
}

/** Write a magnitude category, then its offset and sign as raw bits. */
function putSigned(w, table, value) {
  const magnitude = Math.abs(value)
  const category = 32 - Math.clz32(magnitude)
  check(category <= MAX_CATEGORY, `value ${value} out of range`)
  w.put(table, category)
  if (category !== 0) {
    w.bits(category, (magnitude - 2 ** (category - 1)) * 2 + (value < 0 ? 1 : 0))
  }
}

function band(i) {
  if (i <= 3) return 0
  if (i <= 10) return 1
  return i <= 24 ? 2 : 3
}

function putBlock(w, levels, chroma, previousDc) {
  putSigned(w, chroma, levels[0] - previousDc)

  let last = 63
  while (last > 0 && levels[last] === 0) last--
  w.put(2 + chroma, last >> 4)
  w.put(4 + chroma, last & 15)

  if (last === 0) return
  // The last nonzero coefficient needs no zero prediction. Inside a band,
  // an up/down counter estimates how densely the block is textured.
  putSigned(w, 6 + chroma, levels[last])
  const base = 8 + chroma * 12
  let density = 0
  for (let i = last - 1; i > 0; i--) {
    const activity = density < 2 ? 0 : density < 6 ? 1 : 2
    putSigned(w, base + 3 * band(i) + activity, levels[i])
    density = levels[i] ? Math.min(12, density + 1) : Math.max(0, density - 1)
  }
}

/**
 * Repack an uncompressed mural v1 stream without changing any coefficient.
 *
 * @param {Buffer} source little-endian v1 words
 * @param {number} width 1..4096
 * @param {number} height 1..4096
 * @returns {Buffer}
 */
export function packPlate(source, width, height) {
  check(Number.isInteger(width) && width >= 1 && width <= MAX_SIZE &&
    Number.isInteger(height) && height >= 1 && height <= MAX_SIZE,
    `size must be 1..${MAX_SIZE}, got ${width}x${height}`)
  checkHeader(source)

  const w = new Writer(TABLE_COUNT)
  const levels = new Int16Array(64)
  const previousDc = [0, 0, 0]
  const tileCount = Math.ceil(width / 16) * Math.ceil(height / 16)
  let pos = HEADER_BYTES

  for (let tile = 0; tile < tileCount; tile++) {
    for (const component of BLOCK_COMPONENTS) {
      pos = readBlock(source, pos, levels)
      putBlock(w, levels, component === 0 ? 0 : 1, previousDc[component])
      previousDc[component] = levels[0]
    }
  }
  checkPadding(source, pos)

  return Buffer.concat([source.subarray(0, HEADER_BYTES), w.finish()])
}
