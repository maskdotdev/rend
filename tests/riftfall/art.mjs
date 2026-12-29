// Checks the packed Riftfall art and the WAV formats the packer refuses.
// Usage: node --test tests/riftfall/art.mjs
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { deflateSync, inflateSync } from "node:zlib"
import { test } from "node:test"
import { loadCanvas } from "../../tools/art/pack.mjs"
import { wavSamples } from "../canvas-art.mjs"
import { fitRow } from "../../tools/export/resolver.mjs"
import { decodePng, encodePng } from "../../tools/lib/png.mjs"
import { packPlate } from "../../tools/lib/plates.mjs"
import { buildAtlas } from "../../examples/riftfall/art.mjs"
import { project, root } from "../../tools/riftfall/build.mjs"

const canvas = existsSync(join(root, "tools/art/node_modules/@napi-rs/canvas"))
const assets = join(root, project.home, "assets")
const recordings = JSON.parse(readFileSync(join(assets, "classic.json"))).sounds.map(name => join(assets, name))
async function built(classic) {
  const dir = mkdtempSync(join(root, ".rend/riftfall-art-"))
  try { return await buildAtlas(dir, "", classic) }
  finally { rmSync(dir, { recursive: true, force: true }) }
}
const wav = readFileSync(recordings[0])

test("the six-plate Blood package preserves the original stream when recompressed with the old settings", async () => {
  const { bytes, report } = await built(true)
  assert.deepEqual(report, {
    rooms: { bytes: 520844, compressed: 516116 },
    fightersAndItems: { bytes: 625748, compressed: 125179 },
    type: { bytes: 103032, compressed: 20646 },
    effects: { bytes: 192548, compressed: 72581 },
  })
  // Keep the original digest as an independent check on every unpacked word.
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "4c17f743e10a2ae42bd15e84057438f25f893a61fb071ad38984646294b55ef5")
  const legacy = deflateSync(inflateSync(bytes.subarray(4)), { level: 9, memLevel: 6 })
  assert.ok(bytes.length < legacy.length + 4)
  assert.equal(createHash("sha256").update(bytes.subarray(0, 4)).update(legacy).digest("hex"),
    "f998d75aec4a556055fe532832f4905888fa1957bd318c2f09eff667271d74ba")
})

