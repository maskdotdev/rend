// Build-time packer for the "mural" image format.
//
// words[0..63]    luma quantization steps, natural row-major order
// words[64..127]  chroma quantization steps, natural row-major order
// words[128..]    block tokens as little-endian packed bytes, zero padded
//
// Tiles are 16x16 in reading order, each holding six 8x8 DCT blocks:
// Y top-left, Y top-right, Y bottom-left, Y bottom-right, Cb, Cr (4:2:0).

const MAX_SIZE = 4096
const HEADER_WORDS = 128

// Worst case: 64 three-byte literals plus the end token, for six blocks.
const MAX_TILE_BYTES = 6 * (64 * 3 + 1)

// Sample offsets of the chroma blocks inside the tile scratch.
const CB = 256
const CR = 320

const TOKEN_END = 0
const TOKEN_SKIP_BASE = 187
const TOKEN_LITERAL = 255
const LITERAL_BIAS = 1024
const MAX_COMPACT = 16
const MAX_COMPACT_SKIP = 5

const LUMA_BASE = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]

const CHROMA_BASE = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
]

// Scan position -> row-major coefficient index.
const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
])

// Orthonormal 8-point DCT-II factors: cos(k * PI / 16) / 2.
const C1 = Math.cos((1 * Math.PI) / 16) / 2
const C2 = Math.cos((2 * Math.PI) / 16) / 2
const C3 = Math.cos((3 * Math.PI) / 16) / 2
const C4 = Math.cos((4 * Math.PI) / 16) / 2
const C5 = Math.cos((5 * Math.PI) / 16) / 2
const C6 = Math.cos((6 * Math.PI) / 16) / 2
const C7 = Math.cos((7 * Math.PI) / 16) / 2

/** Scale a base table by JPEG quality into out[offset..offset+63]. */
function writeSteps(out, offset, base, quality) {
  const scale = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2
  for (let i = 0; i < 64; i++) {
    const step = Math.floor((base[i] * scale + 50) / 100)
    out[offset + i] = Math.min(255, Math.max(1, step))
  }
}

/** In-place 8-point forward DCT over a[i], a[i + stride], ... */
function fdct8(a, i, stride) {
  const i1 = i + stride
  const i2 = i1 + stride
  const i3 = i2 + stride
  const i4 = i3 + stride
  const i5 = i4 + stride
  const i6 = i5 + stride
  const i7 = i6 + stride

  const s0 = a[i] + a[i7]
  const s1 = a[i1] + a[i6]
  const s2 = a[i2] + a[i5]
  const s3 = a[i3] + a[i4]
  const d0 = a[i] - a[i7]
  const d1 = a[i1] - a[i6]
  const d2 = a[i2] - a[i5]
  const d3 = a[i3] - a[i4]

  const e0 = s0 + s3
  const e1 = s1 + s2
  const e2 = s1 - s2
  const e3 = s0 - s3

  a[i] = (e0 + e1) * C4
  a[i1] = d0 * C1 + d1 * C3 + d2 * C5 + d3 * C7
  a[i2] = e3 * C2 + e2 * C6
  a[i3] = d0 * C3 - d1 * C7 - d2 * C1 - d3 * C5
  a[i4] = (e0 - e1) * C4
  a[i5] = d0 * C5 - d1 * C1 + d2 * C7 + d3 * C3
  a[i6] = e3 * C6 - e2 * C2
  a[i7] = d0 * C7 - d1 * C5 + d2 * C3 - d3 * C1
}

/** Load one 16x16 tile as six centered sample blocks, clamping at the edges. */
function loadTile(rgba, width, height, left, top, samples) {
  samples.fill(0, CB)
  for (let y = 0; y < 16; y++) {
    const row = Math.min(top + y, height - 1) * width
    const lumaRow = ((y >> 3) << 7) | ((y & 7) << 3)
    const chromaRow = (y >> 1) << 3
    for (let x = 0; x < 16; x++) {
      const p = (row + Math.min(left + x, width - 1)) * 4
      const r = rgba[p]
      const g = rgba[p + 1]
      const b = rgba[p + 2]
      const luma = 0.299 * r + 0.587 * g + 0.114 * b
      samples[lumaRow | ((x >> 3) << 6) | (x & 7)] = luma - 128

      // Each chroma sample is the mean of its 2x2 pixels.
      const c = chromaRow | (x >> 1)
      samples[CB + c] += (b - luma) * (0.25 / 1.772)
      samples[CR + c] += (r - luma) * (0.25 / 1.402)
    }
  }
}

