// node --test tests/shade/png.mjs
import assert from "node:assert/strict"
import test from "node:test"
import { deflateSync, crc32 } from "node:zlib"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { painting } from "./scenes.mjs"

test("a PNG comes back as it was, whatever its filters and kind", () => {
  const { width, height, data } = painting(37, 21, true)
  assert.deepEqual(decodePng(encodePng({ width, height, data })), { width, height, data })
  // The same picture with each of the five filters in turn.
  const chunk = (type, body) => { const all = Buffer.alloc(body.length + 12); all.writeUInt32BE(body.length); all.write(type, 4, "latin1"); body.copy(all, 8); all.writeUInt32BE(crc32(all.subarray(4, body.length + 8)), body.length + 8); return all }
  const file = (head, raw, ...more) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", Buffer.from([0, 0, 0, head[0], 0, 0, 0, head[1], head[2], head[3], 0, 0, head[4] ?? 0])), ...more, chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(4 * width + 1), at = (x, y) => x < 0 || y < 0 ? 0 : data[4 * width * y + x], kind = y % 5
    row[0] = kind
    for (let x = 0; x < 4 * width; x++) {
      const a = at(x - 4, y) * (x > 3), b = at(x, y - 1), c = at(x - 4, y - 1) * (x > 3), p = a + b - c
      const near = [a, b, c].reduce((best, one) => Math.abs(p - one) < Math.abs(p - best) ? one : best)
      row[x + 1] = at(x, y) - [0, a, b, a + b >> 1, near][kind]
    }
    return row
  })
  assert.deepEqual(decodePng(file([width, height, 8, 6], Buffer.concat(rows))).data, data)
  const palette = file([3, 1, 2, 3], Buffer.from([0, 0b00011000]), chunk("PLTE", Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9])), chunk("tRNS", Buffer.from([255, 9])))
  assert.deepEqual([...decodePng(palette).data], [1, 2, 3, 255, 4, 5, 6, 9, 7, 8, 9, 255])
  assert.deepEqual([...decodePng(file([1, 1, 8, 0], Buffer.from([0, 50]))).data], [50, 50, 50, 255])
  assert.throws(() => decodePng(file([1, 1, 8, 0, 1], Buffer.from([0, 50])), "It"), /It must have 8 bits a channel and no interlacing/)
  const cut = encodePng({ width, height, data })
  cut[60] ^= 1
  assert.throws(() => decodePng(cut), /damaged/)
})
