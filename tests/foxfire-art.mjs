import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { drawAtlas } from "../examples/foxfire/art.mjs"
import { artPng } from "../tools/art/png.mjs"
import { decodePng } from "../tools/lib/png.mjs"

const read = name => decodePng(readFileSync(new URL("../examples/foxfire/assets/" + name + ".png", import.meta.url)))

test("Foxfire rebuilds three poses, the hanging branch and letters without touching the painted sprites", async () => {
  const atlas = read("atlas"), bough = read("bough")
  const original = Buffer.from(atlas.data)
  const { image, source } = await drawAtlas(atlas, bough)
  assert.deepEqual(atlas.data, original)
  const again = await drawAtlas(image, bough)
  assert.equal(source, again.source)
  assert.deepEqual(again.image.data, image.data)
  const pixel = (x, y) => image.data.readUInt32BE((y * image.width + x) * 4)
  let branch = 0
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    if (x >= 100 && x < 338 && y < 238) {
      if ((pixel(x, y) & 255) > 127) branch++
    } else if (x < 342 && y < 138 || x < 40 && y < 186) assert.equal(pixel(x, y), 0)
    else if (!(x < 336 && y >= 248 && y < 336 || x >= 664 && y < 108))
      assert.equal(pixel(x, y), original.readUInt32BE((y * image.width + x) * 4))
  }
  assert.ok(branch > 1000)
  const wings = []
  for (const x of [0, 112, 224]) {
    assert.equal(pixel(x + 28, 248 + 38), 0xffe9a8ff)
    let top = 0
    while (top < 88 && !(pixel(x + 76, 248 + top) & 255)) top++
    wings.push(top)
  }
  assert.ok(wings[0] < wings[1] && wings[1] < wings[2] && wings[2] < 88, wings.join(", "))
  assert.deepEqual(decodePng(artPng(image)), image)
  await assert.rejects(drawAtlas(atlas, { ...bough, width: 0 }), /342×190/)
})

test("adaptive PNG rows round trip narrow, translucent and noisy RGBA", () => {
  for (const width of [1, 2, 17, 101]) {
    const data = Buffer.alloc(width * 16 * 4)
    for (let i = 0; i < data.length; i++) data[i] = i * (i >> 3) + 177
    const image = { data, width, height: 16 }
    assert.deepEqual(decodePng(artPng(image)), image)
    assert.throws(() => artPng({ ...image, data: data.subarray(1) }), /RGBA/)
  }
})
