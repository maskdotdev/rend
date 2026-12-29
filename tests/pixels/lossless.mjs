// node --test tests/pixels/lossless.mjs
// The pages of an atlas as a browser gets them: smaller, and the same to the last pixel.
import assert from "node:assert/strict"
import { test } from "node:test"
import { deflateSync, inflateSync } from "node:zlib"
import { atlasPages } from "../../platform/web/quads.mjs"
import { webColors } from "../../tools/export/resolver.mjs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { fontPage, lighter, openAtlas, smaller } from "../../tools/pixels/lossless.mjs"
import { packAtlas } from "../../tools/pixels/packet-art.mjs"

const width = 64, height = 40
/** A soft disk on nothing. What is empty still has a color in the file, which no card ever sees. */
function disk(red) {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const x = i % width, y = Math.floor(i / width), alpha = Math.max(0, Math.min(255, 400 - 25 * Math.hypot(x - 32, y - 20)))
    data.set([red, x * 4, y * 6, alpha], 4 * i)
  }
  return data
}
const png = data => encodePng({ width, height, data })
function packed(pages) {
  const parts = [Buffer.from("game"), Buffer.from("vertex  "), Buffer.from("fragment"), packAtlas(pages), Buffer.from("wall")], info = Buffer.alloc(44)
  parts.forEach((part, i) => info.writeUInt32LE(part.length, [4, 12, 16, 20, 24][i]))
  const bytes = Buffer.concat(parts), block = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), info]), size = Buffer.alloc(4)
  size.writeUInt32LE(block.length)
  return Buffer.concat([size, deflateSync(block)])
}
const art = block => inflateSync(block.subarray(4))

function colors(page) {
  if (page[0] === 82) {
    try {
      const pixels = webColors(page)
      return { width: pixels.readUInt32LE(0), height: pixels.readUInt32LE(4), rgba: pixels.subarray(8) }
    } catch { return {} }
  }
  const { width, height, data } = decodePng(page, "An atlas page"), channels = data.length / width / height
  if (channels !== 4 && channels !== 3) return {}
  const rgba = Buffer.alloc(width * height * 4, 255)
  for (let from = 0, to = 0; to < rgba.length; from += channels, to += 4) {
    rgba[to] = data[from]; rgba[to + 1] = data[from + 1]; rgba[to + 2] = data[from + 2]
    if (channels === 4) rgba[to + 3] = data[from + 3]
  }
  return { width, height, rgba }
}
// Colors count as the card gets them, multiplied by their alpha.
function same(a, b) {
  if (!a.rgba || a.width !== b.width || a.height !== b.height || a.rgba.length !== b.rgba?.length) return false
  const card = (list, i, k) => Math.round(list[i + k] * list[i + 3] / 255)
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (a.rgba[i + 3] !== b.rgba[i + 3]) return false
    for (let k = 0; k < 3; k++) if (a.rgba[i + k] !== b.rgba[i + k] && card(a.rgba, i, k) !== card(b.rgba, i, k)) return false
  }
  return true
}
/** Whether two unpacked blocks show the same, however their pages are written. */
function alike(one, two) {
  if (one.equals(two)) return true
  const [a, b] = [openAtlas(one), openAtlas(two)]
  for (const { info } of [a, b]) info.writeUInt32LE(0, 20)
  return a.info.equals(b.info) && a.before.equals(b.before) && a.after.equals(b.after) && a.pages.length === b.pages.length &&
    a.pages.every((page, i) => page.equals(b.pages[i]) || same(colors(page), colors(b.pages[i])))
}

test("pages get smaller and show the same", () => {
  const [a, b] = [png(disk(250)), png(disk(40))], one = smaller(a)
  assert.ok(one.length < a.length && one.toString("latin1", 8, 12) === "WEBP")
  // A page that no pipe takes at once. Browsers refuse one that says another length than it has.
  let seed = 1
  const large = Buffer.from(Array.from({ length: 256 * 256 * 4 }, () => (seed = Math.imul(seed, 48271) >>> 0) >>> 24 & 240)), page = smaller(encodePng({ width: 256, height: 256, data: large }))
  assert.ok(page.length > 100_000 && page[0] === 82 && page.readUInt32LE(4) === page.length - 8 && page.length - 20 - page.readUInt32LE(16) in [0, 1])
  for (const pages of [[a], [a, b]]) {
    const heavy = packed(pages), light = lighter(heavy)
    assert.ok(light.length < heavy.length && light.readUInt32LE(0) === art(light).length)
    assert.ok(alike(art(heavy), art(light)) && alike(art(light), art(heavy)))
    const info = art(light).subarray(-44), from = 20
    assert.equal(atlasPages(art(light).subarray(from, from + info.readUInt32LE(20))).length, pages.length)
  }
  const other = disk(250)
  other[4 * (20 * width + 32)] -= 1 // one step of one color in the middle
  assert.ok(!alike(art(packed([a, b])), art(lighter(packed([png(other), b])))))
  other[4 * (20 * width + 32)] += 1
  other[0] = 7 // a color under an alpha of 0
  assert.ok(alike(art(packed([a, b])), art(lighter(packed([png(other), b])))))
})
test("another number of pages or another shader is not alike", () => {
  const a = png(disk(250)), one = art(packed([a])), changed = Buffer.from(one)
  changed[6] ^= 1
  assert.ok(alike(one, Buffer.from(one)) && !alike(one, changed) && !alike(one, art(packed([a, a]))))
})

test("Blood extracts only alpha from a PNG or lossless WebP for a streamed font", () => {
  const pixels = disk(250), file = png(pixels), webp = smaller(file)
  const mask = fontPage(file)
  assert.deepEqual(fontPage(png(disk(40))), mask)
  assert.deepEqual(fontPage(webp), mask)
  const raw = inflateSync(mask)
  assert.equal(raw.toString("latin1", 0, 4), "R8D1")
  assert.deepEqual([raw.readUInt16LE(4), raw.readUInt16LE(6)], [width, height])
  const alpha = raw.subarray(8)
  for (let i = width; i < alpha.length; i++) alpha[i] += alpha[i - width]
  assert.deepEqual(alpha, pixels.filter((_, i) => i % 4 === 3))
  pixels[3] = 127
  assert.notDeepEqual(fontPage(png(pixels)), mask)
  assert.throws(() => fontPage(file.subarray(0, 24)), /PNG|page/i)
  assert.throws(() => fontPage(encodePng({ width: 9, height: 8, data: Buffer.alloc(288) })), /multiples of 8/)
})
