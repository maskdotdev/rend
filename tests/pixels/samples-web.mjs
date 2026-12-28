// node tests/pixels/samples-web.mjs
// Each frame identifies itself in red. Green and blue distinguish all four corners.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { sampler } from "../../tools/pixels/pictures.mjs"
import { moth, tidy } from "./moth.mjs"
import { list, quad } from "./quads.mjs"

try {
  // Eight frames per GPU read, four, then one. Include short tails and a repeated frame.
  for (const [width, height] of [[320, 180], [640, 360], [1024, 600]]) {
    const project = moth(undefined, { width, height, presentation: { fragment: ["sample.frag"] } })
    writeFileSync(join(project.home, "sample.frag"), `vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    return vec4(float(data & 255u) / 255.0, step(0.5, uv), 1.0);
}
`)
    const pad = quad({ x: 4, y: 4, w: 1, h: 1 })
    const picture = id => {
      const face = quad({ x: width / 2, y: height / 2, w: width, h: height, kind: 128, color: id })
      const words = list({ width, height }, [...Array(id % 2 ? 65 : 1).fill(pad), face, pad])
      return Buffer.from(words.buffer).toString("base64")
    }
    const reader = await sampler(project, { xs: [0, width - 1], ys: [0, height - 1] })
    try {
      for (const ids of [[1, 2, 3, 4, 5, 6, 7, 8, 8, 10, 11, 12, 13], [14, 15]]) {
        const expected = ids.flatMap(id => [id, 0, 0, 255, id, 255, 0, 255, id, 0, 255, 255, id, 255, 255, 255])
        assert.deepEqual(await reader.sample(ids.map(picture)), Buffer.from(expected))
      }
      console.log(`ok: ${width} x ${height} WebGL samples in order, top to bottom`)
    } finally { await reader.close() }
  }
} finally { tidy() }
