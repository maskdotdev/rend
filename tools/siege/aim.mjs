// Exact crowds on the agent's 42 × 18 targeting grid. On any row a living
// fighter contributes to a single contiguous range of aim points. Add the two
// ends of the range, then sweep the row once. Scores count affected fighters,
// breaking ties by the sum of squared distances, then the earliest point.
const columns = 42, rows = 18, left = 196, top = 160
const shift = 5, step = 1 << shift
const width = columns + 1 // absorbs a range ending at the right edge
const reach = radius => Int16Array.from({ length: radius + 1 },
  (_, dy) => Math.floor(Math.sqrt(radius * radius - dy * dy)))

const rally = reach(150), fire = reach(105)

// One scratch area per session. Float64 holds all the integer sums exactly,
// including 6,000 invaders at the far edge (their sum of x² exceeds 32 bits).
export function makeSurvey(layout, start) {
  const cells = new Float64Array(rows * width * 3)
  function team(s, first, end, span) {
    cells.fill(0)
    const radius = span.length - 1
    let living = 0
    for (let id = first, u = start + first * layout.stride; id < end; ++id, u += layout.stride) {
      if (!layout.hp(s, u)) continue
      ++living
      const x = layout.x(s, u) - left, y = layout.y(s, u) - top
      const y0 = Math.max(0, (y - radius + step - 1) >> shift)
      const y1 = Math.min(rows - 1, (y + radius) >> shift)
      for (let j = y0; j <= y1; ++j) {
        const dy = y - j * step
        const h = span[Math.abs(dy)]
        const x0 = Math.max(0, (x - h + step - 1) >> shift)
        const x1 = Math.min(columns - 1, (x + h) >> shift)
        if (x0 > x1) continue
        const a = (j * width + x0) * 3, b = (j * width + x1 + 1) * 3
        const square = x * x + dy * dy
        cells[a]++
        cells[a + 1] += x
        cells[a + 2] += square
        cells[b]--
        cells[b + 1] -= x
        cells[b + 2] -= square
      }
    }

    const best = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    const spread = [0, 0, 0]
    for (let j = 0; j < rows; ++j) {
      let count = 0, sumX = 0, squares = 0
      for (let i = 0, k = j * width * 3; i < columns; ++i, k += 3) {
        count += cells[k]
        sumX += cells[k + 1]
        squares += cells[k + 2]
        const px = i * step, x = left + px
        const part = x < 420 ? 0 : x < 960 ? 1 : 2
        const winner = best[part]
        if (count === 0 || count < winner[2]) continue
        // Sum of (x - px)² + dy² for the fighters in range.
        const distance = squares - px * (2 * sumX - px * count)
        if (count > winner[2] || distance < spread[part]) {
          winner[0] = x
          winner[1] = top + j * step
          winner[2] = count
          spread[part] = distance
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
