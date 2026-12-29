// node tests/games/bell/art.mjs draws the atlas beside it, from plain shapes.
import { writeFileSync } from "node:fs"
import { encodePng } from "../../../tools/lib/png.mjs"
const W = 128, H = 64, data = Buffer.alloc(W * H * 4)
const put = (x, y, rgb, a = 255) => { if (x >= 0 && y >= 0 && x < W && y < H) data.set([...rgb, a], (y * W + x) * 4) }
const fill = (x0, y0, w, h, inside) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = inside(x + .5, y + .5); if (c) put(x0 + x, y0 + y, c) } }
// Bell, 48 x 48 at 0,0. Its hook is at the top in the middle.
fill(0, 0, 48, 48, (x, y) => {
  const d = Math.abs(x - 24)
  if (y < 6) return d < 3 ? [92, 74, 52] : null
  if (y > 41) return (x - 24) ** 2 + (y - 42) ** 2 < 25 ? [120, 82, 40] : null
  const half = y > 36 ? 21 : 9 + 9 * ((y - 6) / 30) ** 1.6
  if (d > half) return null
  const light = x < 24 - half * .35 ? 1.18 : x > 24 + half * .45 ? .7 : 1
  const base = y > 36 ? [201, 146, 58] : y > 31 && y < 34 ? [160, 108, 42] : [226, 172, 74]
  return base.map(v => Math.min(255, Math.round(v * light)))
})
// Hammer, 24 x 64 at 48,0. It is held at the bottom in the middle.
fill(48, 0, 24, 64, (x, y) => {
  if (y > 2 && y < 18) return x < 3 || x > 21 ? [150, 160, 176] : y < 7 ? [128, 138, 156] : [98, 106, 126]
  return y >= 18 && Math.abs(x - 12) < 2.2 ? (x < 12 ? [150, 104, 64] : [116, 78, 46]) : null
})
// A star that opens and goes out, four pictures of 16 x 16 at 72,0 and an empty one after them.
for (const [i, [long, thin]] of [[4, 2.5], [8, 2.2], [7.5, 1.2], [5, .7]].entries()) fill(72 + i % 3 * 16, Math.floor(i / 3) * 16, 16, 16, (x, y) => {
  const a = Math.abs(x - 8), b = Math.abs(y - 8)
  return a / long + b / thin < 1 || b / long + a / thin < 1 ? (a + b < 3 ? [255, 255, 244] : [255, 222, 130]) : null
})
// A flame, three pictures of 16 x 16 at 72,32.
for (const [i, lean] of [-1.5, 0.3, 1.6].entries()) fill(72 + i * 16, 32, 16, 16, (x, y) => {
  const up = (15 - y) / 13, mid = 8 + lean * up * up * 1.8, half = up < 0 || up > 1 ? 0 : 4.4 * Math.sin(Math.PI * Math.min(1, up * .8 + .18))
  return Math.abs(x - mid) < half ? (Math.abs(x - mid) < half * .45 && up < .6 ? [255, 244, 190] : [255, 158, 62]) : null
})
writeFileSync(new URL("atlas.png", import.meta.url), encodePng({ width: W, height: H, data }))
