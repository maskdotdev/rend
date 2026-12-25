// Lossless transcode of mural v1 streams into entropy-packed plates.
//
// words[0..127]  quantization steps, exactly as in v1
// words[128..]   rANS stream with 58 shared tables:
//                0..7   DC residual, luma then chroma, by local DC spread
//                8..15  last coded slot, luma then chroma, by neighboring blocks
//                16..17 magnitudes above 7, DC then AC
//                18..21 last nonzero AC, luma and chroma, above slot 2 then below 3
//                22..33 slots 1 and 2, by DC slope: nine luma, then three chroma
//                34..57 other AC, by activity: three luma bands, then chroma
//
// Every context below is mirrored by unpack_plate in engine/src/mural.blood.

import { Writer } from "./rans.mjs"

const MAX_SIZE = 4096
const HEADER_BYTES = 128 * 4
const MAX_CATEGORY = 11
const MAX_LEVEL = 1023

const TOKEN_END = 0
const TOKEN_LAST_COMPACT = 192
const TOKEN_SKIP_BASE = 187
const TOKEN_LITERAL = 255
const LITERAL_BIAS = 1024

const TABLE_COUNT = 58
const DC_TABLES = 0
const LAST_TABLES = 8
const DC_TAIL = 16
const AC_TAIL = 17
const FINAL_TABLES = 18
const SLOPE_TABLES = 22
const AC_TABLES = 34

// Magnitudes up to this one share a symbol with their sign.
const MAX_SMALL = 7
const ESCAPE = 15

// Upper limits of all context classes but the last.
const SPREADS = [4, 12, 32]
const EXTENTS = [12, 32, 64]
const SLOPES = [2, 8]
const ACTIVITIES = [2, 5, 10, 20, 40]

// The last coded slot is one of 16 ranges, then an offset in raw bits.
const LAST_STARTS = [0, 1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 28, 32, 40, 48, 56]
const LAST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3]

// The slot below each frequency band, in coding order.
const BAND_FLOORS = [20, 9, 2, 0]

// Neighbor state: the block above for each of 512 luma, 256 Cb and 256 Cr
// columns, then the block to the left for each lane of a tile. The lanes are
// the two luma rows, Cb and Cr. DCs also keep the block above the left one.
const LEFT = 1024
const CORNER = 1028
const DC_STATE = 1032
const MARK_STATE = 1028

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]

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

/** How many of the ascending limits value has reached. */
function rank(value, limits) {
  let i = 0
  while (i < limits.length && value >= limits[i]) i++
  return i
}

/** The median of left, above and left + above - corner. */
function predictDc(left, above, corner) {
  const low = Math.min(left, above)
  const high = Math.max(left, above)
  if (corner >= high) return low
  return corner <= low ? high : left + above - corner
}

/**
 * Write a small value as one symbol: 0, 1, -1, 2, -2 and so on. A larger one
 * is an escape, the category of its excess, then offset and sign as raw bits.
 */
function putSigned(w, table, tail, value) {
  const magnitude = Math.abs(value)
  if (magnitude <= MAX_SMALL) {
    w.put(table, value > 0 ? magnitude * 2 - 1 : magnitude * 2)
    return
  }
  const excess = magnitude - MAX_SMALL
  const category = 32 - Math.clz32(excess)
  check(category <= MAX_CATEGORY, `value ${value} out of range`)
  w.put(table, ESCAPE)
  w.put(tail, category)
  w.bits(category, (excess - 2 ** (category - 1)) * 2 + (value < 0 ? 1 : 0))
}

function putBlock(w, levels, dcs, marks, column, lane) {
  const chroma = lane >> 1
  const dc = levels[0]
  const above = dcs[column]
  const left = dcs[LEFT + lane]
  const corner = dcs[CORNER + lane]
  const spread = Math.abs(left - corner) + Math.abs(above - corner)
  putSigned(w, DC_TABLES + chroma * 4 + rank(spread, SPREADS), DC_TAIL,
    dc - predictDc(left, above, corner))
  dcs[column] = dc
  dcs[LEFT + lane] = dc
  dcs[CORNER + lane] = above

  // A mark holds the last slot of a block in its low byte, then the total
  // magnitude in each of the first three bands. No byte exceeds 127, so two
  // marks add up without carries.
  const around = marks[column] + marks[LEFT + lane]
  const extent = (around & 255) << (2 * chroma)
  let last = 63
  while (last > 0 && levels[last] === 0) last--
  const range = rank(last, LAST_STARTS) - 1
  w.put(LAST_TABLES + chroma * 4 + rank(extent, EXTENTS), range)
  w.bits(LAST_EXTRA[range], last - LAST_STARTS[range])

  let mark = last
  if (last !== 0) {
    // Magnitudes of coded coefficients, spread over their lower-frequency
    // neighbors. Rows wrap only into slots that are already coded.
    const near = new Uint32Array(80)
    let recent = 0
    let prior = 0
    let slot = last
    for (let band = 0; band < 4; band++) {
      const shift = 8 * (band + 1)
      if (band < 3) prior = ((around >>> shift) & 255) >> (3 - band)
      let total = 0
      for (; slot > BAND_FLOORS[band]; slot--) {
        const place = ZIGZAG[slot]
        const activity = rank(near[place + 16] + recent + prior, ACTIVITIES)
        let table = AC_TABLES + (chroma ? 18 : band * 6) + activity
        let value = levels[slot]
        if (band === 3) {
          // The DC slope towards this block predicts the opposite sign.
          const slope = dc - (slot === 1 ? left : above)
          const tilt = rank(Math.abs(slope), SLOPES)
          table = SLOPE_TABLES + (chroma ? 9 + tilt : tilt * 3 + (activity >> 1))
          if (slope > 0) value = -value
        }
        // The last nonzero coefficient needs no zero prediction.
        if (slot === last) table = FINAL_TABLES + chroma + (slot < 3 ? 2 : 0)
        putSigned(w, table, AC_TAIL, value)

        recent = Math.abs(value)
        if (recent !== 0) {
          total += recent
          near[place + 15] += recent * 2
          near[place + 8] += recent * 2
          near[place + 14] += recent
          near[place + 7] += recent
          near[place] += recent
        }
      }
      if (band < 3) mark |= Math.min(total, 127) << shift
    }
  }
  marks[column] = mark
  marks[LEFT + lane] = mark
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
  const dcs = new Int32Array(DC_STATE)
  const marks = new Uint32Array(MARK_STATE)
  const across = Math.ceil(width / 16)
  const down = Math.ceil(height / 16)
  let pos = HEADER_BYTES

  for (let row = 0; row < down; row++) {
    dcs.fill(0, LEFT)
    marks.fill(0, LEFT)
    for (let tile = 0; tile < across; tile++) {
      // Y0 Y1 Y2 Y3 Cb Cr
      for (let block = 0; block < 6; block++) {
        const lane = block < 4 ? block >> 1 : block - 2
        const column = block < 4 ? tile * 2 + (block & 1) : lane * 256 + tile
        pos = readBlock(source, pos, levels)
        putBlock(w, levels, dcs, marks, column, lane)
      }
    }
  }
  checkPadding(source, pos)

  return Buffer.concat([source.subarray(0, HEADER_BYTES), w.finish()])
}
