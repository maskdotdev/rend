// The runtime has one Rend atlas. This build-time adapter never writes copies of
// Fractara's creature art in the repo. A standalone checkout uses the original cast.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { packPlates } from "../../tools/export/resolver.mjs"
import { fontInputs, loadCanvas, pack } from "../../tools/art/pack.mjs"
import { packCast } from "./quads.mjs"

const assets = fileURLToPath(new URL("./assets/", import.meta.url))
const local = join(homedir(), "code/games/fractara")
const root = process.env.FRACTARA_ROOT ?? (existsSync(join(local, "assets/runtime-source/mob-atlases")) ? local : "")
const approved = "assets/runtime-source/mob-atlases/source/approved/dungeon/"
const dragon = name => "apps/fractara-marketing/public/images/claim/boss/" + name + ".webp"
const bloom = name => "packages/client/public/sprites/mobs/bloom/" + name + "-v1.png"

// Each row is a Rend sprite sheet. Columns follow the map's order.
// The fourth scout uses the animated original in combat.
const sheets = [
  [54, 50, ["pit_guardian", "dire_rat", "skeletal_warrior", "phase_lord", "dryad",
    "dire_beast", "deep_one", dragon("wyrmling"), "anchor_sentinel", bloom("sproutling")]],
  [74, 72, ["ancestor_shaman", "sludge_golem", "spectral_guardian", "rift_aberration", "treant",
    "chimera", "assets/runtime-source/mobs/siren-v1/siren-idle-alpha-master-v1.png",
    dragon("cinder_drake"), "riftforged_construct", bloom("rose-knight")]],
  [134, 120, ["krogar", "the_rat_king", "grandmaster_shin", "phase_lord", "mother_tree_guardian",
    "chimera_king", "leviathans_avatar", dragon("ancient_dragon"), "aethyron",
    "assets/runtime-source/bosses/bloom-queen-v1/bloom-queen-open-sun.png"]],
  [84, 80, ["fractured_smith", "living_keystone", bloom("thorn-seneschal")]],
  [52, 42, [bloom("pollen-moth")]],
]

// Trim transparent source padding before fitting each silhouette to its role.
// The player draws from the center of a frame, including during a turn.
async function roster(out, recipe, inputs, sources) {
  const { createCanvas, loadImage } = loadCanvas()
  for (const [row, [width, height, names]] of sheets.entries()) {
    const file = "roster-" + row + ".png"
    const c = createCanvas(names.length * width, height).getContext("2d")
    c.imageSmoothingQuality = "high"
    for (const [i, name] of names.entries()) {
      const fallback = recipe.sprites[[1, 3, 4, 3, 2][row]]
      const path = sources ? join(sources, extname(name) ? name : approved + name + ".png") : join(assets, fallback.file)
      inputs.push(path)
      const image = await loadImage(path)
      const w = sources ? image.width : fallback.width, h = sources ? image.height : fallback.height
      const pixels = createCanvas(w, h).getContext("2d")
      pixels.drawImage(image, 0, 0)
      const { data } = pixels.getImageData(0, 0, w, h)
      let left = w, top = h, right = -1, bottom = -1
      for (let y = 0; y < h; ++y) for (let x = 0; x < w; ++x) {
        if (data[(y * w + x) * 4 + 3] < 32) continue
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x)
        bottom = Math.max(bottom, y)
      }
      if (left > right) throw Error("Empty creature in " + path)
      const sw = right - left + 1, sh = bottom - top + 1
      const scale = Math.min((width - 2) / sw, (height - 2) / sh) * (sources ? 1 : 0.90)
      const dw = Math.round(scale * sw), dh = Math.round(scale * sh)
      c.save()
      c.translate(i * width + width / 2, height / 2)
      if (sources) c.scale(-1, 1) // Rend mirrors right-facing art for a foe looking left.
      c.drawImage(image, left, top, sw, sh, -dw / 2, -dh / 2, dw, dh)
      c.restore()
    }
    writeFileSync(join(out, file), c.canvas.toBuffer("image/png"))
    if (row !== 2) recipe.sprites.push({ file, width, height })
  }
}


