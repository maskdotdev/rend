// Writes the letters that rend.Font draws into free space of a game's atlas.
//
//   node tools/art/font.mjs examples/NAME/assets/atlas.png '{"x":0,"y":512,"w":512,"h":512}' > examples/NAME/src/face.blood
//
// Replaces that area of the PNG, which grows when the area reaches past it, and prints the `rend.Font` constant.
// With `namespace` it prints a whole Blood file for the game to keep. `family` and `weight` choose a font from
// tools/art/package.json, `more` lists characters beside ASCII and À to ÿ, `name` names the constant and `em` is the
// size of the letters in texels.
//
// A texel's alpha says how far the edge of the letter is: 0.5 on it, 1 from 4 texels inside and 0 from 4 outside.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { subset, paintGroups } from "./woff.mjs"
import { fontDistances } from "../export/resolver.mjs"
import { decodePng, encodePng } from "../lib/png.mjs"

const require = createRequire(new URL("./package.json", import.meta.url))
const UNIT = 1000 // metrics are in thousandths of the size
const BOX = 127 // stands for every character that the font lacks

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** Read the actual Unicode coverage of a Fontsource subset. */
export function characters(file, { cmap: map } = subset(file)) {
  const codes = new Set()
  for (let i = 0; i < map.readUInt16BE(2); i++) {
    const table = map.subarray(map.readUInt32BE(8 + 8 * i)), format = table.readUInt16BE(0)
    if (format === 12) for (let g = 0; g < table.readUInt32BE(12); g++) {
      const first = table.readUInt32BE(16 + 12 * g), last = table.readUInt32BE(20 + 12 * g)
      if (first > last || last > 0x10ffff) throw Error("Invalid Unicode range in " + file)
      for (let code = first; code <= last; code++) codes.add(code)
    }
    if (format !== 4) continue
    const twice = table.readUInt16BE(6)
    for (let s = 0; s < twice; s += 2) {
      const [last, first, delta, offset] = [14, 16 + twice, 16 + 2 * twice, 16 + 3 * twice].map(part => table.readUInt16BE(part + s))
      for (const code of first > last ? [] : range(first, last)) {
        const glyph = offset ? table.readUInt16BE(16 + 3 * twice + s + offset + 2 * (code - first)) : code + delta & 0xffff
        if (glyph && code !== 0xffff) codes.add(code)
      }
    }
  }
  return codes
}

// A caller supplying its own high-resolution masks can send them in
// bounded batches. Only the small destination masks survive a flush.
export function glyphBatch() {
  let buffers = [], outputs = [], bytes = 0
  function flush() {
    if (!bytes) return
    const result = fontDistances(Buffer.concat(buffers, bytes))
    let at = 0
    for (const alpha of outputs) {
      alpha.set(result.subarray(at, at + alpha.length))
      at += alpha.length
    }
    if (result.length !== at) throw Error("Invalid glyph batch length")
    buffers = []
    outputs = []
    bytes = 0
  }
  function add(data, w, h, fine) {
    const input = Buffer.alloc(12 + w * h * fine * fine / 8)
    input.writeUInt32LE(w)
    input.writeUInt32LE(h, 4)
    input.writeUInt32LE(fine, 8)
    for (let j = 12, i = 3; j < input.length; j++, i += 32) {
      let value = 0
      for (let k = 0; k < 8; k++) value |= (data[i + k * 4] >> 7) << k
      input[j] = value
    }
    const alpha = new Uint8Array(w * h)
    buffers.push(input)
    outputs.push(alpha)
    bytes += input.length
    if (bytes >= 1 << 20) flush()
    return alpha
  }
  return { add, flush }
}

/** Finds a place for every glyph, tall ones first, each as low and then as far left as it goes. Returns the height used. */
function pack(glyphs, width) {
  const skyline = new Uint16Array(width)
  let used = 0
  for (const glyph of [...glyphs].sort((a, b) => b.h - a.h || b.w - a.w)) {
    if (glyph.w > width) throw Error("A letter is wider than the area.")
    let best = Infinity
    for (let x = 0; x + glyph.w <= width; x++) {
      let y = 0
      for (let i = x; i < x + glyph.w; i++) y = Math.max(y, skyline[i])
      if (y < best) { best = y; glyph.left = x }
    }
    glyph.top = best
    skyline.fill(best + glyph.h, glyph.left, glyph.left + glyph.w)
    used = Math.max(used, best + glyph.h)
  }
  return used
}

// Six bits in a character that needs no escape in Blood, from ( on and without the backslash.
export const digits = (value, count) => {
  if (!(value >= 0 && value < 64 ** count)) throw Error("A letter is too large for the table. Try a smaller em.")
  return range(1, count).map(i => {
    const six = Math.floor(value / 64 ** (count - i)) % 64
    return String.fromCharCode(40 + six + (six >= 52))
  }).join("")
}

