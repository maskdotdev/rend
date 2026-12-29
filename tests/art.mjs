// Packs small throwaway games. Only the tests that draw need the canvas library.
// Usage: node --test tests/art.mjs
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { delimiter, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { crc32, inflateSync } from "node:zlib"
import { encodePng } from "../tools/lib/png.mjs"
import { packRecipe } from "../tools/export/resolver.mjs"
import { artInputs, canvasCells, pack, packCanvas, pictureCells, soundLayout } from "../tools/art/pack.mjs"
import { packPlate } from "../tools/lib/plates.mjs"
import { packTiles } from "../tools/lib/tiles.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const canvas = existsSync(join(root, "tools/art/node_modules/@napi-rs/canvas"))
const drawing = { skip: !canvas && "needs npm ci --prefix tools/art" }
mkdirSync(join(root, ".rend"), { recursive: true })
const scratch = mkdtempSync(join(root, ".rend/art-test-"))
after(() => rmSync(scratch, { recursive: true, force: true }))

let games = 0
function game(recipe, files = {}, options = {}) {
  const home = join(scratch, "game-" + ++games)
  mkdirSync(join(home, "assets"), { recursive: true })
  if (recipe !== undefined) {
    writeFileSync(join(home, "assets/pack.json"), typeof recipe === "string" ? recipe : JSON.stringify(recipe))
  }
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(home, "assets", name), bytes)
  return { home, width: 320, height: 180, ...options }
}

const audio = (count, rate = 11025) => ({ audio: { count, table: 24, rate } })
function wav(samples, rate = 11025) {
  const bytes = Buffer.alloc(44 + samples.length * 2)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((x, i) => bytes.writeInt16LE(x, 44 + i * 2))
  return bytes
}
const tone = n => Array.from({ length: n }, (_, i) => Math.round(9000 * Math.sin(i / 9)))

function open(bytes) {
  const raw = inflateSync(bytes.subarray(4))
  assert.equal(raw.length, bytes.readUInt32LE(0))
  const words = new Uint32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  assert.deepEqual([...words.subarray(0, 4)], [0x31544652, words.length, 6, 0])
  return { raw, words }
}

// A copy without node_modules shows when a pack reaches for npm.
const bare = join(scratch, "bare")
for (const dir of ["tools/art", "tools/lib"]) {
  cpSync(join(root, dir), join(bare, dir), { recursive: true, filter: path => !path.includes("node_modules") })
}
symlinkSync(join(root, "tools/export"), join(bare, "tools/export"))
mkdirSync(join(bare, "bin"))
writeFileSync(join(bare, "bin/npm"), `#!/bin/sh\necho "$@" >> "${bare}/npm.log"\nexit 1\n`, { mode: 0o755 })
function packBare(project, reference = false) {
  rmSync(join(bare, "npm.log"), { force: true })
  const script = `const { ${reference ? "packCanvas" : "pack"}: pack } = await import(process.argv[1])
    process.stdout.write((await pack(JSON.parse(process.argv[2]))).bytes)`
  const run = () => execFileSync(process.execPath, ["--input-type=module", "-e", script,
    pathToFileURL(join(bare, "tools/art/pack.mjs")).href, JSON.stringify(project)],
  { env: { ...process.env, PATH: join(bare, "bin") + delimiter + process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] })
  const log = () => existsSync(join(bare, "npm.log")) ? readFileSync(join(bare, "npm.log"), "utf8").trim() : ""
  return { run, log }
}

test("a game with only sounds packs without installing anything", async () => {
  const quiet = tone(400), sharp = Array.from({ length: 400 }, (_, i) => i % 100 === 99 ? 32767 : 0)
  const project = game({ sounds: ["b.wav", "a.wav"] }, { "a.wav": wav(sharp), "b.wav": wav(quiet) }, audio(2))
  const { run, log } = packBare(project)
  const { raw, words } = open(run())
  assert.equal(log(), "")
  assert.deepEqual([...words.subarray(16, 19)], [64, 0, 0])
  assert.deepEqual([...words.subarray(24, 29)], [64, 400, 264, 400, 0], "sounds keep the recipe's order")
  assert.ok([5, 6, 7].includes(words[48]))
  assert.equal(words[49], 0, "a sharp transient stays PCM")
  assert.ok(raw.subarray(264 * 4).equals(wav(sharp).subarray(44)))
})

test("a game without packed assets still gets a valid block", async () => {
  const missing = game({})
  rmSync(join(missing.home, "assets"), { recursive: true })
  for (const project of [game({}), missing, { ...game({}), audio: { count: 0 } }]) {
    const { run, log } = packBare(project)
    assert.equal(open(run()).words.length, 64)
    assert.equal(log(), "")
  }
})

