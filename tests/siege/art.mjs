// Independent reader for the packed field. Reconstruct every source pixel
// once in the test, including the parts that a particular battle never uses.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { inflateSync } from "node:zlib"
import { paintInterface } from "../../examples/siege/interface.mjs"
import { packField } from "../../examples/siege/pack.mjs"

const width = 1536, height = 864, pixels = width * height

export function unpackField(packed) {
  const bytes = inflateSync(packed.subarray(4), { maxOutputLength: 2 * 1024 ** 2 })
  assert.equal(bytes.length, packed.readUInt32LE() * 4)
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
  assert.ok([0x35444c46, 0x36444c46].includes(words[0]))
  assert.equal(words[1], words.length)
  const palette = words[2], indices = palette + words[3]
  const sprites = 10 + pixels / 256 * 12
  for (let i = palette + 1; i < indices; i++) words[i] += words[i - 1]
  const stamps = indices + pixels / 8, rows = stamps + 132 * 32
  const body = new Uint16Array(bytes.buffer, bytes.byteOffset + (rows + 1025) * 4,
    (words.length - rows - 1025) * 2)
  const sheet = new Uint32Array(width * 1888)
  const colors = new Uint32Array(16), tile = new Uint8Array(256)
  for (let t = 0; t < pixels / 256; t++) {
    const base = 40 + t * 48
    let color = t ? colors[0] : 0xff000000
    for (let i = 0; i < 16; i++) {
      const r = (color + bytes[base + i]) & 255
      const g = ((color >>> 8) + bytes[base + 16 + i]) & 255
      const b = ((color >>> 16) + bytes[base + 32 + i]) & 255
      colors[i] = color = 0xff000000 | (b << 16) | (g << 8) | r
    }
    const first = Math.floor(t / 96) * 16 * width + t % 96 * 16
    for (let i = 0; i < 256; i++) {
      const x = i % 16, y = Math.floor(i / 16)
      const delta = words[indices + 32 * t + (i >>> 3)] >>> (i % 8 * 4) & 15
      const prediction = x && y
        ? Math.max(0, Math.min(15, Math.round((tile[i - 1] * 6 + tile[i - 16] * 5 - tile[i - 17] * 3) / 8)))
        : x ? tile[i - 1] : y ? tile[i - 16] : 0
      tile[i] = (prediction + delta) % 16
      sheet[first + y * width + x] = colors[tile[i]]
    }
  }
  let cursor = 0
  assert.equal(words[rows], 0)
  for (let row = 0; row < 1024; row++) {
    const end = cursor + words[rows + row + 1]
    let at = pixels + row * width
    while (cursor < end) {
      const token = body[cursor++]
      const length = token < 49152 ? 1 : token < 63488 ? 2 + Math.floor((token - 49152) / 2048) : token - 63487
      const id = token < 49152 ? token : token < 63488 ? token % 2048 : body[cursor++]
      assert.ok(id < words[3])
      sheet.fill(words[palette + id], at, at + length)
      at += length
    }
    assert.equal(cursor, end)
    assert.equal(at, pixels + (row + 1) * width)
  }
  assert.equal(Math.ceil(cursor / 2), body.length / 2)
  let start = sprites
  for (let row = 0; row < 132 * 32; row++) {
    const sprite = Math.floor(row / 32), entry = words[stamps + row]
    const skip = entry & 31, length = entry >>> 5 & 63
    assert.equal(entry >>> 11, 0)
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

// An exact round trip won't catch a button shadow already baked into a
// projectile. Paint just the interface on an empty copy of the live atlas.
function checkInterfaceBounds(legion) {
  const require = createRequire(new URL("../../examples/fractara/package.json", import.meta.url))
  const { createCanvas } = require("@napi-rs/canvas")
  const c = createCanvas(width, 1888).getContext("2d"), icon = createCanvas(1, 1)
  paintInterface(c, {}, () => icon, legion)
  const clear = (y, w, h, name) => {
    const data = c.getImageData(0, y, w, h).data
    const at = data.findIndex(value => value !== 0) >> 2
    if (at >= 0) assert.fail(`Interface painted into ${name} at (${at % w}, ${y + Math.floor(at / w)})`)
  }
  clear(0, width, height, "the field")
  clear(864, 960, 128, "a fighter pose")
  clear(992, 432, 32, "a projectile or an effect color")
  if (!legion) clear(1024, 912, 304, "a spell")
  assert.ok(c.getImageData(768, 1450, 1, 1).data[3], "missing battle clock")
}

// Check the actual Blood decoder against FLD6, including all 1,327,104
// indices and both host color orders. Keep the independent FLD6 reader
// below as a separate check against the original sprite and terrain sheet.
export function checkCodec(game, compact, reference) {
  const raw = packet => inflateSync(packet.subarray(4), { maxOutputLength: 2 * 1024 ** 2 })
  const before = raw(reference), after = raw(compact)
  assert.equal(before.readUInt32LE(), 0x36444c46)
  assert.equal(after.readUInt32LE(), 0x37444c46)
  assert.equal(before.length, after.length)
  assert.ok(compact.length < reference.length)
  const at = game.blood_alloc(after.length, 16)
  assert.ok(at)
  function decode(data, order, ok = 1) {
    const target = Buffer.from(game.memory.buffer, at, data.length)
    data.copy(target)
    assert.equal(game.siege_prepare(at, data.length / 4, order), ok)
    if (!ok) assert.ok(data.equals(target), "rejected field was partially modified")
    return Buffer.from(target)
  }
  try {
    for (const order of [0, 1]) {
      assert.ok(decode(before, order).equals(decode(after, order)), "compact field lost a pixel")
    }
    const base = 4 * (after.readUInt32LE(8) + after.readUInt32LE(12))
    // Overlapping stream, missing data, invalid state, broken distribution.
    for (const [offset, value] of [[0, 16], [0, 331776], [4, 0], [8, 0xffffffff]]) {
      const bad = Buffer.from(after)
      bad.writeUInt32LE(value, base + offset)
      decode(bad, 0, 0)
    }
    const truncated = Buffer.from(after)
    truncated[base + 663551] ^= 128
    decode(truncated, 0, 0)
  } finally { game.blood_free(at, after.length) }
}

export function checkField(source, packed, legion, verifyCodec) {
  checkInterfaceBounds(legion)
  const reference = legion ? packField(source, { legion }) : packed
  if (legion) verifyCodec(packed, reference)
  const rebuilt = unpackField(reference)
  assert.equal(source.length, rebuilt.length)
  for (let i = pixels; i < rebuilt.length; i++) {
    if (source[i] !== rebuilt[i]) assert.fail(`Foreground pixel changed at (${i % width}, ${Math.floor(i / width)})`)
  }
  const terrain = fidelity(source, rebuilt, width, height)
  assert.ok(terrain.ssim >= 0.992 && terrain.worst_ssim >= 0.93 && terrain.rgb_psnr_db >= 39 && terrain.p99 <= 12,
    "Terrain lost too much detail " + JSON.stringify(terrain))
  return { stored_bytes: packed.length, saved_bytes: reference.length - packed.length,
    resident_bytes: packed.readUInt32LE() * 4,
    foreground_pixels_exact: rebuilt.length - pixels, terrain }
}
