// Checks the atlas, memory limit and linker of the low memory build, then builds the real Sunskip with it.
// Usage: node --test tests/light-art.mjs
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { crc32, deflateSync, inflateSync } from "node:zlib"
import { playCorpus } from "../tools/export/corpus.mjs"
import { buildLight, checkLightModule, packAtlas } from "../tools/export/light.mjs"
import { buildGame, readProject } from "../tools/export/project.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const link = join(root, "tools/export/light-link")
process.chdir(root) // projects are read relative to the checkout
mkdirSync(".rend", { recursive: true })
const scratch = mkdtempSync(join(root, ".rend/light art "))
after(() => rmSync(scratch, { recursive: true, force: true }))

const [WIDTH, HEIGHT] = [512, 256]
const [STRIDE, PIXELS] = [WIDTH * 4, WIDTH * HEIGHT]

// ------------------------------------------------------------------ PNG files

function chunk(type, body = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(body.length + 12)
  bytes.writeUInt32BE(body.length)
  bytes.write(type, 4, "latin1")
  body.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), body.length + 8)
  return bytes
}

function header({ width = WIDTH, height = HEIGHT, rest = [8, 6, 0, 0, 0] } = {}) {
  const body = Buffer.alloc(8 + rest.length)
  body.writeUInt32BE(width)
  body.writeUInt32BE(height, 4)
  body.set(rest, 8)
  return chunk("IHDR", body)
}

const signature = Buffer.from("89504e470d0a1a0a", "hex")
const file = (...parts) => Buffer.concat([signature, ...parts])
const png = (rows) => file(header(), chunk("IDAT", deflateSync(rows)), chunk("IEND"))

/** Filters each row with the filter that `choose` names for it. */
function filtered(pixels, choose) {
  const rows = Buffer.alloc((STRIDE + 1) * HEIGHT)
  const at = (x, y) => x < 0 || y < 0 ? 0 : pixels[y * STRIDE + x]
  for (let y = 0; y < HEIGHT; y++) {
    const filter = rows[y * (STRIDE + 1)] = choose(y)
    for (let x = 0; x < STRIDE; x++) {
      const [left, up, corner] = [at(x - 4, y), at(x, y - 1), at(x - 4, y - 1)]
      const guess = left + up - corner
      // A stable sort keeps the order the PNG specification uses for ties.
      const [paeth] = [left, up, corner].sort((a, b) => Math.abs(guess - a) - Math.abs(guess - b))
      rows[y * (STRIDE + 1) + 1 + x] = at(x, y) - [0, left, up, Math.floor((left + up) / 2), paeth][filter]
    }
  }
  return rows
}

/** An image that shows color(i) in pixel i, as [r, g, b, a]. */
function draw(color) {
  const pixels = Buffer.alloc(PIXELS * 4)
  for (let i = 0; i < PIXELS; i++) pixels.set(color(i), i * 4)
  return pixels
}
const shades = (count) => (i) => [i % count & 255, (i % count) * 7 & 255, i % count >> 8, 255 - (i % count & 255)]

/** What a player reads back: palette bytes to r, g, b, a. */
function unpack(atlas) {
  return draw((i) => {
    const at = atlas[1024 + i] * 4
    return [atlas[at + 2], atlas[at + 1], atlas[at], atlas[at + 3]]
  })
}

test("the atlas is a BGRA palette in order of appearance, then one index per pixel", () => {
  // Fully transparent colors stay distinct and nothing is multiplied by alpha.
  const colors = [[1, 2, 3, 4], [250, 100, 50, 0], [0, 0, 0, 0], [250, 100, 50, 255]]
  const atlas = packAtlas(png(filtered(draw((i) => colors[i < 2 ? i : i === WIDTH ? 2 : i === PIXELS - 1 ? 3 : 0]), () => 0)))
  assert.equal(atlas.length, 132096)
  assert.deepEqual([...atlas.subarray(0, 16)], [3, 2, 1, 4, 50, 100, 250, 0, 0, 0, 0, 0, 50, 100, 250, 255])
  assert.ok(atlas.subarray(16, 1024).every((byte) => byte === 0))
  const indices = atlas.subarray(1024)
  assert.deepEqual([indices[0], indices[1], indices[WIDTH], indices[PIXELS - 1]], [0, 1, 2, 3])
  assert.equal(indices.reduce((sum, index) => sum + index), 6)
})