test("the canvas reference installs the locked packages, but only for a valid recipe", () => {
  const sheet = { file: "a.png", width: 8, height: 8 }
  const good = packBare(game({ sprites: [sheet] }, { "a.png": "" }), true)
  assert.throws(good.run)
  assert.equal(good.log(), "ci --prefix tools/art --no-fund --no-audit")
  const bad = packBare(game({ sprites: [{ ...sheet, width: 0 }] }, { "a.png": "" }))
  assert.throws(bad.run, /width must be a whole number/)
  assert.equal(bad.log(), "")
})

test("native packing uses bitmap fonts and smoothing without installing canvas", () => {
  const png = readFileSync(join(root, "examples/sunskip/assets/favicon.png"))
  const project = game({ sprites: [{ file: "a.png", width: 128, height: 128, scaled: [59, 61], smooth: true }],
    fonts: [{ family: "cinzel", size: 19 }, { family: "fira-sans", size: 16 }] }, { "a.png": png })
  const { run, log } = packBare(project)
  assert.deepEqual(run(), packRecipe(project).subarray(32))
  assert.equal(log(), "")
  assert.equal(artInputs(project).filter(name => name.endsWith(".rfs")).length, 2)
})

test("Blood font masks and metrics match canvas at both limits and in mixed order", drawing, async () => {
  for (const family of ["fira-sans", "cinzel"]) {
    const project = game({ fonts: [128, 4, 11, 30, 11].map(size => ({ family, size })) })
    assert.deepEqual(await pack(project), await packCanvas(project))
  }
  assert.throws(() => packRecipe(game({ fonts: [{ family: "../cinzel", size: 16 }] })), /Unknown font family/)
  assert.throws(() => packRecipe(game({ fonts: [{ family: "cinzel", size: 129 }] })), /Expected size/)
})

test("inputs list the recipe, every asset once and the packer", () => {
  const sheet = { file: "a.png", width: 8, height: 8 }
  const { home, ...rest } = game({ sprites: [sheet, { ...sheet, scaled: [4, 4] }], sounds: ["s.wav"] },
    { "a.png": "", "s.wav": "", "unused.png": "" }, audio(1))
  const inputs = artInputs({ home, ...rest })
  assert.deepEqual(inputs.filter(path => path.startsWith(home)),
    ["pack.json", "a.png", "s.wav"].map(name => join(home, "assets", name)))
  const tools = ["art/pack.mjs", "art/package.json", "art/package-lock.json",
    "export/projects/src/packet_bytes.blood", "export/projects/src/packet_webp.blood", "export/projects/src/packet_vp.blood", "export/projects/src/packet_vp_kernel.blood", "export/projects/src/packet_rows.blood", "export/projects/src/packet_vp_tables.blood", "export/projects/src/packet_fonts.blood", "export/projects/src/packet_ttf.blood", "export/projects/src/packet_recipe.blood", "export/projects/src/packet_smooth.blood", "export/projects/src/texture.blood",
    "export/projects/src/packet_cells.blood", "export/projects/src/packet_cue.blood", "export/projects/src/packet.blood", "export/projects/src/packet_plate.blood", "export/projects/src/packet_tiles.blood", "export/projects/src/packet_rans.blood"]
  assert.deepEqual(inputs.filter(path => !path.startsWith(home)).sort(), tools.map(name => join(root, "tools", name)).sort())
  // A path from the repository root names the same files.
  assert.deepEqual(artInputs({ home: home.slice(root.length), ...rest }), inputs)
})

test("the sound layout comes from the recipe alone", () => {
  // None of these files exist, and there is no size or audio metadata.
  const { home } = game({ sprites: [{ file: "none.png", width: 8, height: 8 }], sounds: ["b.wav", "a.wav", "b.wav"] })
  assert.deepEqual(soundLayout(home), { count: 3, table: 24 })
  assert.deepEqual(soundLayout(home.slice(root.length)), { count: 3, table: 24 }, "a path from the repository root")
  assert.deepEqual(soundLayout(game({ sounds: Array(12).fill("s.wav") }).home), { count: 12, table: 24 })

  const missing = game({}).home
  rmSync(join(missing, "assets"), { recursive: true })
  for (const home of [missing, game({}).home, game({ sounds: [] }).home]) {
    assert.deepEqual(soundLayout(home), { count: 0, table: 24 })
  }
})

