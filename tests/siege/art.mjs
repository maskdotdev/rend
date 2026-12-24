// Independent reader for the packed field. Reconstruct every source pixel
// once in the test, including the parts that a particular battle never uses.
import assert from "node:assert/strict"
import { inflateSync } from "node:zlib"

const width = 1536, height = 864, pixels = width * height

export function unpackField(packed) {
  const bytes = inflateSync(packed.subarray(4), { maxOutputLength: 2 * 1024 ** 2 })
  assert.equal(bytes.length, packed.readUInt32LE() * 4)
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
  assert.ok([0x31444c46, 0x32444c46].includes(words[0]))
  assert.equal(words[1], words.length)
  const palette = words[2], indices = palette + words[3]
  for (let i = 5; i < indices; i++) words[i] += words[i - 1]
  const stamps = indices + pixels / 8, rows = stamps + 132 * 32
  const body = new Uint16Array(bytes.buffer, bytes.byteOffset + (rows + 1025) * 4,
    (words.length - rows - 1025) * 2)
  const sheet = new Uint32Array(width * 1888)
  for (let i = 0; i < pixels; i++) {
    const x = i % width, y = Math.floor(i / width)
    const tile = Math.floor(y / 16) * (width / 16) + Math.floor(x / 16)
    const at = tile * 256 + (y % 16) * 16 + x % 16
    const index = words[indices + (at >>> 3)] >>> ((at % 8) * 4) & 15
    sheet[i] = words[10 + tile * 16 + index]
    assert.equal(sheet[i] >>> 24, 255)
  }
  let cursor = 0
  for (let row = 0; row < 1024; row++) {
    assert.equal(words[rows + row], cursor)
    let at = pixels + row * width
    while (cursor < words[rows + row + 1]) {
      const token = body[cursor++]
      const length = token < 49152 ? 1 : token < 63488 ? 2 + Math.floor((token - 49152) / 2048) : token - 63487
      const id = token < 49152 ? token : token < 63488 ? token % 2048 : body[cursor++]
      assert.ok(id < words[3])
      sheet.fill(words[palette + id], at, at + length)
      at += length
    }
    assert.equal(at, pixels + (row + 1) * width)
  }
  assert.equal(Math.ceil(cursor / 2), body.length / 2)
  let start = 10 + pixels / 16
  for (let row = 0; row < 132 * 32; row++) {
    const sprite = Math.floor(row / 32), entry = words[stamps + row]
    const skip = entry & 31, length = entry >>> 5 & 63
    assert.equal(10 + pixels / 16 + (entry >>> 11), start)
    assert.ok(skip + length <= 32)
    const y = height + Math.floor(sprite / 30) * 32 + row % 32
    sheet.set(words.subarray(start, start + length), y * width + sprite % 30 * 32 + skip)
    start += length
  }
  assert.equal(start, palette)
  assert.deepEqual(words.subarray(4, 10), sheet.subarray(992 * width + 400, 992 * width + 406))
  return sheet
}

// Non-overlapping 8 × 8 windows. Use all three channels for PSNR and use
// luma for SSIM. A separate worst-window bound catches isolated bad tiles.
export function fidelity(before, after, w, h) {
  const luma = c => ((c & 255) + 2 * (c >>> 8 & 255) + (c >>> 16 & 255)) / 4
  let sum = 0, worst = 1, squared = 0
  const histogram = new Uint32Array(256)
  for (let y = 0; y < h; y += 8) {
    for (let x = 0; x < w; x += 8) {
      let a = 0, b = 0, aa = 0, bb = 0, ab = 0
      for (let pixel = 0; pixel < 64; pixel++) {
        const i = (y + (pixel >> 3)) * w + x + pixel % 8
        const p = before[i], q = after[i], u = luma(p), v = luma(q)
        a += u; b += v; aa += u * u; bb += v * v; ab += u * v
        let peak = 0
        for (let shift = 0; shift < 24; shift += 8) {
          const diff = (p >>> shift & 255) - (q >>> shift & 255)
          squared += diff * diff
          peak = Math.max(peak, Math.abs(diff))
        }
        histogram[peak]++
      }
      a /= 64
      b /= 64
      const score = (2 * a * b + 6.5025) * (2 * (ab / 64 - a * b) + 58.5225) /
        ((a * a + b * b + 6.5025) * ((aa + bb) / 64 - a * a - b * b + 58.5225))
      sum += score
      worst = Math.min(worst, score)
    }
  }
  let p99 = 0, seen = 0
  while ((seen += histogram[p99]) < w * h * 0.99) p99++
  return { ssim: sum * 64 / (w * h), worst_ssim: worst, rgb_psnr_db: 10 * Math.log10(3 * w * h * 255 ** 2 / squared), p99 }
}

export function checkField(source, packed) {
  const rebuilt = unpackField(packed)
  assert.equal(source.length, rebuilt.length)
  for (let i = pixels; i < rebuilt.length; i++) {
    if (source[i] !== rebuilt[i]) assert.fail(`Foreground pixel changed at (${i % width}, ${Math.floor(i / width)})`)
  }
  const terrain = fidelity(source, rebuilt, width, height)
  assert.ok(terrain.ssim >= 0.992 && terrain.worst_ssim >= 0.93 && terrain.rgb_psnr_db >= 39 && terrain.p99 <= 12,
    "Terrain lost too much detail " + JSON.stringify(terrain))
  return { stored_bytes: packed.length, resident_bytes: packed.readUInt32LE() * 4,
    foreground_pixels_exact: rebuilt.length - pixels, terrain }
}
