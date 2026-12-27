// The atlas of Grand Siege drawn with quads. It holds the interface at twice the size, so letters stay crisp on a
// dense screen, and every pose three times as large as in the older picture. The places are those of
// ../siege/art.mjs from row 864 on, times two.
import { join } from "node:path"
import { mkdir, writeFile } from "node:fs/promises"
import { loadFaces, loadFighters, loadImage, root, sheet, sprite } from "../siege/art.mjs"
import { paintInterface } from "../siege/interface.mjs"
import { pennant } from "../siege/legion-art.mjs"
import { crystal } from "../siege/spell-art.mjs"

const cell = 96
// Thirty poses for the close view and thirty for the crowd. They fill the gap beside the three outcomes.
const poses = { x: 512, y: 320, columns: 13 }
// Banners and a crystal where the small poses used to be.
const props = { size: 64, columns: 30 }

/** One fighter without anything under it. The feet stand in row 78. */
function figure(kind, pose, idle, attack) {
  const c = sheet(cell, cell)
  if (pose && attack) {
    const index = pose - 1
    c.drawImage(sprite(attack, cell, cell, [(index % 2) * 560, (index >> 1) * 560, 560, 560]), 0, 0)
  } else {
    c.translate(48 + [0, 3, -3, -6, 0][pose], 78)
    c.rotate([0, 0.11, -0.08, -0.20, -0.05][pose])
    c.drawImage(idle, -Math.floor(idle.width / 2), -idle.height)
    c.resetTransform()
  }
  // A moving picture needs an empty edge.
  c.clearRect(0, 0, cell, 1)
  c.clearRect(0, cell - 1, cell, 1)
  c.clearRect(0, 0, 1, cell)
  c.clearRect(cell - 1, 0, 1, cell)
  return c
}

// The light of either side, and of each kind when seen from afar.
const sides = [[88, 206, 255], [255, 122, 58]]
const tints = [[44, 142, 235], [48, 186, 226], [98, 120, 250], [214, 58, 96], [236, 112, 44], [204, 50, 30]]

/** The same fighter up close: brighter, with the light of its side along the edge that faces the sky. */
function lit(kind, plain) {
  const image = plain.getImageData(0, 0, cell, cell), { data } = image, side = sides[kind < 3 ? 0 : 1]
  const cover = Uint8Array.from({ length: cell * cell }, (_, n) => data[n * 4 + 3])
  for (let n = 3 * cell; n < cover.length; n++) {
    if (!cover[n]) continue
    const rim = cover[n - 2 * cell] < 90 ? .6 : cover[n - 3 * cell - 1] < 90 ? .28 : 0
    for (let k = 0; k < 3; k++) {
      const ink = Math.min(255, data[n * 4 + k] * 1.45 + 10)
      data[n * 4 + k] = ink + (side[k] - ink) * rim
    }
  }
  const c = sheet(cell, cell)
  c.putImageData(image, 0, 0)
  return c
}

/** The same fighter to be seen from afar: more contrast, the color of its side, a lit crest and its shadow. */
function distant(kind, near) {
  const c = sheet(cell, cell), image = near.getImageData(0, 0, cell, cell), { data } = image
  // The green of the archers would vanish in the grass.
  const tint = tints[kind], dye = kind === 4 ? .6 : .38
  const cover = Uint8Array.from({ length: cell * cell }, (_, n) => data[n * 4 + 3])
  for (let n = 0; n < cover.length; n++) {
    if (!cover[n]) continue
    const row = n / cell | 0
    // The first six texels under the sky catch the light.
    const crest = row > 5 && cover[n - 6 * cell] < 60 ? 70 : 0
    // Legs sink into the dark between the ranks, so one row stands out from the next.
    const depth = Math.min(1, Math.max(0.35, (92 - row) / 40))
    for (let k = 0; k < 3; k++) {
      const ink = (data[n * 4 + k] - 75) * 1.5 + 82
      data[n * 4 + k] = Math.min(255, Math.max(0, (ink * (1 - dye) + tint[k] * dye + crest) * depth))
    }
  }
  near = sheet(cell, cell)
  near.putImageData(image, 0, 0)
  const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1)
  shade.addColorStop(0, "#090714d0")
  shade.addColorStop(.6, "#0c071c70")
  shade.addColorStop(1, "#0c071c00")
  c.translate(48, 79)
  c.scale(36, 13)
  c.fillStyle = shade
  c.fillRect(-1, -1, 2, 2)
  c.resetTransform()
  c.drawImage(near.canvas, 0, 0)
  return c
}

export async function packArt(out) {
  await mkdir(out, { recursive: true })
  const inputs = []
  const track = path => { inputs.push(path); return path }
  const source = path => loadImage(track(join(root, "assets/runtime-source", path)))
  const client = path => loadImage(track(join(root, "packages/client/public", path + ".png")))
  loadFaces(track)
  const [units, banner, fire, ice, tower, skull] = await Promise.all([
    loadFighters(source), client("assets/skill-art/war-banner-v1"), client("assets/pet-skill-art/dragon-fire-v1"),
    client("sprites/items/approved/tidal-core-v1"), source("structures/citadel-structures/citadel-core-stone-arch-v2.webp"),
    client("assets/skill-art/mark-v1"),
  ])
  const c = sheet(3072, 2048)
  c.imageSmoothingQuality = "high"
  c.scale(2, 2)
  c.translate(0, -864)
  // The interface places a picture by its size. Give it one twice as large and show it at half of that.
  const draw = c.drawImage.bind(c)
  c.drawImage = (image, x, y) => draw(image, x + Math.floor(image.width / 2) - image.width / 4,
    y + Math.floor(image.height / 2) - image.height / 4, image.width / 2, image.height / 2)
  paintInterface(c, { banner, fire, ice, tower, skull, guards: units.fighters[0], beasts: units.fighters[5] },
    (image, width, height) => sprite(image, width * 2, height * 2), "grand")
  c.drawImage = draw
  c.resetTransform()

  for (const [kind, image] of units.fighters.entries()) {
    const size = [75, 69, 75, 72, 66, 78][kind], idle = sprite(image, size, size)
    for (let pose = 0; pose < 5; pose++) {
      const plain = figure(kind, pose, idle, units.attacks[kind]), n = kind * 5 + pose
      for (const [at, picture] of [[n, lit(kind, plain)], [n + 30, distant(kind, plain)]]) {
        c.drawImage(picture.canvas, poses.x + at % poses.columns * cell, poses.y + Math.floor(at / poses.columns) * cell)
      }
    }
  }
  const { size, columns } = props
  const paints = [...Array.from({ length: 16 }, (_, n) => c => pennant(c, n >> 3, n & 7)), crystal]
  for (const [n, paint] of paints.entries()) {
    c.save()
    c.beginPath()
    c.rect(n % columns * size + 1, Math.floor(n / columns) * size + 1, size - 2, size - 2)
    c.clip()
    c.translate(n % columns * size, Math.floor(n / columns) * size)
    c.scale(2, 2)
    paint(c)
    c.restore()
  }
  await writeFile(join(out, "atlas.png"), await c.canvas.encode("png"))
  return inputs
}
