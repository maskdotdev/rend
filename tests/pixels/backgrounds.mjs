// A page change needs new pixels even if the rest of the quad list stays the same.
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { presentationFolders, sources } from "../../tools/pixels/sources.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { readFileSync, writeFileSync } from "node:fs"
import { portableArt } from "../../tools/export/portable.mjs"
import { decodeWebP } from "../../tools/export/resolver.mjs"
import { alike } from "../../tools/pixels/lossless.mjs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { presentation } from "../../tools/pixels/presentation.mjs"
import { backgroundBytes, opened, packPackets } from "../../tools/pixels/packet-art.mjs"
import { backgroundPages, createQuads } from "../../platform/web/quads.mjs"
import { quadModule } from "../../tools/pixels/build.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"
import { BACKDROP, FINE, SPRITE, crowd, list, paint, quad } from "./quads.mjs"
import { flashes } from "./flash-reference.mjs"
import { moth, tidy } from "./moth.mjs"

after(tidy)

test("desktop artwork converts each WebP and preserves page order, filters and PNGs", async () => {
  const png = encodePng({ width: 1, height: 1, data: Buffer.from([120, 54, 0, 255]) })
  const webp = readFileSync(new URL("../../examples/riftfall/assets/chambers/1.webp", import.meta.url))
  const bank = backgroundBytes([png, webp, png])
  const footer = Buffer.alloc(44)
  footer.write("RPA1")
  footer.writeUInt32LE(3, 8)
  footer.writeUInt32LE(bank.length, 24)
  footer.writeUInt32LE(1, 28)
  footer.writeUInt32LE(png.length, 20)
  const block = (bank, info) => Buffer.concat([png, bank, Buffer.alloc(-(png.length + bank.length) & 3), info])
  const raw = block(bank, footer)
  const result = await portableArt({ presentation: { quads: 1024 } }, raw)
  const tail = result.subarray(-44)
  const pages = backgroundPages(result.subarray(png.length, png.length + tail.readUInt32LE(24)))
  assert.equal(pages.length, 3)
  assert.equal(tail.readUInt32LE(28), 1)
  assert.deepEqual(pages[0], png)
  assert.deepEqual(pages[2], png)
  // The same colors as from WebP, in less than a PNG without row filters takes.
  const room = decodeWebP(webp)
  assert.deepEqual(decodePng(pages[1]), room)
  assert.ok(pages[1].length < 0.9 * encodePng(room).length, `the room takes ${pages[1].length} bytes`)
  // A package from before that still shows the same, and one with another picture does not.
  const older = data => {
    const bank = backgroundBytes([png, encodePng({ ...room, data }), png]), info = Buffer.from(footer)
    info.writeUInt32LE(bank.length, 24)
    return block(bank, info)
  }
  const other = Buffer.from(room.data)
  other[4 * 1000] ^= 1
  assert.ok(alike(result, older(room.data)) && !alike(result, older(other)))
  assert.deepEqual(await portableArt({ presentation: { quads: 1024 } }, result), result)
})

const select = (background, renderer = "quads") =>
  presentation({ renderer, presentation: { background } }, "example", ".").presentation
test("a sharp atlas always produces sharp sprites and excludes custom mip sampling", () => {
  const resolve = options => presentation({ renderer: "quads", presentation: options }, "example", ".").presentation
  assert.equal(resolve({ sharp: true }).sharp, true)
  assert.throws(() => resolve({ sharp: 1 }), /sharp/)
  assert.throws(() => resolve({ sharp: true, fragment: ["wave.frag"] }), /sharp/)
  const game = readGame("riftfall", { renderer: "quads" })
  for (const sharp of [true, false]) {
    const { files } = sources({ ...game, presentation: { ...game.presentation, sharp } })
    assert.ok(files.get("engine/src/canvas.blood").includes("const SHARP_ATLAS: bool = " + sharp))
  }
})

const red = { width: 1, height: 1, data: Buffer.from([255, 0, 0, 255]) }
const blue = { width: 2, height: 1, data: Buffer.from([0, 0, 255, 255, 0, 0, 255, 255]) }

