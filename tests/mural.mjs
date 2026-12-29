import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { packMural, packMurals } from "../tools/lib/mural.mjs"
import { muralWords } from "../tools/export/resolver.mjs"

// Digests from the original JS DCT, before implementation in Blood.
const references = [
  [1, 1, 100, {}, "6a904bdd2e02a20d3d07fe4e8cb1a5b036149a79c55b2b9e20dab9b6bae7cf34"],
  [33, 15, 32, {}, "621c8e60bffe204a34d50b9f9a4982c63ac285a70b67a14038ad8f95cdc064f6"],
  [201, 100, 74.5, { chromaQuality: 41, lumaMargin: 0.16, chromaMargin: 0.23 },
    "c8b7c910214a9eef269711923d995c900d0df681b4d4dd562d9743a60c96774c"],
  [480, 270, 82, {}, "462dea603ef7694b68961ff6cb1b32de568d6b00bc167654eadcd9760a8df5ee"]
]
test("Blood mural coefficients, zero runs and edge padding match the original encoder", () => {
  for (const [w, h, q, tuning, expected] of references) {
    const pixels = Buffer.alloc(4 * w * h)
    for (let i = 0; i < w * h; i++) pixels.set([i * 13, i % 83 * 3, i * i, 127], i * 4)
    const words = packMural(pixels, w, h, q, tuning)
    const bytes = Buffer.alloc(words.byteLength)
    words.forEach((word, i) => bytes.writeUInt32LE(word, i * 4))
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected)
    const dark = Buffer.alloc(pixels.length)
    assert.deepEqual(packMurals([pixels, dark, pixels], w, h, q, tuning), [words, packMural(dark, w, h, q, tuning), words])
  }
  assert.throws(() => muralWords(Buffer.alloc(8)), /Invalid mural batch/)
  assert.throws(() => packMural(Buffer.alloc(4), 1, 1, 0), /quality/)
})
