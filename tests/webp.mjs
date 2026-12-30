// The expected bytes come from dwebp -pam. Only the synthetic matrix needs
// encoder/decoder tools installed. Neither is part of the native packer.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { decodeWebP } from "../tools/export/resolver.mjs"
import { encodePng } from "../tools/lib/png.mjs"

const read = file => readFileSync(new URL("../" + file, import.meta.url))
const sets = [
  ["examples/riftfall/assets/chambers/1.webp", 480, 270, "0afb58397443d45ab88b9596cd835eabbfbd41b297fac2dea785309e302947a8"],
  ["tests/fixtures/stage/coast.webp", 1672, 941, "56208333f61b4e57c26a9c0655aa6f762631e0d89ccff5e07f83cba74811782e"],
  ["examples/foxfire/assets/shrine.webp", 1672, 941, "e6febc142240714fde0c915838532453819d2ce9c1e98c9e95f79cce43fa3087"]
]
for (const [file, w, h, expected] of sets) test("VP8 straight RGBA " + file, () => {
  const { width, height, data } = decodeWebP(read(file))
  assert.deepEqual([width, height, data.length], [w, h, w * h * 4])
  assert.equal(createHash("sha256").update(data).digest("hex"), expected)
})

test("VP8 refuses damaged headers, impossible sizes and truncated token partitions", () => {
  const src = read(sets[0][0])
  for (const at of [20, 23, 24, 25, 26, 28]) {
    const copy = Buffer.from(src)
    if (at < 26) copy[at] ^= 1
    else copy.writeUInt16LE(4097, at)
    assert.throws(() => decodeWebP(copy), /VP8/)
  }
  for (const end of [30, 128, src.length >> 2, src.length - 120]) {
    const copy = Buffer.from(src.subarray(0, end & ~1))
    copy.writeUInt32LE(copy.length - 8, 4)
    copy.writeUInt32LE(copy.length - 20, 16)
    assert.throws(() => decodeWebP(copy), /VP8/)
  }
})

const reference = ["cwebp", "dwebp"].every(tool => spawnSync(tool, ["-version"]).status === 0)
test("lossy RGB and filtered alpha match dwebp across partial macroblocks", { skip: !reference }, () => {
  for (const [width, height] of [[1, 1], [3, 100], [23, 19], [111, 3], [128, 96], [51, 65]]) {
    const data = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      data.set([x * 13 + y, y * 5, x * y * 7, x * 3 + y * 2], (y * width + x) * 4)
    }
    const input = encodePng({ width, height, data })
    for (const quality of [0, 20, 95, null]) {
      const args = quality === null ? ["-alpha_method", "0"] : ["-alpha_filter", "best", "-q", String(quality)]
      const src = execFileSync("cwebp", ["-quiet", ...args, "-o", "-", "--", "-"], { input })
      const pam = execFileSync("dwebp", ["-quiet", "-o", "-", "-pam", "--", "-"], { input: src })
      const raw = pam.subarray(pam.indexOf("ENDHDR\n") + 7)
      assert.ok(decodeWebP(src).data.equals(raw), `${width}x${height}, quality ${quality}`)
    }
  }
})