test("a background can be one image or a bounded list of files", () => {
  const paths = ["assets/sky.png", "assets/sea.webp"]
  assert.equal(select(paths[0]).background, paths[0])
  assert.deepEqual(select(paths).background, paths)
  assert.equal(select(["@examples/other/assets/map.png"]).background[0], "@examples/other/assets/map.png")
  for (const bad of [[], Array(65).fill(paths[0]), [paths[0], ""], [null], ["../sea.png"], ["a/b.jpg"]]) {
    assert.throws(() => select(bad), /background/)
  }
  assert.throws(() => select(paths, "stage"), /background/)
})

test("WebGL checks even an unused page before replacing the current program", () => {
  const gl = { MAX_TEXTURE_SIZE: 42, isContextLost: () => false, getParameter(name) { assert.equal(name, gl.MAX_TEXTURE_SIZE); return 1 } }
  const renderer = createQuads({ getContext: () => gl })
  assert.throws(() => renderer.load({ atlas: red, back: [red, blue] }), /2 x 1/)
})

test("a lost WebGL context is reported before testing picture sizes", () => {
  const gl = { isContextLost: () => true, getParameter: () => null }
  assert.throws(() => createQuads({ getContext: () => gl }).load({ atlas: red, back: red }), /graphics card away/)
})

test("a background bank cannot have an empty slot, including a hole in an array", async () => {
  const gl = { isContextLost: () => false, getParameter: () => 4096 }
  const renderer = createQuads({ getContext: () => gl })
  for (const back of [[red, null], [undefined, red], [red, , red], [{ width: 0, height: 1 }, red]]) {
    assert.throws(() => renderer.load({ atlas: red, back }), /background/)
    await assert.rejects(quadPainter({ back }), /background/)
  }
})

test("the background directory accepts old pictures and refuses truncated or trailing pages", () => {
  const files = [red, blue].map(v => encodePng(v))
  assert.deepEqual(backgroundPages(files[0]), [files[0]])
  const bank = backgroundBytes(files)
  const unaligned = Buffer.concat([Buffer.of(12), bank]).subarray(1)
  assert.deepEqual(backgroundPages(unaligned), files)
  for (const broken of [bank.subarray(0, 5), bank.subarray(0, -1), Buffer.concat([bank, Buffer.of(0)])]) {
    assert.throws(() => backgroundPages(broken), /background/)
  }
  for (const [offset, value] of [[4, 65], [4, 0], [8, 0], [8, 0xffffffff]]) {
    const bad = Buffer.from(bank)
    bad.writeUInt32LE(value, offset)
    assert.throws(() => backgroundPages(bad), /background/)
  }
})

test("each picture uses its own background and refuses a missing page", async () => {
  await assert.rejects(quadPainter({ back: [] }), /background/)
  const painter = await quadPainter({ back: [red, blue] })
  assert.throws(() => painter.draw(new Uint32Array(39), 2, 1), /list/)
  const words = list({ width: 64, height: 32 }, [quad({ kind: BACKDROP, x: 32, y: 16, w: 64, h: 32 })])
  for (const i of [1, 0, 0, 1, 0]) {
    words[17] = i
    assert.deepEqual(Buffer.from(painter.draw(words, 2, 1)), i ? blue.data : Buffer.concat([red.data, red.data]))
  }
  words[17] = 2
  assert.throws(() => painter.draw(words, 2, 1), /background/)
  words[17] = 1
  assert.deepEqual(Buffer.from(painter.draw(words, 2, 1)), blue.data)
})

test("the preview watches each shared background folder", () => {
  const presentation = select(["assets/map.png", "@examples/other/assets/map.png", "@site/public/images/sky.webp"])
  assert.deepEqual(presentationFolders({ presentation }), ["engine/shaders", "examples/other/assets", "site/public/images"])
})
test("the CPU meter reads exactly the pixels of the full picture, even with lights and turned edges", async () => {
  const painter = await quadPainter(paint())
  for (const [width, height] of [[64, 37], [337, 209], [960, 540]]) {
    const size = { width, height }, words = crowd(size, 500, 7, true)
    const picture = Buffer.from(await painter.draw(words, width, height))
    for (const spots of [flashes(size).spots, { xs: [0, width - 1], ys: [0, height - 1] }]) {
      const selected = await painter.draw(words, width, height, spots)
      for (const y of spots.ys) for (const x of spots.xs) {
        const at = 4 * (x + y * width)
        for (let i = at; i < at + 4; i++) assert.equal(selected[i], picture[i], `pixel at ${x},${y}`)
      }
    }
    // A bad position must not alias a row flag or go missing from the sample.
    assert.throws(() => painter.draw(words, width, height, { xs: [width], ys: [0] }), /column/)
    assert.throws(() => painter.draw(words, width, height, { xs: [0], ys: [-1] }), /row/)
    assert.deepEqual(Buffer.from(await painter.draw(words, width, height)), picture)
  }
})

