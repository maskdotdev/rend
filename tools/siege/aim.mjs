// Exact crowds on the agent's 42 × 18 targeting grid. On any row a living
// fighter contributes to a single contiguous range of aim points. Mark the two
// ends of the range, then sweep the row once. Scores count affected fighters,
// breaking ties by the sum of squared distances, then the earliest point.
// Only a tie needs distances. Revisit the rows between its first and last winners.
const columns = 42, rows = 18, left = 196, top = 160
const shift = 5, step = 1 << shift, right = (columns - 1) * step
// A fighter in reach of the grid is at most 150 px outside it, so its range ends
// at most 300 px outside. These spare columns take both ends without clamping.
const pad = 10, width = 64
// Half the width of the circle at each dy from -radius to radius.
const reach = radius => Int16Array.from({ length: 2 * radius + 1 },
  (_, i) => Math.floor(Math.sqrt(radius * radius - (i - radius) ** 2)))

const rally = reach(150), fire = reach(105)
const sector = x => x < 420 ? 0 : x < 960 ? 1 : 2

// One scratch area per session, 22.5 KiB. Float64 holds the integer sums exactly,
// since a large crowd's sum of x² exceeds 32 bits.
export function makeSurvey(layout, start) {
  const cells = new Int32Array(rows * width)
  const sums = new Float64Array(rows * width * 2)

  // Count each range with two integer writes. If the range is empty
  // the two cancel. Keep the distance work out of this inner loop.
  function count(s, first, end, span) {
    const radius = span.length >> 1
    let living = 0
    cells.fill(0)
    const stop = start + end * layout.stride
    for (let u = start + first * layout.stride; u < stop; u += layout.stride) {
      if (!layout.hp(s, u)) continue
      ++living
      const x = layout.x(s, u) - left, y = layout.y(s, u) - top
      if (x < -radius || x > right + radius) continue
      const y0 = Math.max(0, (y - radius + step - 1) >> shift)
      const y1 = Math.min(rows - 1, (y + radius) >> shift)
      const from = x + pad * step + step - 1
      const last = y1 * width
      for (let row = y0 * width, r = y + radius - y0 * step; row <= last; row += width, r -= step) {
        // ceil((x - h) / step) through floor((x + h) / step), inclusive.
        const h = span[r]
        cells[row + ((from - h) >> shift)]++
        cells[row + ((from + 1 + h) >> shift)]--
      }
    }
    return living
  }

  // The same ranges on rows lo to hi, carrying x and x² + dy² for the tie-break.
  function weigh(s, first, end, span, lo, hi) {
    const radius = span.length >> 1
    sums.fill(0)
    const stop = start + end * layout.stride
    for (let u = start + first * layout.stride; u < stop; u += layout.stride) {
      if (!layout.hp(s, u)) continue
      const x = layout.x(s, u) - left, y = layout.y(s, u) - top
      if (x < -radius || x > right + radius) continue
      const y0 = Math.max(lo, (y - radius + step - 1) >> shift)
      const y1 = Math.min(hi, (y + radius) >> shift)
      const from = x + pad * step + step - 1
      const last = y1 * width
      for (let row = y0 * width, r = y + radius - y0 * step; row <= last; row += width, r -= step) {
        const h = span[r], dy = r - radius
        const a = (row + ((from - h) >> shift)) * 2
        const b = (row + ((from + 1 + h) >> shift)) * 2
        const square = x * x + dy * dy
        sums[a] += x
        sums[a + 1] += square
        sums[b] -= x
        sums[b + 1] -= square
      }
    }
  }

  function team(s, first, end, span) {
    const living = count(s, first, end, span)
    const best = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    const tied = [-1, -1, -1] // the last row that equals each sector's best
    for (let j = 0; j < rows; ++j) {
      let n = 0
      for (let c = 0, k = j * width; c < pad + columns; ++c, ++k) {
        n += cells[k]
        cells[k] = n // the tie-break reads the counts back
        if (c < pad || n === 0) continue
        const x = left + (c - pad) * step, part = sector(x), winner = best[part]
        if (n > winner[2]) {
          winner[0] = x
          winner[1] = top + j * step
          winner[2] = n
          tied[part] = -1
        } else if (n === winner[2]) tied[part] = j
      }
    }

    let lo = rows, hi = -1
    for (let part = 0; part < 3; ++part) {
      if (tied[part] < 0) continue
      lo = Math.min(lo, (best[part][1] - top) >> shift)
      hi = Math.max(hi, tied[part])
    }
    if (hi >= 0) {
      weigh(s, first, end, span, lo, hi)
      const spread = [Infinity, Infinity, Infinity]
      for (let j = lo; j <= hi; ++j) {
        let sumX = 0, squares = 0
        for (let c = 0, k = j * width; c < pad + columns; ++c, ++k) {
          sumX += sums[2 * k]
          squares += sums[2 * k + 1]
          if (c < pad) continue
          const px = (c - pad) * step, x = left + px
          const part = sector(x), winner = best[part], n = cells[k]
          if (tied[part] < 0 || n !== winner[2]) continue
          // Sum of (x - px)² + dy² for the fighters in range.
          const distance = squares - px * (2 * sumX - px * n)
          if (distance < spread[part]) {
            winner[0] = x
            winner[1] = top + j * step
            spread[part] = distance
          }
        }
      }
    }
    return { living, crowds: best.filter(p => p[2]) }
  }

  return s => {
    const guards = team(s, 0, layout.guards, rally)
    const beasts = team(s, layout.guards, layout.count, fire)
    return {
      living: { guards: guards.living, beasts: beasts.living },
      crowds: { guards: guards.crowds, beasts: beasts.crowds },
    }
  }
}