test("the sound layout refuses a bad recipe or folder by name", () => {
  for (const [recipe, message] of [
    [undefined, /pack\.json is missing/],
    ["{", /pack\.json is not valid JSON/],
    [[], /pack\.json must be an object/],
    [{ sound: [] }, /unknown field "sound"/],
    [{ sounds: "s.wav" }, /pack\.json: sounds must be a list/],
    [{ sounds: null }, /pack\.json: sounds must be a list/],
    [{ sounds: ["s.wav", 7] }, /sounds\[1\] must be a file name/],
    [{ sounds: ["s.mp3"] }, /sounds\[0\] must be a \.wav file: s\.mp3/],
    [{ sounds: ["../s.wav"] }, /sounds\[0\] must stay inside assets/],
    [{ sounds: Array(13).fill("s.wav") }, /sounds has 13 entries\. The limit is 12/],
  ]) assert.throws(() => soundLayout(game(recipe).home), message, JSON.stringify(recipe))
  for (const home of [undefined, "", {}]) assert.throws(() => soundLayout(home), /project\.home must be the game's folder/)
  assert.throws(() => soundLayout(join(scratch, "nowhere")), /project\.home cannot be found/)
})

test("bad recipes and projects are refused by name", () => {
  const sheet = { file: "a.png", width: 8, height: 8 }
  const files = { "a.png": "", "s.wav": "", "p.mrl": "" }
  const recipes = [
    ["{", /pack\.json is not valid JSON/],
    [[], /pack\.json must be an object/],
    [{ sprite: [] }, /unknown field "sprite"/],
    [{ sprites: {} }, /sprites must be a list/],
    [{ sprites: ["a.png"] }, /sprites\[0\] must be an object/],
    [{ sprites: [{ file: "a.png", width: 8 }] }, /sprites\[0\] needs "height"/],
    [{ sprites: [sheet, { ...sheet, widht: 8 }] }, /sprites\[1\] has an unknown field "widht"/],
    [{ sprites: [{ ...sheet, height: 1.5 }] }, /height must be a whole number/],
    [{ sprites: [{ ...sheet, count: 0 }] }, /count must be a whole number/],
    [{ sprites: [{ ...sheet, scaled: 4 }] }, /scaled must be \[width, height\]/],
    [{ sprites: [{ ...sheet, scaled: [4, "4"] }] }, /scaled must be a whole number/],
    [{ sprites: [{ ...sheet, smooth: "no" }] }, /smooth must be true or false/],
    [{ sprites: [{ ...sheet, diamond: { frame: 0 } }] }, /diamond needs "radius"/],
    [{ sprites: [{ ...sheet, file: "s.wav" }] }, /must be a \.webp or \.png file/],
    [{ sprites: [{ ...sheet, file: "none.png" }] }, /sprites\[0\]\.file cannot be found/],
    [{ fonts: [{ family: "papyrus", size: 12 }] }, /not a font in tools\/art\/package\.json: papyrus/],
    [{ fonts: [{ family: "../canvas", size: 12 }] }, /not a font/],
    [{ fonts: [{ family: "cinzel", size: 500 }] }, /size must be a whole number/],
    [{ backdrops: ["a.png"] }, /backdrops\[0\] must be a \.mrl file/],
    [{ backdrops: Array(7).fill("p.mrl") }, /has 7 entries. The limit is 6/],
    [{ sounds: Array(13).fill("s.wav") }, /has 13 entries. The limit is 12/],
    [{ sounds: ["s.wav"] }, /1 entries but project\.audio\.count is undefined/],
  ]
  for (const [recipe, message] of recipes) assert.throws(() => artInputs(game(recipe, files)), message, JSON.stringify(recipe))
  assert.throws(() => artInputs(game(undefined)), /pack\.json is missing/)

  const sounds = { sounds: ["s.wav"] }
  for (const [options, message] of [
    [audio(2), /1 entries but project\.audio\.count is 2/],
    [{ audio: { count: 1, table: 20, rate: 22050 } }, /audio\.table must be 24/],
    [{ audio: { count: 1, table: 24 } }, /audio\.rate must be/],
    [{ width: 0 }, /project\.width/],
    [{ height: 5000 }, /project\.height/],
    [{ home: join(scratch, "nowhere") }, /project\.home cannot be found/],
  ]) assert.throws(() => artInputs(game(sounds, files, options)), message)
})

test("assets cannot come from outside the assets folder", () => {
  const outside = join(scratch, "outside")
  mkdirSync(outside)
  writeFileSync(join(outside, "s.wav"), wav(tone(10)))
  const files = { "s.wav": wav(tone(10)) }
  for (const name of ["../outside.wav", "sub/../../x.wav", "..\\x.wav", join(outside, "s.wav"), "", 7]) {
    assert.throws(() => artInputs(game({ sounds: [name] }, files, audio(1))), /must stay inside assets|must be a file name/, String(name))
  }
  for (const [name, target] of [["link.wav", join(outside, "s.wav")], ["dir", outside]]) {
    const project = game({ sounds: [name === "dir" ? "dir/s.wav" : name] }, files, audio(1))
    symlinkSync(target, join(project.home, "assets", name))
    assert.throws(() => artInputs(project), /must stay inside assets/, name)
  }
  const recipe = game(undefined)
  writeFileSync(join(outside, "pack.json"), "{}")
  symlinkSync(join(outside, "pack.json"), join(recipe.home, "assets/pack.json"))
  assert.throws(() => artInputs(recipe), /must stay inside assets/)
  const inside = game({ sounds: ["link.wav"] }, files, audio(1))
  symlinkSync("s.wav", join(inside.home, "assets/link.wav"))
  artInputs(inside)
})

test("damaged and oversized sounds and plates name their file", async () => {
  await assert.rejects(pack(game({ sounds: ["s.wav"] }, { "s.wav": wav(tone(50), 22050) }, audio(1))),
    /Cannot read .*s\.wav: Expected a plain mono 16-bit PCM WAV at 11025 Hz/)
  await assert.rejects(pack(game({ sounds: ["s.wav"] }, { "s.wav": wav(tone(5000)) }, { width: 16, height: 16, ...audio(1) })),
    /s\.wav is too long to unpack in the player's 16 × 16 scratch frame/)
  await assert.rejects(pack(game({ backdrops: ["p.mrl"] }, { "p.mrl": "paint" })), /Cannot read .*p\.mrl/)
})

// Four 16 × 12 frames in two rows. The visible box grows with the frame
// number, and the last frame is blank.
function paint() {
  const { createCanvas } = createRequire(join(root, "tools/art/package.json"))("@napi-rs/canvas")
  const c = createCanvas(32, 24).getContext("2d")
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]
  colors.forEach((color, i) => {
    c.fillStyle = `rgb(${color})`
    c.fillRect(i % 2 * 16 + 4 - i, (i >> 1) * 12 + 2, 8 + 2 * i, 8)
  })
  return { png: c.canvas.toBuffer("image/png"), colors }
}
const solid = (width, height, [r, g, b], inside = () => true) => ({ width, height,
  rgba: Uint8Array.from({ length: width * height * 4 }, (_, i) => {
    const visible = inside((i >> 2) % width, Math.floor(i / 4 / width))
    return [r / 17, g / 17, b / 17, visible ? 15 : 0][i & 3]
  }) })

test("Blood smooths at sheet boundaries and across cells like canvas", drawing, async () => {
  const { createCanvas } = createRequire(join(root, "tools/art/package.json"))("@napi-rs/canvas")
  const c = createCanvas(32, 24).getContext("2d")
  c.fillStyle = "#ef7733"
  c.fillRect(0, 0, 16, 24)
  c.fillStyle = "#3399cc80"
  c.fillRect(16, 0, 16, 24)
  for (const png of [paint().png, c.canvas.toBuffer("image/png")]) {
    const project = game({ sprites: [{ file: "a.png", width: 16, height: 12, count: 3, smooth: true }] }, { "a.png": png })
    const expected = await packCanvas(project)
    assert.deepEqual(packRecipe(project).subarray(32), expected.bytes)
    assert.deepEqual(await pack(project, undefined, true), expected)
  }
})

test("quad adapters get the same trimmed sprite rows and glyphs directly from Blood", drawing, async () => {
  const project = game({
    sprites: [{ file: "sheet.png", width: 16, height: 12, smooth: true, count: 3, scaled: [31, 19] }],
    fonts: [{ family: "cinzel", size: 19 }]
  }, { "sheet.png": paint().png })
  const reference = await canvasCells(project)
  const native = await pictureCells(project)
  assert.deepEqual(native.type, reference.type)
  // A clear texel has no visible color. The quad adapter zeros all its channels.
  const visible = ({ rgba, ...geometry }) => {
    const pixels = Buffer.from(rgba)
    for (let i = 0; i < pixels.length; i += 4) if (!pixels[i + 3]) pixels.writeUInt32LE(0, i)
    return { ...geometry, pixels }
  }
  assert.deepEqual(native.tiles.map(visible), reference.tiles.map(visible))
})

test("Blood resolves filter half ties at original size and handles resized PNG cells", drawing, async () => {
  const png = readFileSync(join(root, "examples/sunskip/assets/favicon.png"))
  const project = game({ sprites: [{ file: "cell.png", width: 128, height: 128, smooth: true }] }, { "cell.png": png })
  for (const scaled of [[128, 128], [63, 60], [161, 158]]) {
    writeFileSync(join(project.home, "assets/pack.json"), JSON.stringify({
      sprites: [{ file: "cell.png", width: 128, height: 128, scaled, smooth: true }]
    }))
    const reference = await packCanvas(project)
    assert.deepEqual(packRecipe(project).subarray(32), reference.bytes)
    assert.deepEqual(await pack(project, undefined, true), reference)
  }
})

test("a different game gets its own layout, sizes and pixels", drawing, async () => {
  const { png, colors } = paint()
  const sheet = { file: "a.png", width: 16, height: 12, count: 3 }
  const project = game({ backdrops: ["sky.mrl"], fonts: [{ family: "fira-sans", size: 11 }],
    sprites: [sheet, { ...sheet, count: 1, scaled: [32, 24] }, { ...sheet, diamond: { frame: 1, radius: 5 } }] }, { "a.png": png })
  execFileSync(process.execPath, ["tools/art/plate.mjs", join(project.home, "assets/a.png"),
    join(project.home, "assets/sky.mrl"), "--size", "320x180", "--quality", "60"], { cwd: root })
  const { raw, words } = open((await packCanvas(project)).bytes)

  const plate = packPlate(inflateSync(readFileSync(join(project.home, "assets/sky.mrl"))), 320, 180)
  const images = 7 + 95, first = 64 + 4 * images
  assert.deepEqual([...words.subarray(4, 8)], [first, plate.length / 4, 0, 0])
  assert.ok(raw.subarray(first * 4, first * 4 + plate.length).equals(plate))

  const diamond = (x, y) => Math.abs(x - 4.5) + Math.abs(y - 3.5) <= 5
  const plain = colors.map((color, i) => solid(8 + 2 * i, 8, color))
  const expected = [...plain, solid(16, 16, colors[0]), plain[0], solid(10, 8, colors[1], diamond), plain[2]]
  const sizes = Array.from({ length: 7 }, (_, i) => [...words.subarray(65 + 4 * i, 68 + 4 * i)])
  assert.deepEqual(sizes, expected.map(tile => [tile.width, tile.height, 0]))

  const [at, length, stored] = words.subarray(16, 19)
  assert.equal(at, first + plate.length / 4)
  assert.equal(words[64], at)
  const stream = packTiles(expected)
  assert.ok(raw.subarray(at * 4, (at + length) * 4).equals(stream), "every texel matches the sheet")
  // The first letter follows the sprites, and the letters end the block.
  const letters = Array.from({ length: 95 }, (_, i) => words.subarray(64 + 4 * (7 + i), 68 + 4 * (7 + i)))
  assert.equal(letters[0][0], at + Math.max(length, stored))
  for (const [i, [offset, w, h, advance]] of letters.entries()) {
    assert.deepEqual([w, h], [advance + 4, 16])
    assert.equal(offset + Math.ceil(w * h / 8), letters[i + 1]?.[0] ?? words.length)
  }

  // Smoothing filters even an unscaled frame, which leaves a faint edge.
  const soft = open((await pack(game({ sprites: [{ ...sheet, smooth: true }] }, { "a.png": png }))).bytes)
  assert.deepEqual([...soft.words.subarray(65, 67)], [10, 10])
})

const block = (width, height, [r, g, b]) => {
  const { createCanvas } = createRequire(join(root, "tools/art/package.json"))("@napi-rs/canvas")
  const c = createCanvas(width, height).getContext("2d")
  c.fillStyle = `rgb(${[r, g, b]})`
  c.fillRect(0, 0, width, height)
  return c.canvas.toBuffer("image/png")
}

test("one tiny sprite is enough, alone or before letters and sounds", drawing, async () => {
  const color = [51, 102, 204], samples = tone(4)
  const more = { fonts: [{ family: "fira-sans", size: 11 }], sounds: ["s.wav"] }
  for (const [side, extra] of [[1, {}], [8, {}], [1, more]]) {
    const { raw, words } = open((await pack(game({ sprites: [{ file: "a.png", width: side, height: side }], ...extra },
      { "a.png": block(side, side, color), "s.wav": wav(samples) }, extra.sounds ? audio(1) : {}))).bytes)
    const stream = packTiles([solid(side, side, color)]), length = stream.length / 4, stored = side + side * side
    const at = extra.fonts ? 68 + 4 * 95 : 68
    assert.ok(length > stored)
    assert.deepEqual([...words.subarray(16, 19)], [at, length, stored])
    assert.deepEqual([...words.subarray(64, 68)], [at, side, side, 0])
    assert.ok(raw.subarray(at * 4, (at + length) * 4).equals(stream))
    // The block that engine/src/atlas_tests.blood unpacks. The other words of its stream are code tables.
    if (side === 1) assert.deepEqual([length, words[at + 192]], [193, 0x000103e8])
    if (!extra.fonts) {
      assert.equal(words.length, at + length)
      continue
    }
    assert.equal(words[68], at + length, "letters start after the stream")
    assert.equal(words[24] + samples.length / 2, words.length, "the sound ends the block")
  }
})

test("a font alone starts right after the table", drawing, async () => {
  const { words } = open((await pack(game({ fonts: [{ family: "fira-sans", size: 11 }] }))).bytes)
  assert.deepEqual([...words.subarray(16, 19)], [444, 0, 0])
  assert.equal(words[64], 444)
})

test("a sprite's rows stay within reach of their headers", drawing, async () => {
  const one = (width, height) => pack(game({ sprites: [{ file: "a.png", width, height }] },
    { "a.png": block(width, height, [255, 0, 0]) }, { height: 256 }))
  assert.equal(open((await one(256, 255)).bytes).words[18], 65535)
  await assert.rejects(one(255, 256), /pack\.json: sprites\[0\] frame 0 needs 65536 words for its rows.*"scaled"/)
})

test("sheets must fit their grid and the player", drawing, async () => {
  const { png } = paint()
  const sheet = { file: "a.png", width: 16, height: 12, count: 3 }
  const refuse = (sprite, message, options) =>
    assert.rejects(pack(game({ sprites: [{ ...sheet, ...sprite }] }, { "a.png": png }, options)), message)
  await refuse({ width: 15 }, /do not divide the 32 × 24 sheet/)
  await refuse({ count: 5 }, /count is 5 but the sheet has 4 frames/)
  await refuse({ count: undefined }, /sprites\[0\] frame 3 is empty/)
  await refuse({ diamond: { frame: 3, radius: 5 } }, /diamond\.frame must be below 3/)
  await refuse({ scaled: [800, 600] }, /The limit is 256 × 256/)
  await refuse({ scaled: [160, 120] }, /pack\.json: sprites have .* 32 × 32 scratch frame holds 1024\. Use fewer/, { width: 32, height: 32 })
  await assert.rejects(pack(game({ sprites: [sheet] }, { "a.png": "not a picture" })), /Cannot read .*a\.png/)
})

test("Blood emits the same cue widths and bytes as the independent PCM reference", async () => {
  const { packCells } = await import("../tools/export/resolver.mjs")
  const { encodeCue, decodeCue } = await import("../tools/lib/cue.mjs")
  const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const clips = [Buffer.alloc(2), Buffer.alloc(4), Buffer.alloc(400), wav(tone(400)).subarray(44),
    ...["fallen", "room-door", "sword-swing-a", "hit-a", "ui-deny"].map(name =>
      readFileSync(join(root, "examples/riftfall/assets/audio", name + ".wav")).subarray(44))]
  const input = Buffer.concat([...[960, 540, 0, 0, 0, clips.length].map(word),
    ...clips.flatMap(pcm => [word(pcm.length), pcm])])
  const { words, raw } = open(packCells(input).subarray(32))
  clips.forEach((pcm, i) => {
    let expected = pcm, bits = 0
    for (const width of [5, 6, 7]) {
      const coded = encodeCue(pcm, width)
      if (coded.length >= pcm.length) break
      const decoded = decodeCue(coded, pcm.length / 2, width)
      let peak = 0, noise = 0, energy = 0
      for (let at = 0; at < pcm.length; at += 2) {
        const sample = pcm.readInt16LE(at), error = sample - decoded.readInt16LE(at)
        peak = Math.max(peak, Math.abs(error))
        noise += error * error
        energy += sample * sample
      }
      if (peak < 1000 && noise * 1585 <= energy) { expected = coded; bits = width; break }
    }
    const at = words[24 + 2 * i] * 4
    assert.equal(words[48 + i], bits)
    assert.ok(raw.subarray(at, at + expected.length).equals(expected))
    assert.ok(raw.subarray(at + expected.length, at + pcm.length).every(x => !x))
  })
  assert.throws(() => packCells(input.subarray(0, -1)), /Incomplete art data/)
  assert.throws(() => packCells(Buffer.concat([input, word(0)])), /Unexpected data/)
})

test("rend pack builds a PNG sheet and a WAV without a recipe host and observes edits", drawing, async () => {
  const { encodePng } = await import("../tools/lib/png.mjs")
  const sheet = { file: "sheet.png", width: 8, height: 8, diamond: { frame: 1, radius: 3 } }
  const recipe = { sprites: [sheet], sounds: ["click.wav"] }
  const project = game(recipe, { "click.wav": wav(tone(400)) }, audio(1))
  const { home } = project
  const name = "atlas_" + scratch.split("-").at(-1).toLowerCase()
  const config = JSON.parse(readFileSync(join(root, "examples/quiver/export.json")))
  writeFileSync(join(home, "export.json"), JSON.stringify({ ...config, art: true, audio: { rate: 11025 } }))
  writeFileSync(join(home, "package.blood"), `Package { name: "${name}", caps: [] }`)
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "src/main.blood"), `namespace ${name}\n`)
  const draw = color => {
    const data = Buffer.alloc(16 * 8 * 4)
    for (let y = 1; y < 7; y++) for (let x = 1; x < 15; x++) data.writeUInt32BE(color, (y * 16 + x) * 4)
    writeFileSync(join(home, "assets/sheet.png"), encodePng({width:16,height:8,data}))
  }
  const build = () => execFileSync("./rend", ["pack", home], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim()
  try {
    draw(0x112233ff)
    const file = build()
    const viaHost = await packCanvas(project)
    assert.deepEqual(readFileSync(file), viaHost.bytes)
    assert.deepEqual(await pack(project, undefined, join(home, "game.rpk")), viaHost)
    draw(0x445566ff)
    const changed = build()
    assert.notEqual(changed, file)
    assert.deepEqual(readFileSync(changed), (await packCanvas(project)).bytes)
    draw(0x112233ff)
    assert.equal(build(), file)
    sheet.scaled = [4, 5]
    const saveRecipe = () => writeFileSync(join(home, "assets/pack.json"), JSON.stringify(recipe))
    saveRecipe()
    assert.deepEqual(readFileSync(build()), (await packCanvas(project)).bytes)
    // Two cells together exercise every combination of a channel and alpha.
    delete sheet.scaled
    delete sheet.diamond
    sheet.width = 256
    sheet.height = 128
    project.height = 256
    writeFileSync(join(home, "export.json"), JSON.stringify({ ...config, height: 256, art: true, audio: { rate: 11025 } }))
    const data = Buffer.alloc(256 * 256 * 4)
    for (let i = 0; i < 65536; i++) data.writeUInt32BE((i % 256) * 0x1010100 + (i >> 8), 4 * i)
    writeFileSync(join(home, "assets/sheet.png"), encodePng({width:256,height:256,data}))
    saveRecipe()
    assert.ok(readFileSync(build()).equals((await packCanvas(project)).bytes), "all 65,536 color and alpha pairs")
    if (spawnSync("cwebp", ["-version"]).status === 0) {
      const path = join(home, "assets/sheet.png"), webp = join(home, "assets/sheet.webp")
      execFileSync("cwebp", ["-quiet", "-lossless", "-exact", path, "-o", webp])
      sheet.file = "sheet.webp"
      saveRecipe()
      assert.ok(readFileSync(build()).equals((await packCanvas(project)).bytes), "WebP and canvas decode agree")
      sheet.smooth = true
      for (const scaled of [[256, 128], [91, 65], [213, 141]]) {
        sheet.scaled = scaled
        saveRecipe()
        const reference = await packCanvas(project)
        assert.ok(readFileSync(build()).equals(reference.bytes), "smoothed WebP " + scaled)
        assert.deepEqual(await pack(project, undefined, true), reference)
      }
      writeFileSync(webp, Buffer.alloc(32))
      assert.throws(build, /not a WebP/)
    }
    sheet.file = "../sheet.png"
    writeFileSync(join(home, "assets/pack.json"), JSON.stringify(recipe))
    assert.throws(build, /inside assets/)
  } finally { rmSync(join(root, ".rend/pixels", name), { recursive: true, force: true }) }
})