test("every row filter decodes to the same pixels", () => {
  const pixels = draw((i) => shades(256)(Math.imul(i ^ i >> 7, 2654435761) >>> 24))
  const expected = packAtlas(png(filtered(pixels, () => 0)))
  assert.ok(unpack(expected).equals(pixels))
  for (const filter of [1, 2, 3, 4]) {
    assert.ok(packAtlas(png(filtered(pixels, () => filter))).equals(expected), `filter ${filter}`)
  }
  assert.ok(packAtlas(png(filtered(pixels, (y) => (y * 3 + 4) % 5))).equals(expected), "mixed filters")
})

test("256 colors fit and 257 do not", () => {
  const pixels = draw(shades(256))
  assert.ok(unpack(packAtlas(png(filtered(pixels, () => 0)))).equals(pixels))
  assert.throws(() => packAtlas(png(filtered(draw(shades(257)), () => 0))), /^Error: atlas\.png has more than 256 colors/)
})

test("split pixels, extra metadata and a suggested palette change nothing", () => {
  const rows = filtered(draw(shades(9)), () => 0)
  const data = deflateSync(rows)
  const parts = [data.subarray(0, 1), Buffer.alloc(0), data.subarray(1, 40), data.subarray(40)]
  const busy = file(header(), chunk("gAMA", Buffer.from([0, 1, 0, 0])), chunk("PLTE", Buffer.alloc(3)),
    ...parts.map((part) => chunk("IDAT", part)), chunk("tEXt", Buffer.from("a\0b")), chunk("IEND"))
  assert.ok(packAtlas(busy).equals(packAtlas(png(rows))))
})

test("the real Sunskip atlas keeps every pixel", () => {
  const source = readFileSync("examples/sunskip/assets/atlas.png")
  const size = source.readUInt32BE(33) // its one IDAT chunk follows the header, and no row is filtered
  const rows = inflateSync(source.subarray(41, 41 + size))
  assert.ok(filtered(unpack(packAtlas(source)), () => 0).equals(rows))
})

