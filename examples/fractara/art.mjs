// This is a development-time sprite packer. Only its two PNGs reach the renderer.
// Registered character layers, item cells and the two typefaces match the client.
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../..")
const require = createRequire(join(root, "tools/art/package.json"))
const { createCanvas, GlobalFonts, loadImage } = require("@napi-rs/canvas")
const sheet = (w, h) => createCanvas(w, h).getContext("2d")

// Trim once, at import, so zone tests and the art agree on every target.
function trim(image) {
  const { width, height } = image
  const ctx = sheet(width, height)
  ctx.drawImage(image, 0, 0)
  const { data } = ctx.getImageData(0, 0, width, height)
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(width * y + x) * 4 + 3] < 12) continue
      left = Math.min(x, left)
      top = Math.min(y, top)
      right = Math.max(x, right)
      bottom = Math.max(y, bottom)
    }
  }
  if (right < 0) throw new Error("Empty Fractara sprite")
  return [left, top, right - left + 1, bottom - top + 1]
}

function fit(ctx, image, x, y, w, h, pad = 3) {
  const [sx, sy, sw, sh] = trim(image)
  const scale = Math.min((w - 2 * pad) / sw, (h - 2 * pad) / sh)
  const dw = Math.round(sw * scale), dh = Math.round(sh * scale)
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(image, sx, sy, sw, sh, Math.round(x + (w - dw) / 2), Math.round(y + (h - dh) / 2), dw, dh)
}

function cell(image, cols, rows, col, row) {
  const w = image.width / cols, h = image.height / rows
  if (!Number.isInteger(w) || w !== h) throw new Error("Fractara item sheet layout changed")
  const ctx = sheet(w, h)
  ctx.drawImage(image, col * w, row * h, w, h, 0, 0, w, h)
  return ctx.canvas
}

async function sprites(atlas, checkout, inputs) {
  const image = path => { inputs.push(path); return loadImage(path) }
  const art = path => image(join(checkout, "assets/runtime-source", path))
  const sprite = path => image(join(checkout, "packages/client/public/sprites", path + ".png"))
  const head = id => Promise.all(["hair-back", "faces", "hair-front"].map(layer =>
    art(`character-rig/otherglass-v1/${layer}/${id}.png`)))
  const [body, rowan, briar, weapon, mob, motes, bolas, sword, coin, pouch, stun,
    olive, berry, brush, rock, herb] = await Promise.all([
    art("character-rig/modular-v1/body.png"),
    head("male-body-2"), head("female-body-4"),
    art("equipment-layers/weapons/iron-sword-starter-v2.png"),
    art("mob-atlases/source/approved/mobs/phase_skitterer.png"),
    art("item-atlases/items/fracture-point/fracture-point-items-v1.webp"),
    art("item-atlases/crafting/crafting-items-atlas-v3.webp"),
    art("items/starter-weapons/iron-sword-v1.png"),
    sprite("items/common/gold-pile-v1"), sprite("items/common/pouch-v1"),
    sprite("items/approved/lightning-core-v1"),
    sprite("environment/biome-trees/mediterranean-olive-v1"), sprite("environment/healing-spruce-v2"),
    sprite("environment/vegetation/sunsage"), sprite("environment/calibration/field-rock-v1"),
    sprite("items/common/sunsage-leaves-v1"),
  ])
  function composite(layers) {
    const ctx = sheet(256, 256)
    for (const image of layers) ctx.drawImage(image, 0, 0, 256, 256)
    return ctx.canvas
  }
  const hero = ([back, face, front]) => composite([back, body, face, front, weapon])
  fit(atlas, hero(rowan), 0, 0, 160, 192)
  // Both fixture characters fit in the same texture. Keep the solo UVs intact.
  fit(atlas, hero(briar), 928, 112, 96, 144, 2)
  fit(atlas, composite(briar), 200, 166, 80, 80)
  fit(atlas, mob, 160, 0, 160, 160, 13)
  fit(atlas, cell(motes, 4, 2, 1, 1), 320, 0, 112, 112)
  fit(atlas, cell(bolas, 4, 4, 3, 0), 432, 0, 112, 112)
  fit(atlas, sword, 544, 0, 112, 112)
  fit(atlas, coin, 656, 0, 80, 80)
  fit(atlas, pouch, 736, 0, 80, 80)
  fit(atlas, composite(rowan), 816, 0, 96, 96)
  fit(atlas, stun, 912, 0, 80, 80)
  fit(atlas, olive, 320, 112, 160, 144)
  fit(atlas, berry, 480, 112, 160, 144)
  fit(atlas, brush, 640, 112, 96, 96)
  fit(atlas, rock, 736, 112, 96, 96)
  fit(atlas, herb, 832, 112, 96, 96)
}

// Pack printable ASCII into two 32-column grids. One logical line is 40px.
// Commit the measured advances so a headless build needs no fonts or game art.
function type(ctx, name, family, start, size, scale, inputs) {
  const font = join(root, `tools/art/node_modules/@fontsource/${family}/files/${family}-latin-700-normal.woff2`)
  inputs.push(font)
  const face = `Rend-${family}`
  if (!GlobalFonts.registerFromPath(font, face)) throw new Error("Missing font " + font)
  ctx.save()
  ctx.font = `700 ${size}px "${face}"`
  ctx.fillStyle = "#fff"
  const advance = []
  for (let i = 0; i < 95; i++) {
    const letter = String.fromCharCode(i + 32)
    const metrics = ctx.measureText(letter)
    const width = Math.min(29, Math.round(metrics.width * scale))
    advance.push(width)
    const x = i % 32 * 32 + 1
    const y = start + Math.floor(i / 32) * 42
    ctx.save()
    ctx.beginPath()
    ctx.rect(x - 1, y + 1, 32, 40)
    ctx.clip()
    ctx.fillText(letter, x, y + 32, width)
    ctx.restore()
  }
  ctx.restore()
  const lines = []
  for (let i = 0; i < advance.length; i += 16) lines.push("    " + advance.slice(i, i + 16).join(", ") + ",")
  return `const ${name}_ADVANCE: [i32; 95] = [\n${lines.join("\n")}\n]\n`
}

export async function packArt(output) {
  return pack(resolve(process.env.FRACTARA_ROOT || join(process.env.HOME, "code/games/fractara")), false, output)
}

export async function pack(checkout, updateMetrics = false, output = join(root, ".rend/fractara/assets")) {
  const inputs = [join(here, "assets/scrub.png"), join(here, "src/metrics.blood")]
  const atlas = sheet(1024, 512)
  const metrics = "namespace fractara\n\n// Generated by art.mjs --metrics. See type.blood.\n" +
    type(atlas, "SANS", "fira-sans", 256, 33, 0.95, inputs) + "\n" + type(atlas, "SERIF", "cinzel", 382, 32, 0.91, inputs)
  const source = join(here, "src/metrics.blood")
  if (updateMetrics) await writeFile(source, metrics)
  if (metrics !== await readFile(source, "utf8")) throw new Error("Text metrics changed. Run npm run art -- --metrics and review layout.")
  await sprites(atlas, checkout, inputs)
  await mkdir(output, { recursive: true, mode: 0o700 })
  const stage = join(output, randomUUID())
  await writeFile(stage, await atlas.canvas.encode("png"), { mode: 0o600 })
  await rename(stage, join(output, "atlas.png"))
  await copyFile(join(here, "assets/scrub.png"), stage)
  await rename(stage, join(output, "lake.png"))
  return inputs
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await pack(resolve(process.env.FRACTARA_ROOT || join(process.env.HOME, "code/games/fractara")), process.argv.includes("--metrics"))
}
