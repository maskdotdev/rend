// Writes a deterministic 8 bit PNG from packed RGB or RGBA rows and reads the usual kinds back, using only Node.
import { crc32, deflateSync, inflateSync } from "node:zlib"

function chunk(type, body) {
  const bytes = Buffer.alloc(body.length + 12)
  bytes.writeUInt32BE(body.length, 0)
  bytes.write(type, 4, "latin1")
  bytes.set(body, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, body.length + 8)), body.length + 8)
  return bytes
}

/** With `soft` every row is stored as its difference from the one above, which makes gradients smaller. A lower `level`
 *  is faster and makes a larger file. */
export function encodePng({ width, height, data, channels = 4, soft = false, level = 9 }) {
  const stride = width * channels
  if (data.length !== stride * height) throw Error(`A ${width}×${height} PNG needs ${stride * height} bytes of pixels`)
  // The byte before each row selects its filter, 0 for "none" and 2 for "up".
  const rows = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  if (soft) for (let y = 0; y < height; y++) {
    const at = y * (stride + 1)
    rows[at] = 2
    for (let i = 0; y && i < stride; i++) rows[at + 1 + i] -= data[(y - 1) * stride + i]
  }
  return encodeRows(width, height, channels, rows, { level })
}

export function encodeRows(width, height, channels, rows, { level = 9, strategy = 0 } = {}) {
  if (rows.length !== (width * channels + 1) * height) throw Error("Wrong PNG row length")
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, channels === 4 ? 6 : 2, 0, 0, 0], 8) // RGBA or RGB, no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level, strategy })),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** Reads a PNG of 8 bits a channel, or a palette, as { width, height, data } in RGBA. Color profiles are ignored, as in the web player. */
export function decodePng(bytes, name = "The picture") {
  const fail = why => { throw Error(`${name} ${why}`) }
  if (bytes.length < 33 || bytes.toString("latin1", 1, 4) !== "PNG") fail("is not a PNG")
  const parts = {}
  for (let at = 8; at + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(at), type = bytes.toString("latin1", at + 4, at + 8), body = bytes.subarray(at + 8, at + 8 + size)
    if (at + size + 12 > bytes.length || crc32(bytes.subarray(at + 4, at + 8 + size)) !== bytes.readUInt32BE(at + 8 + size)) fail("is damaged")
    ;(parts[type] ??= []).push(body)
    at += size + 12
  }
  const [head] = parts.IHDR ?? fail("has no header"), width = head.readUInt32BE(0), height = head.readUInt32BE(4), [depth, kind, , , woven] = head.subarray(8)
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind]
  if (woven || depth !== 8 && !(kind === 3 && depth < 8)) fail("must have 8 bits a channel and no interlacing")
  const step = channels, stride = Math.ceil(width * channels * depth / 8)
  const raw = inflateSync(Buffer.concat(parts.IDAT ?? [])), data = Buffer.alloc(width * height * 4)
  if (raw.length !== (stride + 1) * height) fail("has the wrong number of pixels")
  const palette = parts.PLTE?.[0], clear = parts.tRNS?.[0]
  let above = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    if (filter > 4) fail("is damaged")
    for (let i = 0; filter && i < stride; i++) {
      const a = i < step ? 0 : row[i - step], b = above[i], c = i < step ? 0 : above[i - step]
      const p = a + b - c, near = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
      row[i] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? a + b >> 1 : near[0] <= near[1] && near[0] <= near[2] ? a : near[1] <= near[2] ? b : c
    }
    above = row
    for (let x = 0; x < width; x++) {
      const to = 4 * (y * width + x), from = x * channels
      if (kind === 3) {
        const color = row[x * depth >> 3] >> 8 - depth - x * depth % 8 & (1 << depth) - 1
        if (3 * color + 2 >= (palette?.length ?? 0)) fail("uses a color outside its palette")
        palette.copy(data, to, 3 * color, 3 * color + 3)
        data[to + 3] = clear?.[color] ?? 255
        continue
      }
      const gray = channels < 3
      for (let i = 0; i < 3; i++) data[to + i] = row[from + (gray ? 0 : i)]
      const key = clear && [0, 1, 2].every(i => row[from + (gray ? 0 : i)] === clear.readUInt16BE(gray ? 0 : 2 * i))
      data[to + 3] = channels % 2 ? key ? 0 : 255 : row[from + channels - 1]
    }
  }
  return { width, height, data }
}
