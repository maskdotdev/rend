// FLD7. Static rANS for the original 4-bit terrain indices. The predictor
// and the frequency layout are shared with src/terrain_codec.blood. The
// decoded field has exactly the FLD6 dimensions, colors and indices.
const TILES = 96 * 54, AREA = TILES * 256
const RANGE = 4096, CONTEXTS = 8 * 16, HEADER = 4 + CONTEXTS * 16 // 16-bit words
const bands = [0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 5, 5, 5, 6, 6, 6, 7]

// A color near the gradient is more likely than a distant one. How much
// more depends on local texture. Use only earlier pixels in the same tile.
function scan(tiles, symbols, counts) {
  const above = new Uint8Array(16)
  let n = 0
  for (let t = 0; t < TILES; t++) {
    let error = 0
    for (let y = 0; y < 16; y++) {
      let left = 0, corner = 0
      for (let x = 0; x < 16; x++) {
        const top = above[x], next = above[Math.min(15, x + 1)]
        const prediction = x && y
          ? Math.min(15, Math.max(0, 12 * left + 6 * top - 5 * corner + 3 * next + 8) >> 4)
          : x ? left : y ? top : 7
        const roughness = x && y
          ? Math.abs(top - corner) + Math.abs(left - corner) + Math.abs(next - top) + error : 9
        const context = bands[Math.min(16, roughness)] * 16 + prediction
        const level = tiles[t * 48 + 16 + y * 2 + (x >> 3)] >>> (4 * (x & 7)) & 15
        const symbol = context * 16 + level
        counts[symbol]++
        symbols[n++] = symbol
        error = Math.abs(level - prediction)
        corner = top
        left = above[x] = level
      }
    }
  }
}

// Give every observed index at least one slot. Assign rounding leftovers
// to the most common index, including when a whole context is unused.
function normalize(counts, freq, starts) {
  for (let row = 0; row < counts.length; row += 16) {
    let total = 0, best = row
    for (let i = row; i < row + 16; i++) {
      total += counts[i]
      if (counts[i] > counts[best]) best = i
    }
    let rest = RANGE
    for (let i = row; i < row + 16; i++) {
      if (counts[i]) freq[i] = Math.max(1, Math.floor(counts[i] * (RANGE - 16) / total))
      rest -= freq[i]
    }
    freq[best] += rest
    for (let i = row + 1; i < row + 16; i++) starts[i] = starts[i - 1] + freq[i - 1]
  }
}

// Start at the far end. As the decoder moves forward it can overwrite the
// header and then the consumed stream. Highly irregular fields can fall
// back to FLD6 if this encoding would overwrite even one unread word.
export function encodeIndices(tiles) {
  if (tiles.length !== TILES * 48) throw new Error("Unexpected tile count")
  const region = new Uint32Array(AREA / 8)
  const halves = new Uint16Array(region.buffer)
  const freq = halves.subarray(4, HEADER)
  const starts = new Uint16Array(freq.length)
  const counts = new Uint32Array(freq.length)
  const symbols = new Uint16Array(AREA)
  scan(tiles, symbols, counts)
  normalize(counts, freq, starts)
  let pos = halves.length, state = 65536
  for (let n = AREA - 1; n >= 0; n--) {
    if ((n & 7) === 7 && pos < (n + 1) / 4) return null
    const symbol = symbols[n], f = freq[symbol]
    if (state >= f * 1048576) {
      if (pos <= HEADER) return null
      halves[--pos] = state & 65535
      state >>>= 16
    }
    const q = Math.floor(state / f)
    state = q * RANGE + state - q * f + starts[symbol]
  }
  region[0] = pos
  region[1] = state
  return region
}
