// node --test tests/pixels/native-pages.mjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { gradient } from "./stream-fixture.mjs"
import { crc32 } from "node:zlib"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync, spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { streamModule } from "../../tools/pixels/build.mjs"
import { encodePng } from "../../tools/lib/png.mjs"
import { nativeEncoder } from "../../tools/pixels/lossless.mjs"
import { nativePage, webColors } from "../../tools/export/resolver.mjs"

const library = process.argv.includes("--sdl") && await streamModule("native")
const { instance: { exports: api } } = await WebAssembly.instantiate(readFileSync(await streamModule()))
api.__wasm_call_ctors()
const stateSize = 4100 + 717 * 256, capacity = 87040
const input = api.blood_alloc(280000, 16), state = api.blood_alloc(stateSize, 16), out = api.blood_alloc(capacity * 4, 16)
const memory = () => Buffer.from(api.memory.buffer)

function decode(page, width, height, channels, levels) {
  let pos = 16
  const record = () => {
    const n = page.readUInt32LE(pos), bytes = page.subarray(pos + 8, pos + 8 + n)
    assert.ok(n && n <= 280000 && bytes.length === n)
    assert.equal(crc32(bytes), page.readUInt32LE(pos + 4))
    pos += n + 8
    return bytes
  }
  const codec = page.readUInt32LE(12)
  if (codec === 8) {
    const header = record()
    memory().writeUInt32LE(header.length, state)
    header.copy(memory(), state + 4)
  }
  const step = codec === 8 ? 16 : codec === 1 ? Math.floor(262144 / width) : Math.floor(6144 / width) * 8
  for (let y = 0, row = 0; y < height; row++) {
    const rows = Math.min(height - y, step)
    const bytes = codec === 8 && row * 16 >= height ? Buffer.alloc(0) : record()
    bytes.copy(memory(), input)
    const run = n => api.rend_unstrip(input, n, state, stateSize, out, capacity, width, codec === 8 ? height : rows, row, codec)
    if (!row) assert.equal(run(1), 0, "truncated payload")
    assert.equal(run(bytes.length), 1, "decode row " + row)
    if (codec === 8 && !row) continue
    let p = out
    for (let level = 0; level < levels.length; level++) {
      const stride = (width >> level) * channels, count = stride * (rows >> level), start = stride * (y >> level)
      assert.ok(memory().subarray(p, p + count).equals(levels[level].subarray(start, start + count)),
        `mismatch in level ${level} at base row ${y}`)
      p += count
    }
    y += rows
  }
  assert.equal(pos, page.length)
}

function compare(source, width, height, pixels, fonts) {
  const encode = nativeEncoder(fonts), page = encode(source)
  assert.deepEqual(page, encode(source))
  assert.equal(page.toString("ascii", 0, 4), "RPI2")
  const channels = fonts ? 1 : 4
  const w = width, h = height
  assert.deepEqual([4, 8].map(i => page.readUInt32LE(i)), [width, height])
  assert.ok((fonts ? [1] : [4, 8]).includes(page.readUInt32LE(12)))
  let expected = Buffer.from(pixels)
  if (fonts) expected = expected.filter((_, i) => i % 4 === 3)
  else for (let i = 0; i < expected.length; i++) {
    if (i % 4 !== 3) expected[i] = (expected[i] * expected[i | 3] + 127) / 255 | 0
  }
  const levels = []
  for (let level = 0; level < channels; level++) {
    levels.push(expected)
    const stride = width * channels
    if (level + 1 === channels) break
    const smaller = Buffer.alloc(expected.length / 4)
    let dst = 0
    for (let row = 0; row < height; row += 2) for (let x = 0; x < width; x += 2) {
      for (let c = 0; c < 4; c++) {
        const i = row * stride + x * 4 + c
        smaller[dst++] = (expected[i] + expected[i + 4] + expected[i + stride] + expected[i + stride + 4] + 2) >> 2
      }
    }
    expected = smaller
    width /= 2
    height /= 2
  }
  decode(page, w, h, channels, levels)
  if (library && w >= 520) {
    checkLoader(page, channels, Buffer.concat(levels))
  }
  return page
}

