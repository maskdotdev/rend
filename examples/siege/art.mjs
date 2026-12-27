// Build-time art only. Fractara's source art and fonts never enter the game bundle.
import { fileURLToPath } from "node:url"
import { join, resolve } from "node:path"
import { homedir } from "node:os"
import { mkdir, writeFile, rename } from "node:fs/promises"
import { loadCanvas } from "../../tools/art/pack.mjs"
import { packField } from "./pack.mjs"
import { paintLegions } from "./legion-art.mjs"
import { paintInterface } from "./interface.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const { createCanvas, loadImage, GlobalFonts } = loadCanvas()
export { loadImage }
export const root = resolve(process.env.FRACTARA_ROOT || join(homedir(), "code/games/fractara"))
export const sheet = (w, h) => createCanvas(w, h).getContext("2d")

// The same registration is used for every frame of a weapon swing.
function trim(image) {
  const { width, height } = image
  const c = sheet(width, height)
  c.drawImage(image, 0, 0)
  const pixels = c.getImageData(0, 0, width, height).data
  let left = width, right = -1, top = height, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 24) continue
      left = Math.min(x, left)
      right = Math.max(x, right)
      top = Math.min(y, top)
      bottom = Math.max(y, bottom)
    }
  }
  if (right < left) throw new Error("Empty sprite in the siege atlas")
  return [left, top, right - left + 1, bottom - top + 1]
}

// Reduce in stages. A direct 560 to 24 pixel sample loses fine weapons and armor.
export function sprite(image, width, height, clip = trim(image)) {
  let src = image, bounds = clip
  const ratio = Math.min(width / clip[2], height / clip[3])
  const w = Math.max(1, Math.round(clip[2] * ratio)), h = Math.max(1, Math.round(clip[3] * ratio))
  let scale = 1
  while (scale * 2 * ratio <= 1) scale *= 2
  for (; scale >= 1; scale /= 2) {
    const c = sheet(w * scale, h * scale)
    c.imageSmoothingQuality = "high"
    c.drawImage(src, ...bounds, 0, 0, w * scale, h * scale)
    src = c.canvas
    bounds = [0, 0, src.width, src.height]
  }
  return src
}

const metals = ["breaker", "ranger", "cinder"]
const invaders = ["phase_skitterer", "goblin-archer-v1", "hobgoblin-v1"]

export async function loadFighters(source) {
  const guard = name => source("structures/citadel-units/" + name + ".webp")
  const fighters = await Promise.all([
    ...metals.map(name => guard(name + "-frame-v2")),
    ...invaders.map(name => source("mob-atlases/source/approved/mobs/" + name + ".png")),
  ])
  const attacks = await Promise.all(metals.map(name => guard(name + "-frame-attack-v3")))
  return { fighters, attacks }
}

function army(c, { fighters, attacks }) {
  for (const [kind, image] of fighters.entries()) {
    const defender = kind < 3
    const size = [25, 23, 25, 24, 22, 26][kind]
    const idle = sprite(image, size, size)
    for (let pose = 0; pose < 5; pose++) {
      const cell = sheet(32, 32)
      const attack = attacks[kind]
      if (pose && attack) {
        if (attack.width !== 1120 || attack.height !== 1120) throw new Error("Unexpected Frame attack sheet")
        const index = pose - 1
        cell.drawImage(sprite(attack, 32, 32, [(index % 2) * 560, (index >> 1) * 560, 560, 560]), 0, 0)
      } else {
        cell.translate(16 + [0, 1, -1, -2, 0][pose], 26)
        cell.rotate([0, 0.11, -0.08, -0.20, -0.05][pose])
        cell.drawImage(idle, -Math.floor(idle.width / 2), -idle.height)
        cell.resetTransform()
      }
      const x = (5 * kind + pose) * 32
      for (let style = 0; style < 4; style++) {
        const y = 864 + style * 32
        c.save()
        c.translate(x, y)
        c.fillStyle = "#26170385"
        c.beginPath()
        c.ellipse(16, 25, 11, 3.5, 0, 0, Math.PI * 2)
        c.fill()
        c.strokeStyle = defender ? "#58f5fa" : "#ff7650"
        c.lineWidth = 1.4
        c.beginPath()
        c.ellipse(16, 24.5, 10, 3.5, 0, 0.3, Math.PI - 0.3)
        c.stroke()
        const ink = sheet(32, 32)
        ink.drawImage(cell.canvas, 0, 0)
        ink.globalCompositeOperation = "source-atop"
        ink.fillStyle = [defender ? "#0861b52a" : "#cd320c23", "#fffadcd1", "#4fdde7ae",
          defender ? "#ffda568a" : "#c169f7b0"][style]
        ink.fillRect(0, 0, 32, 32)
        if (!defender && style === 3) c.globalAlpha = 0.75
        c.drawImage(ink.canvas, 0, 0)
        c.restore()
      }
    }
  }
}