/** Writes the font into `image`, which is { width, height, data } in RGBA, and returns what it became and the Blood source. */
export function stampFont(image, { x, y, w, h, family = "fira-sans", weight = 600, em = 48, more = "", name = "FACE", namespace }) {
  const files = join(dirname(require.resolve(`@fontsource/${family}/package.json`)), "files")
  const wanted = [...new Set([...range(32, 126), ...range(0xc0, 0xff), ...Array.from(more, c => c.codePointAt(0))])]
  // Never use an installed system font to substitute a missing character.
  const missing = new Set(wanted), groups = []
  for (const script of ["latin", "latin-ext", "greek", "greek-ext", "cyrillic", "cyrillic-ext", "vietnamese"]) {
    const file = join(files, `${family}-${script}-${weight}-normal.woff2`)
    if (!missing.size || !existsSync(file)) continue
    const tables = subset(file), has = characters(file, tables)
    const codes = [...missing].filter(code => has.has(code))
    if (!codes.length) continue
    for (const code of codes) missing.delete(code)
    groups.push({ tables, codes })
  }
  if (!groups.length) throw Error(`There is no ${family} of weight ${weight} in tools/art/package.json.`)
  if (missing.size) throw Error(`${family} has no ${[...missing].map(code => String.fromCodePoint(code)).join(" ")}`)
  groups[0].codes.push(BOX)
  const glyphs = [...paintGroups(groups, em).values()]
  const { above, below } = groups[0]
  glyphs.sort((a, b) => a.code - b.code)

  const drawn = glyphs.filter(glyph => glyph.w), used = pack(drawn, w)
  if (used > h) throw Error(`The letters need ${used} rows in an area ${w} wide. It has ${h}.`)
  if ([x, y, w, h].some(n => !Number.isInteger(n) || n < 0) || x + w > 4096 || y + h > 4096)
    throw Error("The area must lie within 4096 by 4096 texels.")
  const eight = n => Math.ceil(n / 8) * 8
  const width = Math.max(image.width, eight(x + w)), height = Math.max(image.height, eight(y + h))
  const data = Buffer.alloc(width * height * 4)
  for (let row = 0; row < image.height; row++) data.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), row * width * 4)
  for (let row = y; row < y + h; row++) data.fill(0, (row * width + x) * 4, (row * width + x + w) * 4)
  for (const glyph of drawn) for (let i = 0; i < glyph.alpha.length; i++) {
    const at = ((y + glyph.top + Math.floor(i / glyph.w)) * width + x + glyph.left + i % glyph.w) * 4
    data[at] = data[at + 1] = data[at + 2] = 255
    data[at + 3] = glyph.alpha[i]
  }

  // Letters that push their neighbors alike share a row or a column of the kerning. A step is a hundredth of the size.
  const pairs = glyphs.map(a => glyphs.map(b => a.group === b.group
    ? a.group.pairs[a.index * a.group.codes.length + b.index] - 48 : 0))
  const classes = lines => {
    const kinds = [...new Set(lines.map(line => line.join()))]
    return [lines.map(line => kinds.indexOf(line.join())), kinds.map(kind => kind.split(",").map(Number))]
  }
  const [rows, short] = classes(pairs), [columns, turned] = classes(short[0].map((_, j) => short.map(row => row[j])))
  const marks = glyphs.map((glyph, i) => digits(glyph.code, 3) + [x + (glyph.left ?? 0), y + (glyph.top ?? 0), glyph.w, glyph.h, glyph.step,
    glyph.x, glyph.y, rows[i], columns[i]].map(n => digits(n, 2)).join("")).join("\n")
  const kerns = short.map((_, i) => turned.map(column => digits(column[i] + 48, 1)).join("")).join("\n")
  const text = `// ${family} ${weight}, written by tools/art/font.mjs. Its letters are in the atlas at ${x}, ${y}, ${w} by ${used}.
${namespace ? "pub " : ""}const ${name}: rend.Font = rend.Font {
    em: ${em}, rise: ${Math.round(UNIT * above / (above + below))}, line: ${Math.round(above + below)}, kinds: ${turned.length},
    marks: "${marks}",
    kerns: "${kerns}"
}
`
  const source = namespace ? `namespace ${namespace}\n\n${text}` : text, texels = drawn.reduce((sum, glyph) => sum + glyph.w * glyph.h, 0)
  return { image: { width, height, data }, source, used, count: drawn.length, texels }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [path, area] = process.argv.slice(2)
  if (!path || !area) throw Error(`Usage: node tools/art/font.mjs ATLAS.png '{"x":0,"y":0,"w":512,"h":512}'`)
  const old = existsSync(path) ? readFileSync(path) : undefined, options = JSON.parse(area)
  const made = stampFont(old ? decodePng(old, path) : { width: 0, height: 0, data: Buffer.alloc(0) }, options)
  // Letters are gradients. Painted pictures around them may not be.
  const bytes = [true, false].map(soft => encodePng({ ...made.image, soft })).sort((a, b) => a.length - b.length)[0]
  writeFileSync(path, bytes)
  process.stdout.write(made.source)
  console.error(`${made.count} letters use ${options.w} by ${made.used} texels, ${Math.round(100 * made.texels / options.w / made.used)}% of them filled. ` +
    `The atlas is ${made.image.width} by ${made.image.height} and grew from ${old?.length ?? 0} to ${bytes.length} bytes.`)
}
