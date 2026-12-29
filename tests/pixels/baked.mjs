// No graphics driver. Compare the export compiler, independent zlib,
// the browser's worker and the scalar fallback in the portable player.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { inflateSync, crc32 } from "node:zlib"
import { encodePng } from "../../tools/lib/png.mjs"
import { streamModule, stripModule } from "../../tools/pixels/build.mjs"
import { gpuEncoder, nativeEncoder } from "../../tools/pixels/lossless.mjs"
import { runArtBinary } from "../../tools/export/resolver.mjs"

async function kernel(path) {
  const {
    instance: { exports: api },
  } = await WebAssembly.instantiate(readFileSync(await path))
  api.__wasm_call_ctors?.()
  return api
}
const strip = await kernel(stripModule(true)),
  reader = await kernel(streamModule("scalar", true, true))
const w = 544,
  h = 288,
  size = (w * h * 85) / 64
const pixels = Buffer.alloc(w * h * 4)
for (let i = 0; i < w * h; i++) {
  const x = i % w,
    y = Math.floor(i / w)
  pixels.set([x & 255, y & 255, 127, x < 4 ? 0 : 255], i * 4)
}
const png = encodePng({ width: w, height: h, data: pixels })
const at = strip.blood_alloc(size * 4, 16),
  input = reader.blood_alloc(70000, 16),
  output = reader.blood_alloc(262144, 16)
for (const format of [1, 3])
  test("baked " + (format === 1 ? "BC3" : "ASTC") + " carries exactly one copy of four levels", () => {
    const encode = gpuEncoder(format, 1),
      stream = encode(png),
      atlas = gpuEncoder(format, 0)(png)
    assert.deepEqual(encode(png), stream)
    assert.equal(atlas.toString("ascii", 0, 4), "RGT1")
    assert.equal(atlas.length, 28 + size)
    assert.equal(atlas.readUInt32LE(20), crc32(png))
    assert.equal(atlas.readUInt32LE(-4 + atlas.length), crc32(atlas.subarray(0, -4)))
    assert.equal(gpuEncoder(format, 2)(png).length, 28 + w * h)
    const rgba = Buffer.from(strip.memory.buffer, at, size * 4)
    rgba.set(pixels)
    assert.equal(strip.convert(at, size, w, h, 0), 1)
    const original = Buffer.from(rgba)
    assert.equal(strip.blocks(at, size, w, h, 0, format), size)
    assert.deepEqual(atlas.subarray(24, -4), rgba.subarray(0, size))
    assert.equal(stream.toString("ascii", 0, 4), "RPI2")
    assert.equal(stream.readUInt32LE(12), 16 + format)
    let cursor = 16,
      from = 0,
      error = 0
    for (let i = 0; i < 4; i++) {
      const width = w >> i,
        height = h >> i,
        step = Math.floor(65536 / width / 4) * 4
      for (let y = 0; y < height; y += step) {
        const n = stream.readUInt32LE(cursor),
          rows = Math.min(step, height - y),
          bytes = rows * width
        const band = stream.subarray(cursor + 8, cursor + 8 + n)
        assert.equal(crc32(band), stream.readUInt32LE(cursor + 4))
        const expected = rgba.subarray(from, from + bytes)
        assert.deepEqual(inflateSync(band), expected)
        const packed = Buffer.from(reader.memory.buffer, input, n)
        packed.set(band)
        const read = (expand, len = n) => reader.rend_unstrip(input, len, input, 0, output, 65536, width, rows, expand, 16 + format)
        assert.equal(read(0), 1)
        assert.deepEqual(Buffer.from(reader.memory.buffer, output, bytes), expected)
        assert.equal(read(1), 1)
        const colors = Buffer.from(reader.memory.buffer, output, bytes * 4)
        for (let j = 0; j < colors.length; j++) error += Math.abs(colors[j] - original[4 * from + j])
        if (!from) assert.deepEqual(colors.subarray(0, 16), Buffer.alloc(16))
        assert.equal(read(0, n - 1), 0)
        assert.equal(read(2), 0)
        cursor += 8 + n
        from += bytes
      }
    }
    assert.equal(from, size)
    assert.equal(cursor, stream.length)
    assert.ok(error / (4 * size) < 5)
  })