test("native strips match all premultiplied levels and packed R8 including partial rows", () => {
  const width = 520, height = 536, data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i++) data[i] = 47 * i + (i >>> 9) * 23
  const source = encodePng({ width, height, data })
  for (const mask of [true, false]) compare(source, width, height, data, mask)
  const webp = readFileSync("tests/games/walk/two.webp"), raw = webColors(webp)
  for (const mask of [true, false]) compare(webp, raw.readUInt32LE(0), raw.readUInt32LE(4), raw.subarray(8), mask)
  assert.throws(() => nativePage(source.subarray(0, 40), false))
  assert.throws(() => nativePage(encodePng({ width: 7, height: 8, data: Buffer.alloc(224) }), true), /multiples of 8/)
})

test("VP8 with filtered alpha uses the compressed path without a system WebP install", () => {
  const rgba = webColors(gradient).subarray(8)
  // dwebp -pam output, after ENDHDR
  assert.equal(createHash("sha256").update(rgba).digest("hex"), "4bea4ea3faee34fb4551fe600f257a9aa7af8364774cf1ce9119fbd4770f0185")
  const page = compare(gradient, 24, 40, rgba, false)
  assert.equal(page.readUInt32LE(12), 8)
  assert.ok(page.length < 512)
})

const webpTools = ["cwebp", "dwebp"].every(tool => spawnSync(tool, ["-version"]).status === 0)
test("VP8 row boundaries, padding, filtered alpha, saturated strips and cold restarts", { skip: !webpTools }, () => {
  for (const [width, height, alpha] of [[8, 8, true], [520, 88, true], [4096, 40, false], [512, 512, false]]) {
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
      const x = i / 4 % width, y = Math.floor(i / 4 / width)
      data.set([x * y, x * 7 + y, y * 13, alpha ? x + y * 3 : 255], i)
    }
    const png = encodePng({ width, height, data })
    const source = execFileSync("cwebp", ["-quiet", "-q", "65", "-o", "-", "--", "-"], { input: png })
    const pam = execFileSync("dwebp", ["-quiet", "-pam", "-o", "-", "--", "-"], { input: source, maxBuffer: 4 << 20 })
    const page = compare(source, width, height, pam.subarray(pam.indexOf("ENDHDR\n") + 7), false)
    assert.equal(page.readUInt32LE(12), 8)
    if (!alpha) assert.ok(page.length <= source.length + Math.ceil(height / 16) * 36 + 24)
  }
})

function checkLoader(page, channels, reference) {
  const cwd = mkdtempSync(join(tmpdir(), "rend-strips-"))
  try {
    const flags = execFileSync("pkg-config", ["--cflags", "--libs", "sdl3"], { encoding: "utf8" })
    writeFileSync(join(cwd, "cartridge.h"), `#define SESSION_FIRST 1u
#define SESSION_PLACES 2u
#define SESSION_PICTURES 2u
#define SESSION_CHANNELS ${channels}u
#define SESSION_ARRIVAL 4u
`)
    writeFileSync(join(cwd, "pixels"), reference)
    writeFileSync(join(cwd, "p1.rpi"), page)
    const damaged = Buffer.from(page)
    damaged[24] ^= 1
    writeFileSync(join(cwd, "p2.rpi"), damaged)
    const program = join(cwd, "probe")
    execFileSync("cc", ["-std=c11", "-Wall", "-Wextra", "-Werror", "-DREND_STREAM", "-DREND_COMPILED", "-I" + dirname(library),
      "-Iplatform/desktop", "-Iplatform/export", "-I" + cwd, "tests/pixels/native-stream.c",
      "platform/export/pictures.c", library, ...flags.trim().split(/\s+/), "-o", program])
    execFileSync(program, [], { cwd, stdio: "inherit", timeout: 15000 })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
