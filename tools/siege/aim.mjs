// Exact crowds on the agent's 42 × 18 targeting grid. On any row a living
// fighter contributes to a single contiguous range of aim points. Mark the two
// ends of the range, then sweep the row once. Scores count affected fighters,
// breaking ties by the sum of squared distances, then the earliest point.
// Only a tie needs distances. Revisit the rows between its first and last winners.
const columns = 42, rows = 18, left = 196, top = 160
const shift = 5, step = 1 << shift, right = (columns - 1) * step
// A fighter in reach of the grid is at most 150 px outside it, so its range ends
// at most 300 px outside. Pad for nine extra rows on each side and
// room for both range ends, including the cell just past the right end.
const pad = 10, width = 64, margin = 9
// Half the width of the circle at each dy from -radius to radius.
const reach = radius => Int16Array.from({ length: 2 * radius + 1 },
  (_, i) => Math.floor(Math.sqrt(radius * radius - (i - radius) ** 2)))

const rally = reach(150), fire = reach(105)
const sector = x => x < 420 ? 0 : x < 960 ? 1 : 2

// One scratch area per session, 27 KiB. Float64 holds the integer sums exactly,
// since a large crowd's sum of x² exceeds 32 bits.
export function makeSurvey(layout, start) {
  const cells = new Int32Array((rows + 2 * margin) * width)
  const sums = new Float64Array(rows * width * 2)

  // Mark the inclusive interval ceil((x - h) / step) .. floor((x + h) / step).
  // The caller has already added the padding and step - 1 to x.
  function mark(row, from, h) {
    cells[row + ((from - h) >> shift)]++
    cells[row + ((from + 1 + h) >> shift)]--
  }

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
      if (x < -radius || x > right + radius || y < -radius || y > (rows - 1) * step + radius) continue
      const firstRow = (y - radius + step - 1) >> shift
      const row = (firstRow + margin) * width
      const from = x + pad * step + step - 1
      // r measures the remaining distance from this row to the bottom
      // of the circle. At 32 px spacing, a 210 px diameter covers 6 or
      // 7 rows. A 300 px diameter covers 9 or 10. Unrolling these short
      // runs removes a loop branch per row per living fighter.
      const r = y + radius - firstRow * step
      mark(row, from, span[r])
      mark(row + width, from, span[r - step])
      mark(row + 2 * width, from, span[r - 2 * step])
      mark(row + 3 * width, from, span[r - 3 * step])
      mark(row + 4 * width, from, span[r - 4 * step])
      mark(row + 5 * width, from, span[r - 5 * step])
      if (r >= 6 * step) mark(row + 6 * width, from, span[r - 6 * step])
      if (span === rally) {
        mark(row + 7 * width, from, span[r - 7 * step])
        mark(row + 8 * width, from, span[r - 8 * step])
        if (r >= 9 * step) mark(row + 9 * width, from, span[r - 9 * step])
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
      for (let c = 0, k = (j + margin) * width; c < pad + columns; ++c, ++k) {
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
          const part = sector(x), winner = best[part], n = cells[k + margin * width]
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
