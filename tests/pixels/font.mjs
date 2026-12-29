// node --test tests/pixels/font.mjs
// Reads back what tools/art/font.mjs writes, the way engine/src/font.blood does. It needs the packages of tools/art.
import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { stampLetters } from "../../tools/art/letters.mjs"
import { createHash } from "node:crypto"
import { paintGroups, squarePage, subset } from "./woff.mjs"
import { stampFont } from "../../tools/art/font.mjs"

const number = text => [...text].reduce((n, c) => { const six = c.charCodeAt(0) - 40; return n * 64 + (six > 52 ? six - 1 : six) }, 0)
const names = ["x", "y", "w", "h", "step", "right", "below", "row", "column"]
const read = source => source.match(/marks: "([^"]*)"/)[1].split("\n")
  .map(line => ({ code: number(line.slice(0, 3)), ...Object.fromEntries(names.map((name, i) => [name, number(line.slice(3 + 2 * i, 5 + 2 * i))])) }))
const old = () => ({ width: 16, height: 8, data: Buffer.alloc(16 * 8 * 4, 77) })
const area = { x: 16, y: 8, w: 512, h: 512 }
const made = stampFont(old(), { ...area, more: "€ő" }), marks = read(made.source), alpha = (x, y) => made.image.data[(y * made.image.width + x) * 4 + 3]

test("letters are sorted, apart from each other and inside the area", () => {
  assert.deepEqual(marks.slice(0, 96).map(mark => mark.code), Array.from({ length: 96 }, (_, i) => 32 + i))
  marks.forEach((mark, i) => assert.ok(!i || mark.code > marks[i - 1].code))
  for (const char of "Àÿ€ő") assert.ok(marks.some(mark => mark.code === char.codePointAt(0)), char)
  const taken = new Set()
  for (const { x, y, w, h } of marks) for (let i = 0; i < w * h; i++) {
    const column = x + i % w, row = y + Math.floor(i / w), at = row * 4096 + column
    assert.ok(!taken.has(at) && column >= area.x && column < area.x + area.w && row >= area.y && row < area.y + area.h)
    taken.add(at)
  }
})

test("alpha is the distance to the outline", () => {
  // The stem of an I is straight, so alpha falls by an eighth for each texel across it.
  const { x, y, w, h } = marks[73 - 32], row = y + (h >> 1), across = Array.from({ length: w }, (_, i) => alpha(x + i, row))
  assert.equal(across[0], 0)
  const slope = across.slice(1).map((n, i) => n - across[i]).filter((n, i) => across[i] > 0 && across[i + 1] < 160 && n > 0)
  assert.ok(slope.length > 2)
  for (const step of slope) assert.ok(Math.abs(step - 255 / 8) < 2.5, `${step}`)
  // Capitals stand on the baseline, whatever the size of the letters in the atlas.
  for (const em of [48, 40, 64]) {
    const { source, image } = em === 48 ? made : stampFont(old(), { ...area, h: 900, em }), mark = read(source)[72 - 32]
    const at = i => image.data[((mark.y + i) * image.width + mark.x + 7) * 4 + 3]
    let low = mark.h - 1
    while (at(low) < 128) low--
    const edge = low + 0.5 + (at(low) - 127.5) / (at(low) - at(low + 1))
    assert.ok(Math.abs((edge - mark.h / 2) / em + (mark.below - 2048) / 1000) < 0.003, `${em}`)
  }
})

test("the rest of the atlas stays and grows", () => {
  assert.deepEqual([made.image.width, made.image.height], [528, 520])
  for (let y = 0; y < 8; y++) assert.ok(made.image.data.subarray(y * 528 * 4, (y * 528 + 16) * 4).every(n => n === 77))
})

test("what cannot work is refused", () => {
  assert.throws(() => stampFont(old(), { ...area, more: "漢" }), /has no 漢/)
  assert.throws(() => stampFont(old(), { ...area, h: 100 }), /need \d+ rows/)
  assert.throws(() => stampFont(old(), { ...area, weight: 450 }), /no fira-sans of weight 450/)
})