test("a sparse clear, fine sprites and lighting leave every unselected pixel alone", async t => {
  const width = 64, height = 32, size = { width, height }
  const sprite = quad({ kind: SPRITE, flags: FINE, x: 30, y: 16, w: 51, h: 26, turn: 2134, from: [32, 8], part: [24, 24] })
  const spots = { xs: [0, 13, 23, 33, 51, 63], ys: [0, 6, 15, 24, 31] }
  const painter = await quadPainter(paint())
  for (const [name, words] of [
    ["clear", list(size, [])],
    ["sprite", list(size, [sprite])],
    ["light", list({ ...size, dusk: 0x804040ff, lit: 1 }, [sprite])],
  ]) await t.test(name, () => {
    const full = painter.draw(words, width, height), expected = Buffer.from(full)
    // Mark the reusable destination so drawing and then discarding rows would fail too.
    full.fill(77)
    const selected = painter.draw(words, width, height, spots)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = 4 * (x + y * width), keep = spots.xs.includes(x) && spots.ys.includes(y)
      for (let i = at; i < at + 4; i++) assert.equal(selected[i], keep ? expected[i] : 77, `pixel at ${x},${y}`)
    }
  })
})

test("a rejected sample leaves the destination and light untouched", async () => {
  const { instance: { exports: r } } = await WebAssembly.instantiate(readFileSync(await quadModule()), {})
  r.__wasm_call_ctors?.()
  const commands = list({ width: 16, height: 16, lit: 1, dusk: 0x808080ff }, [quad({ x: 8, y: 8, w: 16, h: 16 })])
  const words = r.blood_alloc(4 * commands.length, 16), flags = r.blood_alloc(4 * 33, 16)
  const light = r.blood_alloc(4 * 16, 16), dst = r.blood_alloc(4 * 256, 16)
  const lights = new Uint32Array(r.memory.buffer, light, 16), image = new Uint32Array(r.memory.buffer, dst, 256)
  new Uint32Array(r.memory.buffer, flags, 33).fill(1)
  new Uint32Array(r.memory.buffer, words, commands.length).set(commands)
  lights.fill(27)
  image.fill(77)
  const sample = (colsAndRows, pixels, lamps) => r.rq_sample(words, commands.length, 0, 0, 0, 0, 0, 0,
    16, 16, flags, colsAndRows, light, lamps, dst, pixels)
  for (const args of [[31, 256, 16], [33, 256, 16], [32, 240, 16], [32, 256, 15]]) {
    assert.equal(sample(...args), 0)
    assert(lights.every(n => n === 27) && image.every(n => n === 77))
  }
  assert.equal(sample(32, 256, 16), 1)
  assert(lights.every(n => n !== 27) && image.every(n => n !== 77))
})

test("packing names a shader's noise from a sine and packs it all the same", async t => {
  const game = moth(undefined, { presentation: { fragment: ["grain.frag"] } }), said = t.mock.method(console, "error", () => {})
  const pack = async noise => {
    writeFileSync(`${game.home}/grain.frag`, `// Grain.\nvec4 material(int which, vec2 uv, uint data, vec2 effects) {\n    return vec4(${noise});\n}\n`)
    said.mock.resetCalls()
    assert.ok(opened(await packPackets(game)).fragment.includes(noise))
    return said.mock.calls.map(({ arguments: [text] }) => text)
  }
  const hints = await pack("fract(sin(uv.x * 12.9) * 43758.5)")
  assert.equal(hints.length, 1)
  assert.ok(hints[0].startsWith(`${game.home}/grain.frag:3: Noise from fract(sin(...)) differs`), hints[0])
  assert.deepEqual(await pack("0.5 + 0.5 * sin(uv.x * 12.9)"), [])
})