// Synthetic, unhinted "O", followed by a composite that moves it one pixel.
// All distances are design units, one per pixel at 16 px.
function outlineFixture() {
  const words = (...values) => {
    const buf = Buffer.alloc(2 * values.length)
    values.forEach((v, i) => buf.writeUInt16BE(v & 65535, i * 2))
    return buf
  }
  const simple = Buffer.concat([words(2, 0, 0, 8, 8, 3, 7, 0), Buffer.alloc(8, 1),
    words(0, 8, 0, -8, 2, 0, 4, 0), words(0, 0, 8, 0, -6, 4, 0, -4)])
  const composite = words(-1, 1, 0, 9, 8, 3, 1, 1, 0)
  const tables = {
    head: Buffer.alloc(54), maxp: words(1, 0, 3), hhea: Buffer.alloc(36), hmtx: words(10, 0, 0, 1),
    cmap: words(0, 1, 3, 1, 0, 12, 4, 32, 0, 4, 4, 1, 0, 78, 65535, 0, 77, 65535, -76, 1, 0, 0),
    loca: words(0, 0, simple.length / 2, (simple.length + composite.length) / 2),
    glyf: Buffer.concat([simple, composite])
  }
  tables.head.writeUInt16BE(16, 18)
  tables.hhea.writeUInt16BE(1, 34)
  const directory = Buffer.alloc(12 + 16 * Object.keys(tables).length)
  directory.writeUInt32BE(65536)
  directory.writeUInt16BE(Object.keys(tables).length, 4)
  let at = directory.length, i = 12
  for (const [tag, table] of Object.entries(tables)) {
    directory.write(tag, i)
    directory.writeUInt32BE(at, i + 8)
    directory.writeUInt32BE(table.length, i + 12)
    at += table.length
    i += 16
  }
  return Buffer.concat([directory, ...Object.values(tables)])
}