function glow(c, x, y, radius, inner, outer) {
  const halo = c.createRadialGradient(x, y, 0, x, y, radius)
  halo.addColorStop(0, inner)
  halo.addColorStop(0.38, outer + "9a")
  halo.addColorStop(1, outer + "00")
  c.fillStyle = halo
  c.fillRect(x - radius, y - radius, 2 * radius, 2 * radius)
}

function projectiles(c) {
  const colors = ["#ff9f35", "#41eaff", "#ed5dff", "#fff5bc", "#79eaff", "#ff5d21",
    "#ffcf6a", "#a4eeff", "#67ffa0", "#ff781c", "#43bfff", "#68331e"]
  for (const [i, color] of colors.entries()) {
    c.save()
    c.translate(16 + i * 32, 1008)
    if (i === 11) {
      c.scale(1, 0.55)
      glow(c, 0, 0, 16, "#160d0aaf", "#312014")
    } else if (i === 6 || i === 7) {
      c.shadowColor = color
      c.shadowBlur = 3
      c.fillStyle = "#fff6d5"
      c.beginPath()
      c.moveTo(-13, 10)
      c.quadraticCurveTo(0, -11, 13, -8)
      c.quadraticCurveTo(0, -6, -13, 10)
      c.fill()
    } else {
      glow(c, 0, 0, i < 3 ? 9 : 12, "#fffce7", color)
      c.fillStyle = "#fffdeb"
      if (i === 2) c.scale(-1, 1)
      if (i < 3) {
        c.beginPath()
        c.moveTo(-16, 0)
        c.lineTo(3, -1.4)
        c.lineTo(2, 1.4)
        c.fill()
      } else if (i === 9 || i === 10) {
        c.beginPath()
        c.moveTo(-3, 4)
        c.lineTo(i === 9 ? 4 : -2, -12)
        c.lineTo(4, 5)
        c.lineTo(0, 9)
        c.fill()
      } else {
        c.fillRect(-1, -6, 2, 12)
        c.fillRect(-5, -1, 10, 2)
      }
    }
    c.restore()
  }
  for (const [i, color] of ["#ffbb46", "#6bf6ed", "#9accff", "#fff9c7", "#d63825", "#ff722c"].entries()) {
    c.fillStyle = color
    c.fillRect(400 + i, 992, 1, 1)
  }
}

function aura(c, i, radius, color, shade) {
  c.save()
  c.translate(152 + i * 304, 1176)
  const circle = r => { c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2) }
  const light = c.createRadialGradient(0, 0, 2, 0, 0, radius)
  light.addColorStop(0, shade + "46")
  light.addColorStop(.67, shade + "27")
  light.addColorStop(.94, color + "7f")
  light.addColorStop(1, shade + "c0")
  c.fillStyle = light
  circle(radius)
  c.fill()
  c.strokeStyle = color
  c.lineWidth = 2
  c.stroke()
  c.lineWidth = 1.25
  c.strokeStyle = "#fff7d1ca"
  circle(radius - 9)
  c.stroke()
  for (let j = 0; j < 32; j++) {
    c.fillStyle = j % 4 === 0 ? "#fffce8" : color
    c.fillRect(-1, radius - 7, 2, 5)
    if (j % 4 === 0) {
      c.beginPath()
      c.moveTo(0, radius - 22)
      c.lineTo(5, radius - 10)
      c.lineTo(0, radius - 5)
      c.lineTo(-5, radius - 10)
      c.fill()
    }
    c.rotate(Math.PI / 16)
  }
  c.restore()
}

