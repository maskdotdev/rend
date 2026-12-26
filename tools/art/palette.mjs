// Writes an RGBA image as a PNG of at most 256 colors. A rendered atlas shrinks to about a quarter.
import { crc32, deflateSync } from "node:zlib"

const COLORS = 256

/** `data` is straight RGBA, as getImageData returns it. */
export function palettePng(data, width, height) {
  const spots = count(data)
  const colors = refine(spots, split(spots))
  const nearest = new Map(spots.map((s) => [s.key, s.near]))
  const rows = Buffer.alloc((width + 1) * height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) rows[y * (width + 1) + 1 + x] = nearest.get(key(data, i))
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 3, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("PLTE", Buffer.from(colors.flatMap((c) => c.slice(0, 3)))),
    chunk("tRNS", Buffer.from(colors.map((c) => c[3]))),
    chunk("IDAT", deflateSync(rows, { level: 9, memLevel: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

function chunk(name, body) {
  const out = Buffer.alloc(body.length + 12)
  out.writeUInt32BE(body.length, 0)
  out.write(name, 4, "latin1")
  body.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8)
  return out
}

// Colors that differ by less than the eye can see share a spot. Clear pixels are all one color.
function key(data, i) {
  const a = data[i + 3]
  return a < 4 ? 0 : (((data[i] >> 2) << 18) | ((data[i + 1] >> 2) << 12) | ((data[i + 2] >> 2) << 6) | (a >> 2)) + 1
}
function count(data) {
  const spots = new Map()
  for (let i = 0; i < data.length; i += 4) {
    const k = key(data, i)
    let s = spots.get(k)
    if (!s) spots.set(k, (s = { key: k, n: 0, sum: [0, 0, 0, 0], near: 0 }))
    s.n++
    if (k) for (let c = 0; c < 4; c++) s.sum[c] += data[i + c]
  }
  return [...spots.values()].map((s) => {
    const color = s.sum.map((v) => v / s.n)
    // Distance counts what reaches the screen, so faint pixels need fewer colors.
    const p = [color[0], color[1], color[2]].map((v) => (v * color[3]) / 255)
    return { ...s, color, p: [...p, color[3]], weight: Math.sqrt(s.n) }
  })
}
function spread(list) {
  let best = [0, 0]
  for (let c = 0; c < 4; c++) {
    let w = 0, m = 0, q = 0
    for (const s of list) { w += s.weight; m += s.weight * s.p[c]; q += s.weight * s.p[c] ** 2 }
    const v = q - (m * m) / w
    if (v > best[0]) best = [v, c]
  }
  return best
}
// Always halve the group of colors with the most variation left in it.
function split(spots) {
  const groups = [{ list: spots, worst: spread(spots) }]
  while (groups.length < COLORS) {
    groups.sort((a, b) => b.worst[0] - a.worst[0])
    const { list, worst: [v, c] } = groups[0]
    if (v <= 0) break
    let w = 0, m = 0
    for (const s of list) { w += s.weight; m += s.weight * s.p[c] }
    const parts = [list.filter((s) => s.p[c] <= m / w), list.filter((s) => s.p[c] > m / w)]
    if (!parts[0].length || !parts[1].length) break
    groups.splice(0, 1, ...parts.map((list) => ({ list, worst: spread(list) })))
  }
  return groups.map((g) => middle(g.list))
}
function middle(list) {
  const at = [0, 0, 0, 0]
  let w = 0
  for (const s of list) { w += s.weight; for (let c = 0; c < 4; c++) at[c] += s.weight * s.p[c] }
  return at.map((v) => v / w)
}
function refine(spots, centers) {
  for (let round = 0; round < 6; round++) {
    for (const s of spots) {
      let least = Infinity
      for (let i = 0; i < centers.length; i++) {
        const c = centers[i]
        const d = (s.p[0] - c[0]) ** 2 + (s.p[1] - c[1]) ** 2 + (s.p[2] - c[2]) ** 2 + (s.p[3] - c[3]) ** 2
        if (d < least) { least = d; s.near = i }
      }
    }
    const lists = centers.map(() => [])
    for (const s of spots) lists[s.near].push(s)
    centers = centers.map((c, i) => (lists[i].length ? middle(lists[i]) : c))
  }
  return centers.map(([r, g, b, a]) => [...[r, g, b].map((v) => (a > 0 ? Math.min(255, Math.round((v * 255) / a)) : 0)), Math.round(a)])
}