test("native TrueType rasterization preserves holes, metrics and composite offsets", async () => {
  const font = outlineFixture(), recipe = { fonts: [{ file: "face.ttf", size: 16 }] }
  const project = game(recipe, { "face.ttf": font })
  const { type } = await pictureCells(project)
  assert.equal(type.length, 95)
  for (const offset of [0, 1]) {
    const { width, height, advance, mask } = type[77 - 32 + offset]
    assert.deepEqual([width, height, advance], [14, 24, 10])
    for (let i = 0; i < width * height; i++) {
      const x = i % width - 2 - offset, y = Math.floor(i / width) - 8
      const ink = x >= 0 && x < 8 && y >= 0 && y < 8 && (x < 2 || x >= 6 || y < 2 || y >= 6)
      assert.equal(mask[i >> 1] >> (i % 2 * 4) & 15, ink ? 15 : 0)
    }
  }
  assert.deepEqual(artInputs(project).filter(p => /\.(ttf|rfs)$/.test(p)), [join(project.home, "assets/face.ttf")])
  assert.deepEqual(packBare(project).run(), packRecipe(project).subarray(32))
  for (const end of [0, 12, font.length - 1]) {
    assert.throws(() => packRecipe(game(recipe, { "face.ttf": font.subarray(0, end) })), /TrueType/)
  }
})

