import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { stampLetters } from "../tools/art/letters.mjs"

for (const [area, digest] of [
  [{ w: 20, h: 27, columns: 18 }, "1aa81f3e82266379dad83a40434da4520a13d040e9f5dec78dde1b9d8e631f8d"],
  [{ w: 22, h: 29, columns: 6, family: "fira-sans", weight: 800 }, "d29bbbe1509be303e413f4aead341c96e3b448e3e6048ebbac1db813dfe70999"],
]) test("outlined capitals preserve measured advances and stay inside " + area.w + "px cells", () => {
  const { w, h, columns } = area
  const width = w * columns + 4, height = h * Math.ceil(59 / columns) + 6
  const image = { width, height, data: Buffer.alloc(width * height * 4, 93) }
  const source = stampLetters(image, { ...area, x: 0, y: 0 })
  assert.equal(createHash("sha256").update(source).digest("hex"), digest)
  const ink = new Set(), border = new Set()
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    if (x >= width - 4 || y >= height - 6) {
      assert.equal(image.data.readUInt32LE(i), 0x5d5d5d5d)
      continue
    }
    const cell = Math.floor(y / h) * columns + Math.floor(x / w)
    if (!cell || cell >= 59) assert.equal(image.data.readUInt32LE(i), 0)
    if (image.data[i + 3] > 100) (image.data[i] > 100 ? ink : border).add(cell)
  }
  assert.equal(ink.size, 58)
  assert.equal(border.size, 58)
  const first = Buffer.from(image.data)
  stampLetters(image, { ...area, x: 0, y: 0 })
  assert.deepEqual(image.data, first)
  assert.throws(() => stampLetters(image, { ...area, x: 5, y: 0 }), /do not fit/)
})
