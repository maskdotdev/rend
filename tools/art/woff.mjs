// The file host supplies Brotli. The Blood project tool consumes whole
// subsets, including the transformed glyph stream, in one call per page.
import { readFileSync } from "node:fs"
import { brotliDecompressSync } from "node:zlib"
import { fontGlyphs } from "../export/resolver.mjs"

const tags = "cmap head hhea hmtx maxp name OS/2 post cvt fpgm glyf loca prep CFF VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB".split(" ")
export function subset(file) {
  const bytes = readFileSync(file)
  const bad = () => { throw Error("Invalid or unsupported WOFF2 font " + file) }
  if (bytes.length < 48 || bytes.toString("ascii", 0, 4) !== "wOF2" || bytes.readUInt32BE(4) !== 65536 ||
      bytes.readUInt32BE(8) !== bytes.length) bad()
  let at = 48, start = 0
  function length() {
    let n = 0
    for (let i = 0; i < 5 && at < bytes.length; i++) {
      const b = bytes[at++]
      if (!i && b === 128) bad()
      n = n * 128 + (b & 127)
      if (!(b & 128)) return n
    }
    bad()
  }
  const offsets = new Map()
  for (let i = bytes.readUInt16BE(12); i--; ) {
    const flags = bytes[at++], id = flags & 63
    const tag = id === 63 ? bytes.toString("latin1", at, at += 4) : tags[id]
    const glyf = tag === "glyf" || tag === "loca"
    if (flags >> 6 !== 0) bad()
    const original = length(), size = glyf ? length() : original
    if (start + size > 32 << 20 || tag && offsets.has(tag)) bad()
    if (tag) offsets.set(tag, [start, start + size])
    start += size
  }
  const end = at + bytes.readUInt32BE(20)
  if (!start || end > bytes.length) bad()
  const raw = brotliDecompressSync(bytes.subarray(at, end), { maxOutputLength: start })
  if (raw.length !== start) bad()
  const tables = Object.fromEntries([...offsets].map(([tag, [lo, hi]]) => [tag, raw.subarray(lo, hi)]))
  for (const tag of ["head", "hhea", "hmtx", "glyf", "cmap"]) if (!tables[tag]) bad()
  return tables
}

function words(...numbers) {
  const bytes = Buffer.alloc(4 * numbers.length)
  numbers.forEach((n, i) => bytes.writeUInt32LE(n, 4 * i))
  return bytes
}

function rasterize(groups, em, mode, cell) {
  if (!Number.isInteger(em) || em < 4 || em > 128) throw Error("Choose an em from 4 to 128.")
  const inputs = [words(mode, em, ...cell)]
  for (const { tables: t, codes } of groups) {
    for (const table of [words(...codes), t.head, t.hhea, t.hmtx, t.cmap, t.glyf, mode ? null : t.GPOS, mode ? null : t.GSUB]) {
      inputs.push(words(table?.length ?? 0))
      if (table) inputs.push(table)
    }
  }
  return fontGlyphs(Buffer.concat(inputs))
}

export function squarePage(groups, em, columns) {
  return rasterize(groups, em, 1, [columns])
}

export function paintGroups(groups, em, cell) {
  const mode = cell ? 2 : 0
  const raw = rasterize(groups, em, mode, cell ?? [])
  let at = 0
  const word = () => { at += 4; return raw.readUInt32LE(at - 4) }
  const take = n => { at += n; return raw.subarray(at - n, at) }
  const glyphs = new Map()
  for (const group of groups) {
    const units = word(), above = word(), below = word()
    group.above = above * 1000 / units
    group.below = ((65536 - below) & 65535) * 1000 / units
    for (const [index, code] of group.codes.entries()) {
      const step = Math.round(word() * 1000 / units), w = word(), h = word(), x = word(), y = word()
      const alpha = take(w * h * (mode === 2 ? 4 : 1))
      glyphs.set(code, cell ? { advance: x, rgba: alpha } : { code, step, w, h, x, y, alpha, group, index })
    }
    if (mode === 0) group.pairs = take(group.codes.length ** 2)
  }
  if (at !== raw.length) throw Error("Inconsistent glyph batch")
  return glyphs
}
