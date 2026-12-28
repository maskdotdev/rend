import assert from "node:assert/strict"
import test from "node:test"
import { fontDistances } from "../tools/export/resolver.mjs"
import { glyphBatch } from "../tools/art/font.mjs"

// Deliberately exhaustive. Check the four center samples against every
// opposite-color cell, independent of the run and column implementation.
test("Blood preserves signed distances for both sampling rates in a mixed batch", () => {
  const batch = glyphBatch(), cases = []
  for (const fine of [8, 16]) for (const kind of ["empty", "solid", "diagonal", "hole", "specks"]) {
    const w = 5, h = 4, width = w * fine, height = h * fine
    const data = Buffer.alloc(4 * width * height)
    const ink = (x, y) => kind === "solid" || kind === "diagonal" && x * 3 > y * 5 ||
      kind === "hole" && Math.hypot(x - width / 2, y - height / 2) > 11 ||
      kind === "specks" && (x * 23 + y * 17) % 71 === 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      data[(y * width + x) * 4 + 3] = ink(x, y) ? 128 : 127
    }
    const expected = new Uint8Array(w * h)
    for (let i = 0; i < expected.length; i++) {
      let sum = 0
      for (const dy of [-1, 0]) for (const dx of [-1, 0]) {
        const cx = (i % w + 0.5) * fine + dx, cy = (Math.floor(i / w) + 0.5) * fine + dy
        const inside = ink(cx, cy)
        let best = Infinity
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (ink(x, y) !== inside) best = Math.min(best, (cx - x) ** 2 + (cy - y) ** 2)
        }
        sum += (inside ? 1 : -1) * (Math.sqrt(best) - 0.5)
      }
      expected[i] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + sum / (32 * fine))))
    }
    cases.push([batch.add(data, w, h, fine), expected])
  }
  batch.flush()
  for (const [got, wanted] of cases) assert.deepEqual(got, wanted)
  assert.throws(() => fontDistances(Buffer.alloc(11)), /Incomplete glyph header/)
  assert.throws(() => fontDistances(Buffer.alloc(12)), /Invalid glyph size/)
})
