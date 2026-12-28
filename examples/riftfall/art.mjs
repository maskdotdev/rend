// The runtime has one Rend atlas. This build-time adapter never writes copies of
// Fractara's creature art in the repo. A standalone checkout uses the original cast.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { fitRow, packPlates, pictureStream, runArtBinary } from "../../tools/export/resolver.mjs"
import { encodePng } from "../../tools/lib/png.mjs"
import { fontInputs, pack } from "../../tools/art/pack.mjs"
import { artGenerator } from "../../tools/pixels/build.mjs"
import { palettePng } from "../../tools/art/palette.mjs"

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
function roster(out, recipe, inputs, sources) {
  for (const [row, [width, height, names]] of sheets.entries()) {
    const file = "roster-" + row + ".png"
    const fallback = recipe.sprites[[1, 3, 4, 3, 2][row]]
    const paths = sources
      ? names.map(name => join(sources, extname(name) ? name : approved + name + ".png"))
      : [join(assets, fallback.file)]
    inputs.push(...paths)
    const frames = sources ? { mirror: true } : { cellWidth: fallback.width, cellHeight: fallback.height, percent: 90 }
    const data = fitRow(paths.map(path => readFileSync(path)), { width, height, count: names.length, ...frames })
    writeFileSync(join(out, file), encodePng({ width: width * names.length, height, data }))
    if (row !== 2) recipe.sprites.push({ file, width, height })
  }
}

// Leave the original files and compression settings at the host boundary.
// Both scene layouts and all procedural pixels live in the art package.
function word(value) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}

async function generate(mode, ...sections) {
  const binary = await artGenerator("riftfall")
  return runArtBinary(binary, [], Buffer.concat([word(mode), ...sections.flatMap(data => [word(data.length), data])]))
}

async function packCast(project, { sprites, fonts, sounds }) {
  const recipe = join(project.home, "assets/pack.json")
  writeFileSync(recipe, JSON.stringify({ sprites, fonts, sounds }))
  const cells = pictureStream(project)
  writeFileSync(recipe, JSON.stringify({ sounds }))
  const sound = inflateSync((await pack(project)).bytes.subarray(4))
  const output = await generate(1, sound, cells)
  const size = output.readUInt32LE(0), height = output.readUInt32LE(4)
  const raw = output.subarray(8, 8 + size)
  writeFileSync(join(project.home, "cast.png"), palettePng(output.subarray(8 + size), 1024, height))
  return Buffer.concat([word(size), deflateSync(raw, { level: 9 })])
}

async function guardianRows(home) {
  const [width, height] = sheets[2]
  const sprites = [{ file: "roster-2.png", width, height }]
  writeFileSync(join(home, "assets/pack.json"), JSON.stringify({ sprites }))
  const { bytes } = await pack({ home, width: 960, height: 540 })
  return inflateSync(bytes.subarray(4))
}

async function addChambers({ bytes, report }, inputs, guardians) {
  const files = Array.from({ length: 11 }, (_, i) => join(assets, "chambers", (i + 1) + ".mrl"))
  inputs.push(...files)
  const base = inflateSync(bytes.subarray(4))
  const output = await generate(0, base, guardians, ...packPlates(files, 480, 270))
  const raw = output.subarray(4), first = base.length + output.readUInt32LE(0)
  const compress = data => deflateSync(data, { level: 9, memLevel: 6 })
  report.fightersAndItems.bytes += first - base.length
  report.fightersAndItems.compressed += compress(raw.subarray(base.length, first)).length
  report.rooms.bytes += raw.length - first
  report.rooms.compressed += compress(raw.subarray(first)).length
  return { bytes: Buffer.concat([word(raw.length), compress(raw)]), report }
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
    roster(dest, recipe, inputs, sources)
    inputs.push(join(assets, "landmarks.png"))
    copyFileSync(join(assets, "landmarks.png"), join(dest, "landmarks.png"))
    recipe.sprites.push({ file: "landmarks.png", width: 44, height: 50 })
  }
  const project = { home: out, width: 960, height: 540, audio: { rate: 22050, count: 12, table: 24 } }
  inputs.push(...fontInputs(recipe.fonts))
  if (quads) {
    const [width, height] = sheets[2]
    recipe.sprites.push({ file: "roster-2.png", width, height })
    return { bytes: await packCast(project, recipe), inputs }
  }
  const guardians = classic ? null : await guardianRows(out)
  writeFileSync(join(dest, "pack.json"), JSON.stringify(recipe))
  const packed = await pack(project)
  return { ...(classic ? packed : await addChambers(packed, inputs, guardians)), inputs }
}

export async function packArt(out, { renderer } = {}) {
  const { bytes, inputs } = await buildAtlas(out, root, false, renderer === "quads")
  writeFileSync(join(out, "riftfall.rpk"), bytes)
  rmSync(join(out, "assets"), { recursive: true })
  return inputs
}
