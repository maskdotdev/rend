// node --test tests/pixels/native-pages.mjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { crc32 } from "node:zlib"
import { readFileSync } from "node:fs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { nativeEncoder } from "../../tools/pixels/lossless.mjs"
import { nativePage, webColors } from "../../tools/export/resolver.mjs"

function compare(source, width, height, pixels, fonts) {
  const encode = nativeEncoder(fonts), page = encode(source)
  assert.deepEqual(page, encode(source))
  assert.equal(page.toString("ascii", 0, 4), "RPI1")
  const channels = fonts ? 1 : 4
  assert.deepEqual([4, 8, 12].map(i => page.readUInt32LE(i)), [width, height, channels])
  let expected = Buffer.from(pixels)
  if (fonts) expected = expected.filter((_, i) => i % 4 === 3)
  else for (let i = 0; i < expected.length; i++) {
    if (i % 4 !== 3) expected[i] = (expected[i] * expected[i | 3] + 127) / 255 | 0
  }
  let at = 16
  for (let level = 0; level < channels; level++) {
    const stride = width * channels
    for (let y = 0; y < height;) {
      const n = page.readUInt32LE(at), bytes = page.subarray(at + 8, at + 8 + n)
      assert.equal(crc32(bytes), page.readUInt32LE(at + 4))
      const band = decodePng(bytes)
      const rows = Math.min(height - y, Math.floor(262144 / stride))
      assert.equal(band.width * 4, stride)
      assert.equal(band.height, rows)
      assert.deepEqual(Buffer.from(band.data), expected.subarray(y * stride, (y + rows) * stride))
      y += rows
      at += n + 8
    }
    if (level + 1 === channels) break
    const smaller = Buffer.alloc(expected.length / 4)
    let dst = 0
    for (let row = 0; row < height; row += 2) for (let x = 0; x < width; x += 2) {
      for (let c = 0; c < 4; c++) {
        const i = row * stride + x * 4 + c
        smaller[dst++] = (expected[i] + expected[i + 4] + expected[i + stride] + expected[i + stride + 4] + 2) >> 2
      }
    }
    expected = smaller
    width /= 2
    height /= 2
  }
  assert.equal(at, page.length)
}

test("native strips match all premultiplied levels and packed R8 including partial rows", () => {
  const width = 520, height = 536, data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i++) data[i] = 47 * i + (i >>> 9) * 23
  const source = encodePng({ width, height, data })
  for (const mask of [true, false]) compare(source, width, height, data, mask)
  const webp = readFileSync("tests/games/walk/two.webp"), raw = webColors(webp)
  for (const mask of [true, false]) compare(webp, raw.readUInt32LE(0), raw.readUInt32LE(4), raw.subarray(8), mask)
  assert.throws(() => nativePage(source.subarray(0, 40), false))
  assert.throws(() => nativePage(encodePng({ width: 7, height: 8, data: Buffer.alloc(224) }), true), /multiples of 8/)
})