// Before the port these tables came from measuring each pair twice in
// Canvas. Includes the #& contextual ligature and the Latin-extended subset.
test("WOFF2 advances, placements and pair tables match the reference", () => {
  assert.equal(createHash("sha256").update(made.source).digest("hex"),
    "76f425461aa420716874af2c7f3fbe84b6ddf660e75f557269836094b0fb3290")
  const other = stampFont(old(), { ...area, h: 1024, family: "cinzel", weight: 900, em: 42 })
  assert.equal(createHash("sha256").update(other.source).digest("hex"),
    "6607087e75b5c93cb3f3e2b33e23c44d1b57b96614e5dfdfb9d62da2581e3ab0")
})

test("transformed outlines reject missing bytes, bad stream lengths and invalid component data", () => {
  const tables = subset(new URL("../../tools/art/node_modules/@fontsource/fira-sans/files/fira-sans-latin-600-normal.woff2", import.meta.url))
  const draw = glyf => paintGroups([{ codes: [65, 192], tables: { ...tables, glyf } }], 48)
  for (const size of [0, 35, tables.glyf.length - 1]) assert.throws(() => draw(tables.glyf.subarray(0, size)), /WOFF2|TrueType/)
  for (let i = 8; i < 36; i += 4) {
    const copy = Buffer.from(tables.glyf)
    copy.writeUInt32BE(0xffffffff, i)
    assert.throws(() => draw(copy), /WOFF2/)
  }
  const copy = Buffer.from(tables.glyf)
  copy.writeUInt16BE(0xffff, 36)
  assert.throws(() => draw(copy), /WOFF2|TrueType/)
  assert.ok(draw(tables.glyf).get(192).alpha.some(v => v > 128))
})

test("a page fits exactly its grid and keeps subset order", () => {
  const tables = subset(new URL("../../tools/art/node_modules/@fontsource/fira-sans/files/fira-sans-latin-600-normal.woff2", import.meta.url))
  const batch = codes => ({ tables, codes })
  const together = squarePage([batch([65, 66, 67, 68])], 40, 2)
  assert.equal(together.toString("ascii", 8, 12), "WEBP")
  assert.deepEqual(squarePage([batch([65]), batch([66, 67, 68])], 40, 2), together)
  assert.notDeepEqual(squarePage([batch([66, 67, 68]), batch([65])], 40, 2), together)
  assert.throws(() => squarePage([], 40, 1), /WOFF2/)
  assert.throws(() => squarePage([batch([65, 66])], 40, 1), /WOFF2/)
  assert.throws(() => squarePage([batch([65])], 96, 19), /WOFF2/)
})

test("native atlas commands preserve neighboring paint and leave failed stamps untouched", t => {
  const dir = mkdtempSync(join(tmpdir(), "rend-font-")), path = join(dir, "face.png")
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (mode, obj) => execFileSync("./rend", ["font", mode, path, JSON.stringify(obj)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const read = () => decodePng(readFileSync(path), path)
  const plain = { x: 0, y: 0, w: 512, h: 512 }
  const face = stampFont(old(), plain)
  assert.equal(run("latin", plain), face.source)
  assert.deepEqual(read().data, face.image.data)
  const initial = readFileSync(path)
  run("latin", plain)
  assert.deepEqual(readFileSync(path), initial)

  // A nonzero origin used to switch a gray atlas to RGBA on its second build.
  rmSync(path)
  const padded = { ...plain, x: 8, y: 8 }
  run("latin", padded)
  const offset = readFileSync(path)
  run("latin", padded)
  assert.deepEqual(readFileSync(path), offset)

  const painted = old()
  painted.data.set([50, 100, 150, 0, 80, 30, 5, 64])
  writeFileSync(path, encodePng(painted))
  const expected = stampFont(painted, area)
  assert.equal(run("latin", area), expected.source)
  assert.deepEqual(read().data, expected.image.data)
  const grid = { x: 4, y: 7, w: 20, h: 27, columns: 18 }
  assert.equal(run("letters", grid), stampLetters(expected.image, grid) + "\n")
  assert.deepEqual(read().data, expected.image.data)
  const saved = readFileSync(path)
  assert.throws(() => run("letters", { ...grid, x: 500 }), /do not fit/)
  assert.throws(() => run("latin", { ...plain, more: "漢" }), /has no 漢/)
  assert.deepEqual(readFileSync(path), saved)
})