test("unaligned pages retain the source atlas and the ordinary native codec", () => {
  const page = readFileSync("tests/games/walk/one.png")
  assert.deepEqual(gpuEncoder(1, 0)(page), page)
  assert.deepEqual(gpuEncoder(3, 1)(page), nativeEncoder(false)(page))
})

test("smaller compares complete target payloads per page, including VP8 row records", () => {
  const dense = Buffer.alloc(256 * 128 * 4)
  for (let i = 0, state = 42; i < dense.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    dense[i] = state >>> 24
  }
  const noise = encodePng({ width: 256, height: 128, data: dense })
  const solid = encodePng({ width: 32, height: 32, data: Buffer.alloc(32 * 32 * 4) })
  const smaller = (a, b) => a.length <= b.length ? a : b
  for (const source of [noise, solid, readFileSync("tests/games/walk/four.webp")]) {
    const plain = nativeEncoder(false)(source)
    for (const format of [1, 3]) {
      const baked = gpuEncoder(format, 1)(source)
      assert.deepEqual(gpuEncoder(format, 3)(source), smaller(plain, baked))
      if (format === 1) assert.deepEqual(gpuEncoder(format, 4)(source), smaller(source, baked))
    }
  }
  assert.equal(gpuEncoder(1, 3)(noise).readUInt32LE(12), 17)
  assert.deepEqual(gpuEncoder(1, 4)(solid), solid)
})

test("small Mac artwork requests have a finite input even when the parent is waiting", { skip: process.platform !== "darwin" }, () => {
  // The fit-row regression was only 105 bytes. Check the actual child
  // descriptor rather than hoping to reproduce a socket timing race.
  const input = Buffer.alloc(105, 0x83)
  const output = runArtBinary(process.execPath, ["-e", `
    const fs = require("node:fs")
    const file = fs.fstatSync(0)
    if (!file.isFile() || file.nlink !== 0) throw Error("expected an anonymous input file")
    process.stdout.write(fs.readFileSync(0))
  `], input)
  assert.deepEqual(output, input)
})

for (const format of [1,3]) test("mip-first stream stores each GPU block once, coarsest first, format " + format, () => {
  const out = gpuEncoder(format, 9)(png)
  assert.equal(out.toString("ascii",0,4), "RMP1")
  assert.equal(out.readUInt32LE(12), format)
  const cut = 24 + out.readUInt32LE(16)
  assert.equal(out.readUInt32LE(20), crc32(out.subarray(cut)))
  const atlas = gpuEncoder(format, 0)(png)
  let pos = 24, end = atlas.length - 4
  for (let level = 3; level >= 0; level--) {
    if (level === 2) {
      assert.equal(pos, cut)
      assert.equal(out.toString("ascii",pos,pos+4), "RPI2")
      assert.equal(out.readUInt32LE(pos+12), 32+format)
      pos += 16
    }
    const start = end - ((w*h) >> (level*2))
    for (let offset = start; offset < end;) {
      const n = out.readUInt32LE(pos), packet = out.subarray(pos+8,pos+8+n)
      assert.equal(crc32(packet), out.readUInt32LE(pos+4))
      const data = inflateSync(packet)
      assert.ok(data.length <= 65536 && offset+data.length <= end)
      assert.deepEqual(data,atlas.subarray(offset,offset+data.length))
      offset += data.length
      pos += 8+n
    }
    end = start
  }
  assert.equal(end, 24)
  assert.equal(pos, out.length)
  const ordinary = nativeEncoder(false)(png)
  const compact = gpuEncoder(format,11)(png)
  assert.deepEqual(compact.subarray(24+compact.readUInt32LE(16)), ordinary.length <= out.length-cut ? ordinary : out.subarray(cut))
  assert.deepEqual(gpuEncoder(format,9)(readFileSync("tests/games/walk/one.png")), nativeEncoder(false)(readFileSync("tests/games/walk/one.png")))
})
