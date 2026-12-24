// Each 16 × 16 patch carries its own 16 colors. Choose the split that removes
// the most squared error, then refine the clusters by nearest color. All
// decisions are made here once. The players only have to look up a nibble.
const SIDE = 16, COLORS = 16, AREA = SIDE * SIDE
const channel = () => new Int32Array(AREA)
// Penalize an error in brightness as well as independent channel errors.
// The squared terms also work on weighted sums when choosing a split.
const energy = (r, g, b) => 12 * (r * r + g * g + b * b) + (r + 2 * g + b) ** 2
const luma = c => (77 * (c & 255) + 150 * (c >> 8 & 255) + 29 * (c >> 16 & 255)) >> 8

// Store only RGB. Each tile has three runs of 16 channel values, in order of
// brightness. Neighboring entries are close, so deflate the differences.
// The first color is relative to the first color of the previous tile.
export function storeTerrain(tiles, colors, indices) {
  const channels = new Uint8Array(colors.buffer, colors.byteOffset, colors.byteLength)
  const above = new Uint8Array(SIDE)
  for (let t = 0; t < tiles.length / 48; t++) {
    const base = t * 48
    for (let channel = 0; channel < 3; channel++) {
      let previous = t ? tiles[base - 48] >>> (channel * 8) & 255 : 0
      for (let i = 0; i < COLORS; i++) {
        const value = tiles[base + i] >>> (channel * 8) & 255
        channels[base + channel * COLORS + i] = value - previous
        previous = value
      }
    }
    // Predict each index from the left, top and the difference across
    // their shared corner. The residual always fits in four bits modulo 16.
    for (let y = 0; y < SIDE; y++) {
      let left = 0, corner = 0
      for (let half = 0; half < 2; half++) {
        const row = y * 2 + half
        const code = tiles[base + COLORS + row]
        let packed = 0
        for (let k = 0; k < 8; k++) {
          const x = half * 8 + k
          const gradient = (6 * left + 5 * above[x] - 3 * corner + 4) >> 3
          const predicted = !y ? left : !x ? above[x] : Math.min(15, Math.max(0, gradient))
          corner = above[x]
          const index = code >>> (k * 4) & 15
          packed |= ((index - predicted) & 15) << (k * 4)
          left = above[x] = index
        }
        indices[t * 32 + row] = packed
      }
    }
  }
}