export function loadFaces(track) {
  for (const face of ["cinzel", "fira-sans"]) {
    const font = join(here, "../../tools/art/node_modules/@fontsource", face, "files", face + "-latin-700-normal.woff2")
    if (!GlobalFonts.registerFromPath(track(font), face)) throw new Error("Could not load " + face)
  }
}

// PNG entries keep the local Mac icon independent of an installed icon compiler.
async function icon(out, tower) {
  const chunk = (type, bytes) => {
    const header = Buffer.alloc(8)
    header.write(type)
    header.writeUInt32BE(bytes.length + 8, 4)
    return Buffer.concat([header, bytes])
  }
  const entries = []
  for (const [type, size] of [["icp5", 32], ["icp6", 64], ["ic07", 128], ["ic08", 256]]) {
    const c = sheet(size, size)
    const building = sprite(tower, size, size)
    c.drawImage(building, Math.floor((size - building.width) / 2), Math.floor((size - building.height) / 2))
    entries.push(chunk(type, await c.canvas.encode("png")))
  }
  await writeFile(join(out, "Citadel.icns"), chunk("icns", Buffer.concat(entries)))
}

export async function packArt(out, { preview = false, inspect, legion = false } = {}) {
  await mkdir(out, { recursive: true })
  const inputs = []
  function track(path) { inputs.push(path); return path }
  const source = path => loadImage(track(join(root, "assets/runtime-source", path)))
  const client = path => loadImage(track(join(root, "packages/client/public", path + ".png")))
  loadFaces(track)
  const c = sheet(1536, 1888)
  const [background, units, banner, fire, ice, tower, skull] = await Promise.all([
    loadImage(track(join(here, "assets/emberfall.png"))), loadFighters(source), client("assets/skill-art/war-banner-v1"),
    client("assets/pet-skill-art/dragon-fire-v1"), client("sprites/items/approved/tidal-core-v1"),
    source("structures/citadel-structures/citadel-core-stone-arch-v2.webp"), client("assets/skill-art/mark-v1"),
  ])
  c.imageSmoothingQuality = "high"
  c.drawImage(background, 0, 0, 1536, 864)
  army(c, units)
  projectiles(c)
  if (!legion) {
    aura(c, 0, 150, "#95ffa0", "#439b43")
    aura(c, 1, 105, "#ffcc63", "#ff4400")
    aura(c, 2, 140, "#a4fbff", "#177cff")
  }
  paintInterface(c, { banner, fire, ice, tower, skull, guards: units.fighters[0], beasts: units.fighters[5] }, sprite, legion)
  await icon(out, tower)
  if (legion) paintLegions(c, sheet)
  if (preview) await writeFile(join(out, "atlas.png"), await c.canvas.encode("png"))
  const { data } = c.getImageData(0, 0, c.canvas.width, c.canvas.height)
  // Bake the alpha once. Both targets receive identical pixel bytes, including translucent edges.
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]
    if (alpha === 255) continue
    for (let j = 0; j < 3; j++) data[i + j] = (data[i + j] * alpha + 127) / 255 | 0
  }
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4)
  const field = packField(pixels, { legion, compact: !!legion })
  inspect?.(pixels, field)
  const file = join(out, "field.rpk")
  const staged = file + "." + process.pid
  await writeFile(staged, field)
  await rename(staged, file)
  return inputs
}
