// node --test tests/pixels/squares.mjs
import assert from "node:assert/strict"
import test from "node:test"
import { squareLetters, squares } from "../../tools/art/squares.mjs"
import { loadCanvas } from "../../tools/art/pack.mjs"

const { createCanvas, loadImage } = loadCanvas()
async function decode(bytes) {
  const image = await loadImage(bytes), pen = createCanvas(image.width, image.height).getContext("2d")
  pen.drawImage(image, 0, 0)
  return pen.getImageData(0, 0, image.width, image.height)
}

const number = text => [...text].reduce((n, c) => n * 64 + c.charCodeAt(0) - (c > "\\" ? 41 : 40), 0)
const read = source => source.match(/cells: "([^"]*)"/)[1].match(/.{6}/g)
  .map(row => [String.fromCodePoint(number(row.slice(0, 3))), number(row.slice(3))])

test("named sets include every Hangul syllable and the rare characters of each font", () => {
  const syllables = squareLetters({ language: "kr", set: "hangul" })
  assert.equal(syllables.size, 11172)
  for (let code = 0xac00; code <= 0xd7a3; code++) assert(syllables.has(code))
  for (const [language, letter] of Object.entries({ jp: "𠮷", kr: "힣", sc: "鹤", tc: "鶴" })) {
    const all = squareLetters({ language, set: "all" })
    assert(all.has(letter.codePointAt(0)))
    assert(!all.has(65))
  }
})

test("a common letter precedes a rare one, regardless of input order", async () => {
  const options = { language: "jp", letters: "髙日本あいう", side: 112, first: 3, namespace: "book" }
  const a = await squares(options)
  assert.deepEqual(a, await squares({ ...options, letters: "ういあ日本髙髙" }))
  assert.match(a.source, /namespace book\n\n.*\npub const JP: rend.Squares/)
  assert.match(a.source, /first: 3, columns: 2/)
  assert.equal(a.pictures.length, 2)
  const cells = read(a.source)
  assert.deepEqual(cells.map(([c]) => c), [...options.letters].sort())
  assert.deepEqual(cells.map(([, i]) => i).sort(), [0, 1, 2, 3, 4, 5])
  assert.equal(new Map(cells).get("髙"), 5)
})

for (const [language, letters] of Object.entries({ jp: "山あ𠮷", kr: "한글힣", sc: "山海风", tc: "山海風" })) {
  test(language + " has a different outline with a clear rim for every letter", async () => {
    const { source, pictures } = await squares({ language, letters })
    const cells = read(source), ink = new Set()
    assert.deepEqual(cells.map(([c]) => c), [...letters].sort())
    const { width, data } = await decode(pictures[0])
    for (const [, i] of cells) {
      const alpha = []
      for (let y = 0; y < 52; y++) for (let x = 0; x < 52; x++) {
        const a = data[(y * width + i * 52 + x) * 4 + 3]
        if (x === 0 || x === 51 || y === 0 || y === 51) assert.equal(a, 0)
        alpha.push(a)
      }
      assert(alpha.some(n => n > 128) && alpha.some(n => n > 0 && n < 128))
      ink.add(alpha.join())
    }
    assert.equal(ink.size, cells.length)
  })
}

test("a missing letter names the character and bad settings fail before painting", async () => {
  const options = { language: "jp", letters: "森" }
  for (const change of [{ side: 127 }, { first: 0 }, { em: 0 }, { weight: 450 }, { language: "en" }, { set: "all" }])
    await assert.rejects(squares({ ...options, ...change }))
  await assert.rejects(squares({ ...options, letters: "森🙂" }), /🙂/)
})