export function encodeTerrain(pixels, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width % SIDE || height % SIDE || pixels.length !== width * height) {
    throw new Error("Terrain needs complete 16 × 16 tiles")
  }
  const result = new Uint32Array(pixels.length / AREA * 48)
  const r = channel(), g = channel(), b = channel(), y = channel(), weights = channel()
  const axes = [y, g, r, b]
  const group = channel(), members = channel(), cut = channel(), axis = channel()
  const gain = new Float64Array(COLORS)
  const totalR = channel(), totalG = channel(), totalB = channel(), count = channel()
  const pr = channel(), pg = channel(), pb = channel(), order = Array.from({ length: COLORS }, (_, i) => i)
  const slot = channel()

  // Try every distinct threshold along each axis in a single sweep. Histograms
  // count pixels, so a common tone has more influence than an isolated speck.
  function plan(color) {
    let size = 0, red = 0, green = 0, blue = 0, mass = 0
    for (let i = 0; i < AREA; i++) {
      if (group[i] !== color) continue
      members[size++] = i
      red += r[i] * weights[i]
      green += g[i] * weights[i]
      blue += b[i] * weights[i]
      mass += weights[i]
    }
    gain[color] = 0
    if (size < 2) return
    const before = energy(red, green, blue) / mass
    for (let a = 0; a < axes.length; a++) {
      let low = 255, high = 0
      for (let k = 0; k < size; k++) {
        const i = members[k], at = axes[a][i]
        low = Math.min(low, at)
        high = Math.max(high, at)
        totalR[at] += r[i] * weights[i]
        totalG[at] += g[i] * weights[i]
        totalB[at] += b[i] * weights[i]
        count[at] += weights[i]
      }
      let rr = 0, gg = 0, bb = 0, n = 0
      for (let j = low; j <= high; j++) {
        if (!count[j]) continue
        rr += totalR[j]
        gg += totalG[j]
        bb += totalB[j]
        n += count[j]
        totalR[j] = totalG[j] = totalB[j] = count[j] = 0
        if (n === mass) break
        const saved = energy(rr, gg, bb) / n + energy(red - rr, green - gg, blue - bb) / (mass - n) - before
        if (saved > gain[color]) {
          gain[color] = saved
          axis[color] = a
          cut[color] = j
        }
      }
    }
  }

  function fit() {
    group.fill(0)
    plan(0)
    let size = 1
    for (; size < COLORS; size++) {
      let best = 0
      for (let i = 1; i < size; i++) if (gain[i] > gain[best]) best = i
      if (!gain[best]) break
      const values = axes[axis[best]]
      for (let i = 0; i < AREA; i++) if (group[i] === best && values[i] > cut[best]) group[i] = size
      plan(best)
      plan(size)
    }
    // If a further split could help, the tile already needs approximating.
    // Fit on even steps so the channel deltas compress better. Leave tiles
    // with at most 16 colors exact, including odd channel values.
    const step = size === COLORS && gain.some(value => value > 0) ? 2 : 1
    for (let pass = 0; pass < 10; pass++) {
      for (let i = 0; i < AREA; i++) {
        const k = group[i]
        totalR[k] += r[i] * weights[i]
        totalG[k] += g[i] * weights[i]
        totalB[k] += b[i] * weights[i]
        count[k] += weights[i]
      }
      for (let k = 0; k < size; k++) {
        if (!count[k]) continue
        const scale = count[k] * step
        pr[k] = Math.min(255, step * Math.round(totalR[k] / scale))
        pg[k] = Math.min(255, step * Math.round(totalG[k] / scale))
        pb[k] = Math.min(255, step * Math.round(totalB[k] / scale))
        totalR[k] = totalG[k] = totalB[k] = count[k] = 0
      }
      let changed = false
      for (let i = 0; i < AREA; i++) {
        let best = 0, error = Infinity
        for (let k = 0; k < size; k++) {
          const cost = energy(r[i] - pr[k], g[i] - pg[k], b[i] - pb[k])
          if (cost < error) { best = k; error = cost }
        }
        if (group[i] !== best) { group[i] = best; changed = true }
      }
      if (!changed) break
    }
    for (let k = size; k < COLORS; k++) { pr[k] = pr[0]; pg[k] = pg[0]; pb[k] = pb[0] }
  }

  let base = 0
  for (let top = 0; top < height; top += SIDE) {
    for (let left = 0; left < width; left += SIDE) {
      for (let i = 0; i < AREA; i++) {
        const x = left + (i & 15), row = top + (i >> 4), at = row * width + x, c = pixels[at]
        if (c >>> 24 !== 255) throw new Error("Terrain must be opaque")
        r[i] = c & 255
        g[i] = c >> 8 & 255
        b[i] = c >> 16 & 255
        y[i] = luma(c)
        // Give smooth regions a stronger vote. The neighborhood crosses tile boundaries.
        const diff = j => Math.abs(y[i] - luma(pixels[at + j]))
        const activity = diff(x ? -1 : 0) + diff(x + 1 < width ? 1 : 0) +
          diff(row ? -width : 0) + diff(row + 1 < height ? width : 0)
        weights[i] = activity < 16 ? 10 : activity < 32 ? 6 : activity < 80 ? 5 : 4
      }
      fit()
      const tone = i => pr[i] * 3 + pg[i] * 6 + pb[i]
      order.sort((a, b) => tone(a) - tone(b) || a - b)
      for (let i = 0; i < COLORS; i++) {
        const k = order[i]
        slot[k] = i
        result[base + i] = 0xff000000 | pb[k] << 16 | pg[k] << 8 | pr[k]
      }
      for (let i = 0; i < AREA; i++) result[base + 16 + (i >> 3)] |= slot[group[i]] << (i % 8 * 4)
      base += 48
    }
  }
  return result
}