test("damaged and unsupported files are refused with a reason", () => {
  const rows = filtered(draw(shades(3)), () => 0)
  const data = deflateSync(rows)
  const [idat, iend] = [chunk("IDAT", data), chunk("IEND")]
  const good = file(header(), idat, iend)
  const flip = (at) => {
    const bytes = Buffer.from(good)
    bytes[at < 0 ? bytes.length + at : at] ^= 1
    return bytes
  }
  const long = Buffer.from(good)
  long.writeUInt32BE(0xffffffff, 33)
  const badRow = Buffer.from(rows)
  badRow[(STRIDE + 1) * 7] = 5
  const badSum = Buffer.from(data)
  badSum[badSum.length - 1] ^= 1

  for (const [what, bytes, message] of [
    ["an empty file", Buffer.alloc(0), /is not a PNG/],
    ["a bad signature", flip(0), /is not a PNG/],
    ["a huge file", Buffer.concat([good, Buffer.alloc(16 << 20)]), /over 16 MiB/],
    ["only a signature", file(), /cut short/],
    ["a cut chunk", good.subarray(0, -1), /cut short/],
    ["a missing end", file(header(), idat), /cut short/],
    ["an impossible chunk size", long, /cut short/],
    ["a damaged header", flip(16), /damaged "IHDR" chunk at byte 8/],
    ["damaged pixels", flip(60), /damaged "IDAT" chunk at byte 33/],
    ["a damaged end", flip(-1), /damaged "IEND" chunk/],
    ["pixels before the header", file(idat, header(), iend), /begin with its only IHDR/],
    ["a second header", file(header(), header(), idat, iend), /only IHDR/],
    ["a short header", file(header({ rest: [8, 6, 0, 0] }), idat, iend), /12-byte IHDR/],
    ["an end with content", file(header(), idat, chunk("IEND", Buffer.alloc(1))), /IEND chunk that is not empty/],
    ["a chunk after the end", file(header(), idat, iend, iend), /data after its end/],
    ["no pixels", file(header(), iend), /has no pixels/],
    ["separated pixels", file(header(), idat, chunk("tEXt"), idat, iend), /between its IDAT/],
    ["an unknown critical chunk", file(header(), chunk("QUIZ"), idat, iend), /unknown chunk "QUIZ"/],
    ["another width", file(header({ width: 256 }), idat, iend), /is 256×256, expected 512×256/],
    ["another height", file(header({ height: 0x80000000 }), idat, iend), /expected 512×256/],
    ["RGB", file(header({ rest: [8, 2, 0, 0, 0] }), idat, iend), /color type 2\. Save it as 8-bit RGBA/],
    ["16 bits", file(header({ rest: [16, 6, 0, 0, 0] }), idat, iend), /bit depth 16/],
    ["another compression", file(header({ rest: [8, 6, 1, 0, 0] }), idat, iend), /compression 1/],
    ["another filter method", file(header({ rest: [8, 6, 0, 1, 0] }), idat, iend), /filter method 1/],
    ["interlacing", file(header({ rest: [8, 6, 0, 0, 1] }), idat, iend), /interlaced/],
    ["an unknown row filter", png(badRow), /unknown filter 5 in row 7/],
    ["too few pixels", png(rows.subarray(1)), /524543 bytes of pixels, expected 524544/],
    ["too many pixels", png(Buffer.concat([rows, Buffer.alloc(1)])), /more than 524544 bytes/],
    ["a decompression bomb", png(Buffer.alloc(64 << 20)), /more than 524544 bytes/],
    ["a cut stream", file(header(), chunk("IDAT", data.subarray(0, -5)), iend), /damaged pixels/],
    ["a bad checksum", file(header(), chunk("IDAT", badSum), iend), /damaged pixels/],
    ["data after the stream", file(header(), chunk("IDAT", Buffer.concat([data, data])), iend), /extra data/],
  ]) assert.throws(() => packAtlas(bytes), (error) => /^atlas\.png /.test(error.message) && message.test(error.message), what)
})

// -------------------------------------------------------------------- modules

/** A module with one memory and, to reach `size` bytes, a custom section. */
function wasm({ min = 2, max, name = "memory", size = 0, imported = false } = {}) {
  const text = [...Buffer.from(name)]
  const limits = max === undefined ? [0, min] : [1, min, max]
  const section = (id, ...body) => [id, body.length, ...body]
  const bytes = Buffer.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...(imported ? [...section(1, 1, 0x60, 0, 0), ...section(2, 1, 1, 97, 1, 98, 0, 0)] : []),
    ...section(5, 1, ...limits), ...section(7, 1, text.length, ...text, 2, 0),
  ])
  if (!size) return bytes
  const custom = size - bytes.length - 4 // its id and a three-byte length
  return Buffer.concat([bytes, Buffer.from([0, custom & 127 | 128, custom >> 7 & 127 | 128, custom >> 14]), Buffer.alloc(custom)])
}

test("a module must be small, self-contained and fixed at two pages", () => {
  checkLightModule(wasm({ max: 2 }))
  checkLightModule(wasm({ max: 2, size: 16384 }))
  for (const [options, message] of [
    [{ max: 2, size: 16385 }, /16385 bytes\. The light player accepts at most 16384/],
    [{ max: 3 }, /can grow its memory/], [{}, /can grow its memory/],
    [{ min: 1, max: 2 }, /starts with 65536 bytes/], [{ min: 3, max: 3 }, /starts with 196608 bytes/],
    [{ max: 2, name: "heap" }, /export its memory/], [{ max: 2, imported: true }, /must not import/],
  ]) assert.throws(() => checkLightModule(wasm(options)), message, JSON.stringify(options))
  assert.throws(() => checkLightModule(Buffer.from("not wasm")), WebAssembly.CompileError)
})

