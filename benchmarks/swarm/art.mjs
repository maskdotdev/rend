// Paints the four wing beats of a bird and writes assets/atlas.png. Every picture is 32 x 32 texels with 8 empty ones
// around it, which its copies of an eighth of the size need.
import { writeFileSync } from "node:fs"
import { encodePng } from "../../tools/lib/png.mjs"

const width = 192, height = 48, data = Buffer.alloc(width * height * 4), SUB = 8
const inside = (right, down, beat) => {
  // Up to 0.85, so the outer texels of the source stay empty and a turned bird has a soft edge.
  const x = right / 0.88, y = down / 0.88
  // Facing right, from -1 to 1. A slim body, a tail and two wings that open and close.
  const body = (x / 0.72) ** 2 + (y / 0.13) ** 2 < 1
  const tail = x < -0.5 && x > -0.95 && Math.abs(y) < (-0.4 - x) * 0.42
  const span = [0.92, 0.66, 0.34, 0.66][beat], back = Math.abs(y) * 0.75
  const wing = Math.abs(y) < span && x < 0.3 - back && x > -0.12 - back * 0.55
  return body || tail || wing
}
for (let beat = 0; beat < 4; beat++) for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
  let hit = 0
  for (let i = 0; i < SUB * SUB; i++) hit += inside((x + (i % SUB + 0.5) / SUB) / 16 - 1, (y + (Math.floor(i / SUB) + 0.5) / SUB) / 16 - 1, beat)
  const light = 205 + Math.round(50 * (1 - Math.abs(y - 15.5) / 16)), at = ((y + 8) * width + x + 8 + beat * 48) * 4
  if (hit) data.set([light, light, light, Math.round(hit / SUB / SUB * 255)], at)
}
writeFileSync(new URL("assets/atlas.png", import.meta.url), encodePng({ width, height, data, channels: 4 }))
