// Write a game's square letters as pictures numbered from first, and print their Blood table.
// Install the fonts first with npm --prefix tools/art/noto ci. They are too large to come with the other art tools.
// node tools/art/squares.mjs art '{"language":"jp","letters":"山と海","namespace":"game"}' > src/jp.blood
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"
import { setImmediate } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { characters, digits, distances, glyphBatch } from "./font.mjs"
import { loadCanvas } from "./pack.mjs"

const fonts = createRequire(new URL("./noto/package.json", import.meta.url))
const STEP = 5 // of a distance. It moves an edge by a twelfth of a texel at most and saves a third of the download
const square = /[\p{Unified_Ideograph}\u3001-\u301f\u3041-\u3096\u309d-\u30ff\u3105-\u312f\u3131-\u318e\u31f0-\u31ff\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\u{2f800}-\u{2fa1f}]/u

// The last numbered files hold the most common letters. Use the actual maps, since the
// broad ranges in CSS can name a letter missing from that file.
export function squareLetters({ language, letters, set, weight = 500 }) {
  if (!["jp", "kr", "sc", "tc"].includes(language)) throw Error("Choose jp, kr, sc or tc for language.")
  if (set === "hangul" && language !== "kr") throw Error('Choose language "kr" for the Hangul set.')
  if (set === undefined ? typeof letters !== "string" : letters !== undefined || !["all", "hangul"].includes(set))
    throw Error('Give letters or a set of "all" or "hangul".')
  const wanted = set ? null : new Set(Array.from(letters, c => c.codePointAt(0)))
  const family = "noto-sans-" + language
  let folder
  try { folder = join(dirname(fonts.resolve(`@fontsource/${family}/package.json`)), "files") }
  catch { throw Error("Install the fonts for square letters with npm --prefix tools/art/noto ci") }
  const parts = readdirSync(folder).filter(file => file.endsWith(`-${weight}-normal.woff2`))
    .map(file => Number(file.split("-")[3])).filter(Number.isInteger).sort((a, b) => b - a)
  if (!parts.length) throw Error(`No ${family} of weight ${weight}. Choose 100 to 900 in hundreds.`)
  const codes = new Map()
  for (const part of parts) {
    const file = join(folder, `${family}-${part}-${weight}-normal.woff2`)
    for (const code of characters(file)) {
      if (set === "hangul" && (code < 0xac00 || code > 0xd7a3)) continue
      if (!square.test(String.fromCodePoint(code)) || codes.has(code)) continue
      if (wanted && !wanted.delete(code)) continue
      codes.set(code, file)
    }
  }
  if (wanted?.size) throw Error(`${family} has no square for ${[...wanted].map(n => String.fromCodePoint(n)).join(" ")}`)
  if (!codes.size) throw Error("Choose some letters in this language.")
  return codes
}

export async function squares(options) {
  const codes = squareLetters(options)
  const { language, weight = 500, em = 40, side = 1024, first = 1, name = language.toUpperCase(), namespace } = options
  if (!Number.isInteger(em) || em < 16 || em > 96) throw Error("Choose an em from 16 to 96.")
  const cell = em + 12, columns = Math.floor(side / cell), per = columns * columns
  if (!Number.isInteger(side) || side % 8 || side > 2048 || columns < 1)
    throw Error(`Choose a side divisible by 8, from ${cell} to 2048.`)
  if (!/^[A-Z][A-Z0-9_]*$/.test(name) || namespace !== undefined && !/^[a-z][a-z0-9_]*$/.test(namespace))
    throw Error("Use a Blood constant name and package namespace.")
  if (!Number.isInteger(first) || first < 1 || first + Math.ceil(codes.size / per) > 0x40000000)
    throw Error("Give the first picture a file number starting at 1.")

  const { createCanvas, GlobalFonts } = loadCanvas()
  const order = [...codes.keys()], pictures = []
  for (let start = 0; start < order.length; start += per) {
    const page = order.slice(start, start + per)
    const width = 8 * Math.ceil(Math.min(columns, page.length) * cell / 8)
    const height = 8 * Math.ceil(Math.ceil(page.length / columns) * cell / 8)
    const canvas = createCanvas(width, height), pen = canvas.getContext("2d"), image = pen.createImageData(width, height)
    const batch = glyphBatch(), masks = []
    for (const [i, code] of page.entries()) {
      // Let the canvas release native pixel buffers between batches of outlines.
      if (i % 16 === 0) await setImmediate()
      const file = codes.get(code), own = basename(file, ".woff2")
      if (!GlobalFonts.has(own) && !GlobalFonts.registerFromPath(file, own)) throw Error("Cannot load " + file)
      // Noto's square reaches from 0.88 above the baseline to 0.12 below it.
      const x = em / 2, y = -0.38 * em, half = (cell - 9) / 2
      const { alpha } = distances(createCanvas, g => {
        g.scale(em / 1000, em / 1000)
        g.font = `1000px ${own}`
        g.fillText(String.fromCodePoint(code), 0, 0)
      }, [x - half, y - half, x + half, y + half], 8, batch)
      masks.push(alpha)
    }
    batch.flush()
    for (const [i, alpha] of masks.entries()) {
      const left = i % columns * cell, top = Math.floor(i / columns) * cell
      for (let p = 0; p < alpha.length; p++) {
        image.data[4 * ((top + Math.floor(p / cell)) * width + left + p % cell) + 3] = STEP * Math.round(alpha[p] / STEP)
      }
    }
    // Only alpha holds anything, and WebP keeps that exactly at any quality.
    pen.putImageData(image, 0, 0)
    pictures.push(await canvas.encode("webp", 1))
  }

  const cells = order.map((code, i) => [code, i]).sort(([a], [b]) => a - b)
    .map(([code, i]) => digits(code, 3) + digits(i, 3)).join("")
  const source = `${namespace ? "namespace " + namespace + "\n\n" : ""}// noto-sans-${language} ${weight}, written by tools/art/squares.mjs.
${namespace ? "pub " : ""}const ${name}: rend.Squares = rend.Squares {
    first: ${first}, columns: ${columns}, em: ${em},
    cells: "${cells}"
}
`
  return { source, pictures }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, options] = process.argv.slice(2)
  if (!folder || !options) throw Error('Usage: node tools/art/squares.mjs DIR \'{"language":"jp","letters":"山と海"}\'')
  const settings = JSON.parse(options), { source, pictures } = await squares(settings)
  mkdirSync(folder, { recursive: true })
  const files = pictures.map((bytes, i) => {
    const file = join(folder, `${settings.language}-${(settings.first ?? 1) + i}.webp`)
    writeFileSync(file, bytes)
    return file
  })
  process.stdout.write(source)
  console.error(JSON.stringify(files))
}
