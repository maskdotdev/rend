// Write a game's square letters as pictures numbered from first, and print their Blood table.
// Install the fonts first with npm --prefix tools/art/noto ci. They are too large to come with the other art tools.
// node tools/art/squares.mjs art '{"language":"jp","letters":"山と海","namespace":"game"}' > src/jp.blood
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { characters, digits } from "./font.mjs"
import { paintGroups, subset } from "./woff.mjs"
import { fontPage } from "../export/resolver.mjs"

const fonts = createRequire(new URL("./noto/package.json", import.meta.url))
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
    if (wanted?.size === 0) break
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

  const order = [...codes.keys()], pictures = []
  for (let start = 0; start < order.length; start += per) {
    const page = order.slice(start, start + per)
    const files = new Map()
    for (const code of page) {
      const file = codes.get(code)
      if (!files.has(file)) files.set(file, [])
      files.get(file).push(code)
    }
    const groups = [...files].map(([file, codes]) => ({ tables: subset(file), codes }))
    const painted = paintGroups(groups, em, 1)
    const header = Buffer.alloc(12)
    header.writeUInt32LE(cell)
    header.writeUInt32LE(columns, 4)
    header.writeUInt32LE(page.length, 8)
    pictures.push(fontPage(Buffer.concat([header, ...page.map(code => painted.get(code).alpha)])))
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