test("quadratic outlines have partial coverage and cyclic components fail", async () => {
  const recipe = { fonts: [{ file: "face.ttf", size: 16 }] }
  const face = outlineFixture()
  // The final two tables contain 56 bytes of simple contours and an
  // 18-byte composite. Mark two adjacent points off-curve for an implied midpoint.
  const simple = face.length - 18 - 56
  face.fill(0, simple + 16, simple + 18)
  const { type } = await pictureCells(game(recipe, { "face.ttf": face }))
  const { mask } = type[77 - 32]
  assert.ok(mask.some(byte => (byte & 15) > 0 && (byte & 15) < 15))
  assert.deepEqual((await pictureCells(game(recipe, { "face.ttf": face }))).type, type)
  face.writeUInt16BE(2, face.length - 6)
  assert.throws(() => packRecipe(game(recipe, { "face.ttf": face })), /TrueType/)
})

test("a 16-bit source painting can still be imported for a mural", drawing, () => {
  // Two 8-bit RGBA pixels occupy the same row as one 16-bit pixel.
  const png = encodePng({ width: 2, height: 1, data: Buffer.from([75, 75, 115, 115, 155, 155, 255, 255]) })
  png.writeUInt32BE(1, 16)
  png[24] = 16
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29)
  const normal = encodePng({ width: 1, height: 1, data: Buffer.from([75, 115, 155, 255]) })
  function mural(bytes) {
    const file = join(scratch, "source.png"), output = join(scratch, "source.mrl")
    writeFileSync(file, bytes)
    execFileSync(process.execPath, ["tools/art/plate.mjs", file, output, "--size", "32x32"], { cwd: root })
    return inflateSync(readFileSync(output))
  }
  assert.deepEqual(mural(png), mural(normal))
})
