// Finds flashing that WCAG 2.3.1 does not allow. https://www.w3.org/TR/WCAG22/#dfn-general-flash-and-red-flash-thresholds
//
// A flash is a pair of opposing changes. A general one changes the relative luminance by at least 0.1 with the darker
// side below 0.8. A red one goes to or from a saturated red and moves more than 0.2 in the CIE 1976 diagram. More than
// three within a second fail when they cover over a quarter of any 341 × 256 pixels, on a picture 1024 pixels wide.
//
// The picture becomes a grid of cells, each the mean of up to nine pixels. That also forgives fine patterns. A cell
// counts once it has flashed too often itself and changes the same way as the others. Sparks that cross many places one
// after another are busy, and no flash.
const SCREEN = 1024, COLUMNS = 64, SECOND = 60, CHANGES = 7 // three flashes are six changes
const TOGETHER = 3 // ticks within which cells change at once
const linear = Float32Array.from({ length: 256 }, (_, i) => i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4)

/** Returns a function that takes the next frame as RGBA bytes. It answers with the first flashing it finds. It never reads
 *  a pixel outside the columns and rows in its `spots`, { xs, ys }, so a host need not draw the others. */
export function flashes({ width, height }) {
  const columns = Math.min(COLUMNS, width), size = SCREEN / columns // of a cell on that screen
  const rows = Math.max(1, Math.min(height, Math.round(columns * height / width)))
  const cells = columns * rows, across = Math.min(columns, Math.round(341 / size)), down = Math.min(rows, Math.round(256 / size))
  const enough = 341 * 256 / 4 / (size * SCREEN * height / width / rows) // cells
  const places = (count, of) => Array.from({ length: count }, (_, index) => {
    const from = Math.floor(index * of / count), to = Math.max(from + 1, Math.floor((index + 1) * of / count))
    return [...new Set([1, 3, 5].map(part => from + Math.floor((to - from) * part / 6)))]
  })
  const xs = places(columns, width), ys = places(rows, height)
  const samples = Array.from({ length: cells }, (_, cell) => ys[Math.floor(cell / columns)].flatMap(y => xs[cell % columns].map(x => 4 * (y * width + x))))
  // Each cell remembers the ticks of its last changes, the oldest at `next`.
  const [general, red] = ["general", "red"].map(name => ({
    name, state: new Uint8Array(cells), when: new Int32Array(cells * CHANGES).fill(-SECOND), next: new Uint8Array(cells),
  }))
  // The brightest and darkest since the last change, and the last color on each side of red.
  const high = new Float32Array(cells), low = new Float32Array(cells)
  const chroma = [0, 1].map(() => new Float32Array(cells * 2)), sum = new Int32Array((columns + 1) * (rows + 1))
  let tick = -1

  function change(kind, cell, state) {
    kind.state[cell] = state
    kind.when[cell * CHANGES + kind.next[cell]] = tick
    kind.next[cell] = (kind.next[cell] + 1) % CHANGES
  }

  function look(cell, r, g, b) {
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b, total = r + g + b
    const X = 0.4124 * r + 0.3576 * g + 0.1805 * b, Z = 0.0193 * r + 0.1192 * g + 0.9505 * b, d = X + 15 * light + 3 * Z
    // Nearly black has no color to speak of, so it counts as neutral.
    const dark = total < 0.02, u = dark ? 0.1978 : 4 * X / d, v = dark ? 0.4683 : 9 * light / d
    const saturated = !dark && r / total >= 0.8 ? 1 : 0
    if (!tick) {
      high[cell] = low[cell] = light
      red.state[cell] = saturated
      for (const side of chroma) { side[2 * cell] = u; side[2 * cell + 1] = v }
      general.state[cell] = 2 // either way
      return
    }
    high[cell] = Math.max(high[cell], light)
    low[cell] = Math.min(low[cell], light)
    if (general.state[cell] !== 1 && light - low[cell] >= 0.1 && low[cell] < 0.8) {
      change(general, cell, 1)
      high[cell] = light
    } else if (general.state[cell] !== 0 && high[cell] - light >= 0.1 && light < 0.8) {
      change(general, cell, 0)
      low[cell] = light
    }
    const now = red.state[cell], other = chroma[1 - now]
    if (saturated === now) { chroma[now][2 * cell] = u; chroma[now][2 * cell + 1] = v }
    else {
      const from = chroma[now], moved = Math.hypot(u - from[2 * cell], v - from[2 * cell + 1])
      if (moved <= 0.2) return
      change(red, cell, saturated)
      other[2 * cell] = u
      other[2 * cell + 1] = v
    }
  }

  // Finds a window where too many cells made their last few changes within a second and the latest together.
  function gather({ name, state, when, next }, way) {
    let most = 0
    for (let y = 0; y < rows; y++) for (let x = 0, line = 0; x < columns; x++) {
      const cell = y * columns + x
      line += Number(state[cell] === way && when[cell * CHANGES + next[cell]] > tick - SECOND &&
        when[cell * CHANGES + (next[cell] + CHANGES - 1) % CHANGES] > tick - TOGETHER)
      most = Math.max(most, sum[(y + 1) * (columns + 1) + x + 1] = sum[y * (columns + 1) + x + 1] + line)
    }
    if (most <= enough) return
    for (let y = 0; y + down <= rows; y++) for (let x = 0; x + across <= columns; x++) {
      const top = y * (columns + 1) + x, bottom = top + down * (columns + 1)
      const area = sum[bottom + across] - sum[bottom] - sum[top + across] + sum[top]
      if (area > enough) {
        return { kind: name, from: Math.max(0, tick - SECOND + 1), to: tick, share: area / (across * down),
          x: Math.round(x * width / columns), y: Math.round(y * height / rows) }
      }
    }
  }

  function judge(bytes) {
    tick++
    for (let cell = 0; cell < cells; cell++) {
      let r = 0, g = 0, b = 0
      const spots = samples[cell], count = spots.length
      for (let i = 0; i < count; i++) { const at = spots[i]; r += linear[bytes[at]]; g += linear[bytes[at + 1]]; b += linear[bytes[at + 2]] }
      look(cell, r / count, g / count, b / count)
    }
    return gather(general, 1) ?? gather(general, 0) ?? gather(red, 1) ?? gather(red, 0)
  }
  return Object.assign(judge, { spots: { xs: xs.flat(), ys: ys.flat() } })
}
