import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { palettePng } from "../tools/art/palette.mjs"
import { decodePng } from "../tools/lib/png.mjs"

// Straight pixels from the previous JS quantizer, independent of the
// compressor. These include transparent bins, exact ties and >256 spots.
const golden = [
  "5c157fb7d492c6a027b8c08338a61358a9d0fd7b15564ae4765edb98e75a5f27",
  "79ff5bd4af021ad30e023d108ddc878041dafb8367b75da3c7aed53cb32fef19",
  "fe9a9564ce4c0205314941554a0069a0e8c477bb29f4c831fa04de46dcfa78f6"
]
test("Blood indexed PNGs retain the fitted palette and every pixel", () => {
  for (const [n, expected] of golden.entries()) {
    const data = Buffer.alloc(4 * 73 * 43)
    for (let i = 0; i < 73 * 43; i++) {
      data.set(n === 0 ? [i, 2, 3, i % 4] : n === 1 ? [i % 4 * 80, 42, 6, 255] : [i * 23, i * i, i % 91 * 7, i >> 4], i * 4)
    }
    const bytes = palettePng(data, 73, 43)
    assert.equal(bytes[25], 3)
    assert.deepEqual(palettePng(data, 73, 43), bytes)
    const image = decodePng(bytes)
    assert.equal(createHash("sha256").update(image.data).digest("hex"), expected)
  }
  assert.throws(() => palettePng(Buffer.alloc(3), 1, 1), /Invalid palette image dimensions/)
})
