import { test } from "node:test"
import assert from "node:assert/strict"
import { inflateSync } from "node:zlib"
import { encodeTerrain } from "../../examples/siege/terrain.mjs"
import { packField } from "../../examples/siege/pack.mjs"
import { unpackField } from "./art.mjs"

test("16-color tiles retain exact colors and never depend on adjacent tiles or past builds", () => {
  const source = Uint32Array.from({ length: 32 * 16 }, (_, i) => i % 32 < 16 ? 0xff020901 : 0xff111111 + i % 16)
  const tiles = encodeTerrain(source, 32, 16)
  assert.equal(tiles.length, 96)
  for (let i = 0; i < source.length; i++) {
    const base = i % 32 < 16 ? 0 : 48
    const word = tiles[base + 16 + 2 * (i >> 5) + ((i & 15) >> 3)]
    assert.equal(tiles[base + (word >>> ((i & 7) * 4) & 15)], source[i])
  }
  assert.throws(() => encodeTerrain(source, 8, 64), /tiles/)
  assert.throws(() => encodeTerrain(new Uint32Array(256), 16, 16), /opaque/)
})

test("noisy terrain snaps to two-step colors but a neighboring flat tile keeps its original ink", () => {
  const pixels = Uint32Array.from({ length: 32 * 16 }, (_, i) => {
    if (i % 32 >= 16) return 0xff030507
    const v = i % 16 * 12 + 2 * (i >> 5) + 1
    return 0xff000000 | v * 0x010101
  })
  const tiles = encodeTerrain(pixels, 32, 16)
  assert.equal(new Set(tiles.subarray(0, 16)).size, 16)
  for (const ink of tiles.subarray(0, 16)) assert.equal(ink & 0x010101, 0)
  assert.equal(tiles[48], 0xff030507)
})

test("pack, read, and repack clipped sprites, long solid rows and two-token colors", () => {
  const pixels = new Uint32Array(1536 * 1888)
  pixels.fill(0xff000000, 0, 1536 * 864)
  // Include a full row, the right edge, a hole, and both sides of sprite 120.
  pixels.fill(0x55221412, 864 * 1536, 864 * 1536 + 32)
  for (const [x, y] of [[31, 895], [0, 896], [959, 991], [383, 1023], [400, 992], [1535, 1887]]) {
    pixels[y * 1536 + x] = 0x70464b01
  }
  for (let i = 0; i < 4096; i++) pixels.fill(0xff000000 + i, 1328 * 1536 + i * 2, 1328 * 1536 + i * 2 + 2)
  const original = pixels.slice()
  const bytes = packField(pixels)
  assert.deepEqual(unpackField(bytes), original)
  assert.deepEqual(packField(pixels), bytes)
  assert.deepEqual(pixels, original)
  assert.throws(() => packField(pixels.subarray(1)), /complete/)
})

test("close-up rows round up to four pixels, including at the right edge", () => {
  const source = new Uint32Array(1536 * 1888)
  source.fill(0xff331504, 0, 1536 * 864)
  for (const [y, left, width] of [[0, 0, 32], [1, 31, 1], [2, 7, 5], [4, 6, 4]]) {
    const first = (864 + y) * 1536 + left
    source.fill(0xff123456, first, first + width)
  }
  const packed = packField(source, { legion: true })
  assert.deepEqual(unpackField(packed), source)
  const field = inflateSync(packed.subarray(4))
  const rows = field.readUInt32LE(8) + field.readUInt32LE(12) + 1536 * 864 / 8
  const descriptors = Array.from({ length: 5 }, (_, i) => field.readUInt32LE(4 * (rows + i)))
  assert.deepEqual(descriptors.map(d => [d & 31, (d >> 5) & 63, d >>> 11]),
    [[0, 32, 0], [28, 4, 0], [7, 8, 0], [0, 0, 0], [6, 4, 0]])
})

test("FLD6 miniatures retain transparent margins and refuse a clipped actor", () => {
  const source = new Uint32Array(1536 * 1888)
  source.fill(0xff331504, 0, 1536 * 864)
  for (const sprite of [30, 43, 44, 45, 63, 90, 101]) {
    const y = 864 + Math.floor(sprite / 30) * 32
    const x = (sprite % 30) * 32
    source[(y + 11) * 1536 + x + 10] = 0xa0446b66
    source[(y + 21) * 1536 + x + 21] = 0xfff264ac
  }
  const packed = packField(source, { legion: true })
  assert.deepEqual(unpackField(packed), source)
  source[(896 + 4) * 1536 + 10] = 0xff334455
  assert.throws(() => packField(source, { legion: true }), /Miniature/)
})