/** Write a biased three-byte literal coefficient; returns the new position. */
function putLiteral(bytes, pos, value) {
  const biased = value + LITERAL_BIAS
  bytes[pos] = TOKEN_LITERAL
  bytes[pos + 1] = biased & 255
  bytes[pos + 2] = biased >> 8
  return pos + 3
}

/** Write `run` zeros followed by a nonzero value; returns the new position. */
function putCoefficient(bytes, pos, run, value) {
  if (run > MAX_COMPACT_SKIP) {
    bytes[pos++] = TOKEN_SKIP_BASE + run
    run = 0
  }
  const magnitude = value < 0 ? -value : value
  if (magnitude <= MAX_COMPACT) {
    const low5 = (magnitude - 1) * 2 + (value < 0 ? 1 : 0)
    bytes[pos++] = 1 + (run << 5) + low5
    return pos
  }
  while (run > 0) {
    pos = putLiteral(bytes, pos, 0)
    run--
  }
  return putLiteral(bytes, pos, value)
}

/** Transform, quantize and tokenize the block at `base`; returns the new position. */
function encodeBlock(samples, base, words, steps, bytes, pos, margin) {
  for (let i = 0; i < 64; i += 8) fdct8(samples, base + i, 1)
  for (let i = 0; i < 8; i++) fdct8(samples, base + i, 8)

  let run = 0
  for (let k = 0; k < 64; k++) {
    const index = ZIGZAG[k]
    const scaled = samples[base + index] / words[steps + index]
    // Round to nearest, halves away from zero.
    let value = (scaled < 0 ? scaled - 0.5 : scaled + 0.5) | 0
    // A small dead zone favors zero at high frequencies. Ramp it in over the
    // first six AC slots so the mean and broad gradients retain their precision.
    if (value === 0 || Math.abs(scaled) < 0.5 + margin * Math.min(1, k / 6)) {
      run++
      continue
    }
    if (value > 1023) value = 1023
    else if (value < -1024) value = -1024
    pos = putCoefficient(bytes, pos, run, value)
    run = 0
  }
  bytes[pos++] = TOKEN_END
  return pos
}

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
export function packMural(rgba, width, height, quality = 82,
  { chromaQuality = quality, lumaMargin = 0, chromaMargin = 0 } = {}) {
  if (!Number.isInteger(width) || width < 1 || width > MAX_SIZE ||
      !Number.isInteger(height) || height < 1 || height > MAX_SIZE) {
    throw new RangeError(`mural: size must be 1..${MAX_SIZE}, got ${width}x${height}`)
  }
  if (rgba.length !== width * height * 4) {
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

  const header = new Uint32Array(HEADER_WORDS)
  writeSteps(header, 0, LUMA_BASE, quality)
  writeSteps(header, 64, CHROMA_BASE, chromaQuality)

  const samples = new Float64Array(6 * 64)
  const tileCount = Math.ceil(width / 16) * Math.ceil(height / 16)
  let bytes = new Uint8Array(tileCount * 96 + MAX_TILE_BYTES)
  let pos = 0

  for (let top = 0; top < height; top += 16) {
    for (let left = 0; left < width; left += 16) {
      if (pos + MAX_TILE_BYTES > bytes.length) {
        const grown = new Uint8Array(bytes.length * 2)
        grown.set(bytes)
        bytes = grown
      }
      loadTile(rgba, width, height, left, top, samples)
      for (let base = 0; base < samples.length; base += 64) {
        pos = encodeBlock(samples, base, header, base < CB ? 0 : 64, bytes, pos, base < CB ? lumaMargin : chromaMargin)
      }
    }
  }

  // Assemble explicitly so the result does not depend on host byte order.
  const words = new Uint32Array(HEADER_WORDS + Math.ceil(pos / 4))
  words.set(header)
  for (let i = 0; i < pos; i++) {
    words[HEADER_WORDS + (i >> 2)] |= bytes[i] << ((i & 3) * 8)
  }
  return words
}