// --------------------------------------------------------------------- linker

const linked = (ld, script = link) => spawnSync("sh", [script, "a b.o", "--max-memory=9", "-o", "out"], {
  env: { ...process.env, REND_LIGHT_LD: ld }, encoding: "utf8", timeout: 10_000,
})

test("the linker gets its own arguments first and the limits last", () => {
  const echo = join(scratch, "my echo")
  symlinkSync("/bin/echo", echo)
  const { status, stdout, stderr } = linked(echo)
  assert.equal(status, 0, stderr)
  assert.equal(stdout, "a b.o --max-memory=9 -o out -z stack-size=65536 --max-memory=131072\n")
  const missing = linked("/no/linker")
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /cannot find \/no\/linker\. Set BLOOD_WASM_LD/)
})

test("the linker script is executable and refuses to run itself", () => {
  assert.ok(statSync(link).mode & 0o100, "run chmod +x tools/export/light-link")
  const alias = join(scratch, "wasm-ld")
  symlinkSync(link, alias)
  for (const ld of [link, alias]) {
    const { status, stderr } = linked(ld)
    assert.equal(status, 1)
    assert.match(stderr, /must name the real wasm-ld/)
  }
})

// -------------------------------------------------------------------- Sunskip

function run(command, args, { env }) {
  const result = spawnSync(command, args, { env: { ...process.env, ...env }, encoding: "utf8", timeout: 300_000 })
  assert.equal(result.status, 0, result.stderr)
}

test("only a one-button sprite game can use the light player", () => {
  const never = () => assert.fail("nothing should be built")
  for (const fields of [{ arcade: false }, { sprites: false }]) {
    assert.throws(() => buildLight({ ...readProject("sunskip"), ...fields }, join(scratch, "refused"), never),
      /needs a one-button sprite game, and Sunskip is not one/)
  }
  mkdirSync(join(scratch, "used/game"), { recursive: true })
  assert.throws(() => buildLight(readProject("sunskip"), join(scratch, "used"), never), /already exists/)
  assert.deepEqual(readdirSync(join(scratch, "used/game")), [])
})

let light, standard
test("Sunskip", async (t) => {
  before(() => {
    const project = readProject("sunskip")
    light = buildLight(project, join(scratch, "light"), run)
    standard = buildGame(project, join(scratch, "standard"), run)
  })

  await t.test("the bundle holds the module, the packed atlas and the same identity", () => {
    const read = (game, name) => readFileSync(join(game.bundle, name))
    assert.deepEqual(readdirSync(light.bundle).sort(), ["cartridge.h", "game", "icon.png"])
    assert.deepEqual(readdirSync(join(light.bundle, "game")).sort(), ["atlas.r8", "game.wasm"])
    assert.deepEqual(Object.keys(light.files), ["game.wasm", "atlas.r8"])
    for (const [name, bytes] of Object.entries(light.files)) assert.ok(read(light, "game/" + name).equals(bytes))
    for (const name of ["cartridge.h", "icon.png"]) assert.ok(read(light, name).equals(read(standard, name)), name)
    const rest = ({ files, bundle, ...fields }) => fields
    assert.deepEqual(rest(light), rest(standard))
  })

  await t.test("the packed atlas comes from the project's PNG", () => {
    assert.ok(light.files["atlas.r8"].equals(packAtlas(standard.files["atlas.png"])))
  })

  await t.test("the module plays exactly like the standard one in two pages", () => {
    checkLightModule(light.files["game.wasm"])
    assert.throws(() => checkLightModule(standard.files["game.wasm"]), /bytes of memory|can grow/)
    assert.deepEqual(playCorpus("sunskip", light.files["game.wasm"], { runs: 3 }),
      playCorpus("sunskip", standard.files["game.wasm"], { runs: 3 }))
  })
})
