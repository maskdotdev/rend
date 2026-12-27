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
import { brotliDecompressSync } from "node:zlib"
import { decodePng, encodePng } from "../lib/png.mjs"

const require = createRequire(new URL("./package.json", import.meta.url))
const REACH = 4 // texels on either side of an edge. engine/shaders/quads.frag knows it as well
const FINE = 16 // the outline is measured on a grid this much finer than the texels
const UNIT = 1000 // metrics are in thousandths of the size
const BOX = 127 // stands for every character that the font lacks

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** The characters that a WOFF2 file has a glyph for. A canvas would draw others in some font of this computer. */
function characters(file) {
  const bytes = readFileSync(file)
  let at = 48, start = 0, found
  const length = () => { let n = 0, byte; do { byte = bytes[at++]; n = n * 128 + (byte & 127) } while (byte & 128); return n }
  for (let i = bytes.readUInt16BE(12); i--;) {
    const flags = bytes[at++], tag = flags & 63, own = tag === 63 ? bytes.toString("latin1", at, at += 4) : tag
    let size = length()
    // Only glyf and loca come transformed as version 0, every other table as any other version.
    if ((tag === 10 || tag === 11) === (flags >> 6 === 0)) size = length()
    if (own === 0 || own === "cmap") found = start
    start += size
  }
  const map = brotliDecompressSync(bytes.subarray(at, at + bytes.readUInt32BE(20))).subarray(found), codes = new Set()
  for (let i = 0; i < map.readUInt16BE(2); i++) {
    const table = map.subarray(map.readUInt32BE(8 + 8 * i)), format = table.readUInt16BE(0)
    if (format === 12) for (let g = 0; g < table.readUInt32BE(12); g++) {
      for (const code of range(table.readUInt32BE(16 + 12 * g), table.readUInt32BE(20 + 12 * g))) codes.add(code)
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

/** Replaces every cell of `field` with its squared distance to the nearest one that is 0, one line at a time. */
function nearest(field, width, height) {
  const longest = Math.max(width, height), line = new Float64Array(longest), hull = new Int32Array(longest), from = new Float64Array(longest + 1)
  const pass = (start, step, count) => {
    for (let i = 0; i < count; i++) line[i] = field[start + i * step]
    let k = -1
    for (let i = 0; i < count; i++) {
      if (line[i] === Infinity) continue
      let cross = -Infinity
      while (k >= 0 && (cross = (line[i] + i * i - line[hull[k]] - hull[k] * hull[k]) / (2 * i - 2 * hull[k])) <= from[k]) k--
      hull[++k] = i
      from[k] = k ? cross : -Infinity
    }
    if (k < 0) return
    from[k + 1] = Infinity
    for (let i = 0, j = 0; i < count; i++) {
      while (from[j + 1] < i) j++
      field[start + i * step] = (i - hull[j]) ** 2 + line[hull[j]]
    }
  }
  for (let x = 0; x < width; x++) pass(x, width, height)
  for (let y = 0; y < height; y++) pass(y * width, 1, width)
}

/** One glyph as distances. `paint(g)` draws it around its origin, `box` holds its left, top, right and bottom in texels. */
function distances(createCanvas, paint, [left, top, right, bottom]) {
  // The outermost texels lie past the reach of the edge, so nothing of the letter is ever cut off.
  const rim = REACH + 0.5, w = Math.ceil(right - left + 2 * rim), h = Math.ceil(bottom - top + 2 * rim)
  const x = (left + right - w) / 2, y = (top + bottom - h) / 2, across = w * FINE, down = h * FINE
  const g = createCanvas(across, down).getContext("2d")
  g.setTransform(FINE, 0, 0, FINE, -x * FINE, -y * FINE)
  paint(g)
  const { data } = g.getImageData(0, 0, across, down), inside = i => data[4 * i + 3] >= 128
  const out = new Float64Array(across * down), within = new Float64Array(across * down)
  for (let i = 0; i < out.length; i++) (inside(i) ? within : out)[i] = Infinity
  nearest(out, across, down)
  nearest(within, across, down)
  const alpha = new Uint8Array(w * h)
  for (let row = 0; row < h; row++) for (let column = 0; column < w; column++) {
    // The middle of a texel is the corner of four fine cells. The edge runs between two of their middles.
    let sum = 0
    for (const i of [0, 1, across, across + 1]) {
      const cell = ((row + 0.5) * FINE - 1) * across + (column + 0.5) * FINE - 1 + i
      sum += inside(cell) ? Math.sqrt(within[cell]) - 0.5 : 0.5 - Math.sqrt(out[cell])
    }
    alpha[row * w + column] = Math.round(Math.min(Math.max(0.5 + sum / 4 / FINE / (2 * REACH), 0), 1) * 255)
  }
  return { w, h, alpha, x: x + w / 2, y: y + h / 2 }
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
const digits = (value, count) => {
  if (!(value >= 0 && value < 64 ** count)) throw Error("A letter is too large for the table. Try a smaller em.")
  return range(1, count).map(i => {
    const six = Math.floor(value / 64 ** (count - i)) % 64
    return String.fromCharCode(40 + six + (six >= 52))
  }).join("")
}

/** Writes the font into `image`, which is { width, height, data } in RGBA, and returns what it became and the Blood source. */
export function stampFont(image, { x, y, w, h, family = "fira-sans", weight = 600, em = 48, more = "", name = "FACE", namespace }) {
  const { createCanvas, GlobalFonts } = require("@napi-rs/canvas")
  const files = join(dirname(require.resolve(`@fontsource/${family}/package.json`)), "files")
  const wanted = [...new Set([...range(32, 126), ...range(0xc0, 0xff), ...Array.from(more, c => c.codePointAt(0))])]
  // Fontsource cuts a font into files by script. Text may mix them, so the canvas gets all that are needed at once.
  const missing = new Set(wanted), names = []
  for (const script of ["latin", "latin-ext", "greek", "greek-ext", "cyrillic", "cyrillic-ext", "vietnamese"]) {
    const file = join(files, `${family}-${script}-${weight}-normal.woff2`)
    if (!missing.size || !existsSync(file)) continue
    const has = characters(file), before = missing.size
    for (const code of missing) if (has.has(code)) missing.delete(code)
    if (missing.size === before) continue
    const own = `${family}-${script}-${weight}`
    if (!GlobalFonts.has(own) && !GlobalFonts.registerFromPath(file, own)) throw Error("Cannot load " + file)
    names.push(own)
  }
  if (!names.length) throw Error(`There is no ${family} of weight ${weight} in tools/art/package.json.`)
  if (missing.size) throw Error(`${family} has no ${[...missing].map(code => String.fromCodePoint(code)).join(" ")}`)

  const pen = createCanvas(1, 1).getContext("2d"), measure = text => pen.measureText(text)
  pen.font = `${UNIT}px ${names.join(", ")}`
  const { fontBoundingBoxAscent: above, fontBoundingBoxDescent: below } = measure("x"), capital = measure("H").actualBoundingBoxAscent
  const texel = em / UNIT, glyphs = wanted.map(code => {
    const text = String.fromCodePoint(code), size = measure(text)
    // The canvas rounds these outwards, and an empty box means a space.
    const box = [-size.actualBoundingBoxLeft, -size.actualBoundingBoxAscent, size.actualBoundingBoxRight, size.actualBoundingBoxDescent]
      .map(n => n * texel)
    // At a small size the canvas would move the outline to its pixels before the transform enlarges it.
    const paint = g => { g.scale(texel, texel); g.font = pen.font; g.fillText(text, 0, 0) }
    const ink = code !== 32 && box[2] > box[0] && box[3] > box[1]
    return { code, step: Math.round(size.width), ...(ink ? distances(createCanvas, paint, box) : { w: 0, h: 0, x: 0, y: 0 }) }
  })
  const thick = 0.07 * em, wide = 0.5 * em, tall = capital * texel, side = 0.05 * em
  glyphs.push({ code: BOX, step: 600, ...distances(createCanvas, g => {
    g.lineWidth = thick
    g.strokeRect(side + thick / 2, -tall + thick / 2, wide - thick, tall - thick)
  }, [side, -tall, side + wide, 0]) })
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
    data.set([255, 255, 255, glyph.alpha[i]], ((y + glyph.top + Math.floor(i / glyph.w)) * width + x + glyph.left + i % glyph.w) * 4)
  }

  // Letters that push their neighbors alike share a row or a column of the kerning. A step is a hundredth of the size.
  const texts = glyphs.map(({ code }) => code === BOX ? "" : String.fromCodePoint(code))
  const widths = kerning => { pen.fontKerning = kerning; return texts.map(a => texts.map(b => a && b ? measure(a + b).width : 0)) }
  const near = widths("normal"), apart = widths("none")
  const pairs = near.map((row, i) => row.map((n, j) => Math.min(Math.max(Math.round((n - apart[i][j]) / 10), -48), 15)))
  const classes = lines => {
    const kinds = [...new Set(lines.map(line => line.join()))]
    return [lines.map(line => kinds.indexOf(line.join())), kinds.map(kind => kind.split(",").map(Number))]
  }
  const [rows, short] = classes(pairs), [columns, turned] = classes(short[0].map((_, j) => short.map(row => row[j])))
  const marks = glyphs.map((glyph, i) => digits(glyph.code, 3) + [x + (glyph.left ?? 0), y + (glyph.top ?? 0), glyph.w, glyph.h, glyph.step,
    Math.round(glyph.x / texel) + 2048, Math.round(glyph.y / texel) + 2048, rows[i], columns[i]].map(n => digits(n, 2)).join("")).join("\n")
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