// Only one guardian is visible at a time. Rend trims and packs them as usual.
// Keep their sprite stream but reserve two bytes per texel instead of four.
// The row headers stay intact so they use the same clipper as other sprites.
async function guardianRows(home) {
  const [width, height, names] = sheets[2]
  const sprites = [{ file: "roster-2.png", width, height }]
  writeFileSync(join(home, "assets/pack.json"), JSON.stringify({ sprites }))
  const { bytes } = await pack({ home, width: 960, height: 540 })
  const raw = inflateSync(bytes.subarray(4))
  const word = n => raw.readUInt32LE(4 * n)
  const first = word(16), words = word(17)
  const entries = Buffer.alloc(names.length * 16)
  let cursor = entries.length / 4
  for (let i = 0; i < names.length; ++i) {
    const at = 64 + 4 * i
    const end = i + 1 < names.length ? word(at + 4) : first + word(18)
    const w = word(at + 1), h = word(at + 2), count = end - word(at) - h
    for (const [j, v] of [cursor, w, h, count].entries()) entries.writeUInt32LE(v, i * 16 + j * 4)
    cursor += h + Math.ceil(count / 2)
  }
  const region = Buffer.alloc(cursor * 4)
  if (entries.length + words * 4 > region.length) throw Error("Guardian stream exceeds its room")
  entries.copy(region)
  raw.copy(region, entries.length, 4 * first, 4 * (first + words))
  return { region, words }
}

// The cover uses the full-screen atlas slot. Smaller scenes use Rend plates
// of their own in a trailer, followed by twelve word offsets. This lets
// Blood read just one 480 × 270 mural when a door opens, into the wall cache.
function addChambers({ bytes, report }, inputs, guardians) {
  const packed = [inflateSync(bytes.subarray(4))]
  packed[0].writeUInt32LE(packed[0].length / 4, 19 * 4)
  packed[0].writeUInt32LE(guardians.words, 20 * 4)
  packed.push(guardians.region)
  const first = packed[0].length + guardians.region.length
  let end = first
  const index = Buffer.alloc(12 * 4)
  const files = Array.from({ length: 11 }, (_, i) => join(assets, "chambers", (i + 1) + ".mrl"))
  inputs.push(...files)
  for (const [i, plate] of packPlates(files, 480, 270).entries()) {
    index.writeUInt32LE(end / 4, 4 * i)
    packed.push(plate)
    end += plate.length
  }
  index.writeUInt32LE(end / 4, 44)
  packed.push(index)
  const raw = Buffer.concat(packed)
  if (raw.length > 6 * 1024 * 1024 || raw.length % 4) throw Error("Bad Riftfall atlas length")
  raw.writeUInt32LE(raw.length / 4, 4)
  const size = Buffer.alloc(4)
  size.writeUInt32LE(raw.length)
  const compress = data => deflateSync(data, { level: 9, memLevel: 6 })
  report.fightersAndItems.bytes += guardians.region.length
  report.fightersAndItems.compressed += compress(guardians.region).length
  report.rooms.bytes += raw.length - first
  report.rooms.compressed += compress(raw.subarray(first)).length
  return { bytes: Buffer.concat([size, compress(raw)]), report }
}

export async function buildAtlas(out, sources = root, classic = false, quads = false) {
  const input = join(assets, "classic.json")
  const inputs = [input]
  const recipe = JSON.parse(readFileSync(input))
  if (!classic) recipe.backdrops = quads ? [] : ["cover.mrl"]
  const dest = join(out, "assets")
  mkdirSync(dest, { recursive: true })
  for (const file of new Set([...recipe.backdrops, ...recipe.sounds, ...recipe.sprites.map(entry => entry.file)])) {
    inputs.push(join(assets, file))
    mkdirSync(dirname(join(dest, file)), { recursive: true })
    copyFileSync(join(assets, file), join(dest, file))
  }
  if (!classic) {
    await roster(dest, recipe, inputs, sources)
    inputs.push(join(assets, "landmarks.png"))
    copyFileSync(join(assets, "landmarks.png"), join(dest, "landmarks.png"))
    recipe.sprites.push({ file: "landmarks.png", width: 44, height: 50 })
  }
  const project = { home: out, width: 960, height: 540, audio: { rate: 22050, count: 12, table: 24 } }
  if (quads) {
    const [width, height] = sheets[2]
    recipe.sprites.push({ file: "roster-2.png", width, height })
    return { bytes: await packCast(project, recipe), inputs }
  }
  const guardians = classic ? null : await guardianRows(out)
  writeFileSync(join(dest, "pack.json"), JSON.stringify(recipe))
  inputs.push(...fontInputs(recipe.fonts))
  const packed = await pack(project)
  return { ...(classic ? packed : addChambers(packed, inputs, guardians)), inputs }
}

export async function packArt(out, { renderer } = {}) {
  const { bytes, inputs } = await buildAtlas(out, root, false, renderer === "quads")
  writeFileSync(join(out, "riftfall.rpk"), bytes)
  rmSync(join(out, "assets"), { recursive: true })
  return inputs
}