test("the quads sheet fits each frame, keeps clear pixels and reuses the cue bank", async () => {
  const dir = mkdtempSync(join(root, ".rend/riftfall-atlas-"))
  try {
    const cpu = inflateSync((await built(false)).bytes.subarray(4))
    const { bytes, inputs } = await buildAtlas(dir, "", false, true)
    const gpu = inflateSync(bytes.subarray(4)), word = i => gpu.readUInt32LE(i * 4)
    // The pre-port generator with the repository's own fallback roster.
    // Compare straight RGBA independently of the PNG compressor.
    const digest = data => createHash("sha256").update(data).digest("hex")
    assert.equal(digest(decodePng(readFileSync(join(dir, "cast.png"))).data),
      "9347ace1d82650dfe8453369b424bd83f3b51f3cb0d2b8755ce4cd8e7cf2f69f")
    assert.equal(digest(bytes), "2634c0507968057ceaa49d6d21a53832a148f59d1ac6adac763454bdd9caaabc")
    assert.equal(word(1) * 4, gpu.length)
    assert.ok(word(22) * word(23) <= 1024 * 1280, "leave less than 5 MiB of base texels")
    assert.equal(word(20), 0x32714652)
    assert.equal(word(21), 621 + 3 * 8 * 3 + 4)
    assert.equal(word(16), 64 + 4 * word(21))
    assert.ok(!inputs.some(name => name.endsWith(".mrl")))
    const atlas = decodePng(readFileSync(join(dir, "cast.png")))
    assert.deepEqual([atlas.width, atlas.height], [word(22), word(23)])
    assert.equal(atlas.data[3], 0, "transparent edge of the first flame")
    const used = new Uint8Array(atlas.width * atlas.height)
    // The three fire masks have fixed positions and do not have table rows.
    for (let y = 0; y < 100; y++) used.fill(1, y * atlas.width, y * atlas.width + 480)
    for (let i = 0; i < word(21); ++i) {
      const at = 64 + i * 4, x = word(at) & 65535, y = word(at) >>> 16
      assert.ok(word(at + 1) > 0 && x + word(at + 1) <= atlas.width)
      assert.ok(word(at + 2) > 0 && y + word(at + 2) <= atlas.height)
      for (let row = y; row < y + word(at + 2); row++) {
        const begin = row * atlas.width + x, end = begin + word(at + 1)
        assert.equal(used.subarray(begin, end).includes(1), false, "no overlap for cell " + i)
        used.fill(1, begin, end)
      }
      if (i >= 621 && i < 621 + 72) {
        assert.equal(word(at + 2), 44)
        assert.ok(word(at + 3) + word(at + 1) <= 196, "the offset and width fit the half runner")
      }
      if (i >= 100 && i < 575) assert.equal(word(at + 3), cpu.readUInt32LE((at + 3) * 4))
    }
    for (let cue = 24; cue < 48; cue += 2) {
      const begin = word(cue) * 4, length = word(cue + 1) * 2, source = cpu.readUInt32LE(4 * cue) * 4
      assert.equal(word(cue + 1), cpu.readUInt32LE(4 * (cue + 1)))
      assert(gpu.subarray(begin, begin + length).equals(cpu.subarray(source, source + length)))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("each arena can be decoded by itself, with all ten rosters in budget", async () => {
  const { bytes, report } = await built(false)
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "78d988da5ca0cc3fd6e2afbc1a5f1d7749d3caeec2342a8236417cb8436c90ba")
  const raw = inflateSync(bytes.subarray(4))
  const u32 = i => raw.readUInt32LE(4 * i)
  const end = raw.length / 4, directory = end - 12
  assert.equal(u32(1), end)
  assert.equal(u32(directory + 11), directory, "the last plate ends at its directory")
  for (let i = 0; i < 11; ++i) {
    const start = u32(directory + i)
    const original = readFileSync(join(assets, "chambers", (i + 1) + ".mrl"))
    const reference = packPlate(inflateSync(original), 480, 270)
    assert.ok(raw.subarray(start * 4, u32(directory + i + 1) * 4).equals(reference), `chamber ${i + 1}`)
    assert.ok(start >= 64 && start + 128 < u32(directory + i + 1), "a bounded nonempty plate")
    for (let k = 0; k < 128; ++k) assert.ok(u32(start + k) >= 1 && u32(start + k) <= 255, "valid quantization step")
  }
  const bank = u32(19)
  assert.equal(bank, u32(46) + Math.ceil(u32(47) / 2), "compact art starts after all cues")
  let next = bank + 40
  for (let i = 0; i < 10; ++i) {
    const entry = bank + i * 4
    assert.equal(bank + u32(entry), next)
    const w = u32(entry + 1), h = u32(entry + 2), count = u32(entry + 3)
    assert.ok(w > 0 && w <= 134 && h > 0 && h <= 120 && count > 0 && count <= w * h)
    next += h + Math.ceil(count / 2)
  }
  assert.equal(next, u32(directory), "the guardian bank precedes the first chamber")
  assert.ok(bank + 40 + u32(20) <= next, "tile stream fits in the bank")
  assert.ok(raw.length <= 1720000, "leave room for the live replay history inside 7 MiB")
  assert.ok(bytes.length < 690000)
  assert.ok(report.rooms.compressed < 370000)
  assert.equal(report.type.compressed, 20646)
  assert.equal(report.effects.compressed, 72581)
})

test("every recording is a supported WAV", () => {
  assert.equal(recordings.length, 12)
  for (const path of recordings) {
    const file = readFileSync(path)
    assert.ok(wavSamples(file, 22050).equals(file.subarray(44)), path)
  }
})

test("other formats, damaged headers and bad lengths are refused", () => {
  const samples = wav => wavSamples(wav, 22050)
  // One changed byte in any header field must be caught.
  for (let at = 0; at < 44; at++) {
    const bad = Buffer.from(wav)
    bad[at] ^= 1
    assert.throws(() => samples(bad), /plain mono/, "header byte " + at)
  }
  for (const size of [0, 43, 44, 45, wav.length - 1]) {
    assert.throws(() => samples(wav.subarray(0, size)), /two seconds/, size + " bytes")
  }
  assert.throws(() => samples(wav.subarray(0, wav.length - 2)), /plain mono/)
  assert.throws(() => samples(Buffer.concat([wav, Buffer.alloc(2)])), /plain mono/)
  assert.throws(() => wavSamples(wav, 44100), /44100 Hz/)

  // Consistent lengths isolate the two-second limit from the header check.
  const long = Buffer.concat([wav.subarray(0, 44), Buffer.alloc(88200)])
  long.writeUInt32LE(88236, 4)
  long.writeUInt32LE(88200, 40)
  assert.equal(samples(long).length, 88200)
  const over = Buffer.concat([long, Buffer.alloc(2)])
  over.writeUInt32LE(88238, 4)
  over.writeUInt32LE(88202, 40)
  assert.throws(() => samples(over), /two seconds/)
})

test("fitting refuses bad bounds, dimensions and empty silhouettes", () => {
  const empty = encodePng({ width: 3, height: 3, data: Buffer.alloc(36) })
  const settings = { width: 28, height: 30 }
  assert.throws(() => fitRow([empty], settings), /Empty sprite/)
  assert.throws(() => fitRow([empty], { ...settings, cellWidth: 4 }), /exceeds/)
  assert.throws(() => fitRow([empty], { ...settings, count: 4096 }), /Invalid sprite row/)
  assert.throws(() => fitRow([empty, empty], { ...settings, count: 3 }), /each sprite/)
  assert.throws(() => fitRow([empty.subarray(0, 7)], settings), /sprite length/)
})

test("mirrored creatures match the canvas at half-pixel edges", { skip: !canvas }, async () => {
  const { createCanvas, loadImage } = loadCanvas()
  const width = 127, height = 153, data = Buffer.alloc(width * height * 4)
  for (let y = 5; y < height - 2; y++) for (let x = 3; x < width - 7; x++) {
    data.set([x * 13 + y, y * 5, x * y * 7, x * 7 + y * 5], (y * width + x) * 4)
  }
  const file = encodePng({ width, height, data }), image = await loadImage(file)
  const ctx = createCanvas(134 * 3, 120).getContext("2d")
  ctx.imageSmoothingQuality = "high"
  for (let i = 0; i < 3; i++) {
    ctx.save()
    ctx.translate(i * 134 + 67, 60)
    ctx.scale(-1, 1)
    ctx.drawImage(image, 3, 5, 117, 146, -47.5, -59, 95, 118)
    ctx.restore()
  }
  // PNG writers can choose different straight RGB for the same translucent
  // pixel. Compare the premultiplied bytes the packer actually samples.
  const premultiply = pixels => pixels.map((v, i) => i % 4 === 3 ? v : Math.round(v * pixels[i | 3] / 255))
  const ref = decodePng(ctx.canvas.toBuffer("image/png"))
  const row = fitRow([file, file, file], { width: 134, height: 120, mirror: true })
  assert.ok(premultiply(row).equals(premultiply(ref.data)))
})
