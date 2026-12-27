// node --test tests/pixels/font.mjs
// Reads back what tools/art/font.mjs writes, the way engine/src/font.blood does. It needs the packages of tools/art.
import assert from "node:assert/strict"
import test from "node:test"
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
