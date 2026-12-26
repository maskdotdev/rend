// Packs Driftline's atlas: every vehicle at every angle, the letters and a roadworks barrier. The
// painted palm comes from art/palm.png.
//
//   tools/art/bloodshot/bake-driftline.sh BLOODSHOT_CHECKOUT
//   node examples/driftline/art.mjs
//
// It writes assets/atlas.png and src/vehicles.blood, and prints the `Letters` value that
// src/scene.blood uses.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { stampLetters } from "../../tools/art/letters.mjs"
import { palettePng } from "../../tools/art/palette.mjs"

const require = createRequire(new URL("../../tools/art/package.json", import.meta.url))
const { createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas")
const path = fileURLToPath(new URL("assets/atlas.png", import.meta.url))
const palm = await loadImage(readFileSync(new URL("art/palm.png", import.meta.url)))
const frames = fileURLToPath(new URL("../../.rend/driftline-cars/", import.meta.url))
if (!existsSync(frames)) throw Error("Render the vehicles first with tools/art/bloodshot/bake-driftline.sh")

// ---- Vehicles ----

// The camera of tools/art/bloodshot/driftline_cars.blood, in meters and stage pixels.
const LENS = 1337, BACK = 15.73, HIGH = 2.824, SIDE = 600, GROUND = 240
// `density` is atlas pixels for each stage pixel at the player's axle. The slide stays sharp on a
// dense screen. A spin passes too quickly to see, and the rivals are mostly further away.
const looks = [
  { name: "PLAYER", folder: 0, step: 3, long: 2.1, wide: 1.0, density: (at) => (at <= 48 ? 1.65 : 0.95),
    lamp: [0.57, 0.665, 2.08], pipe: [0.63, 0.265, 2.12], tire: [0.945, 0, 1.27] },
  { name: "LIGHT", folder: 1, step: 4, long: 2.1, wide: 1.0, density: () => 1.4,
    lamp: [0.58, 0.665, 2.06], pipe: [0.63, 0.265, 2.12], tire: [0.945, 0, 1.27] },
  { name: "DARK", folder: 2, step: 4, long: 2.1, wide: 1.0, density: () => 1.4,
    lamp: [0.57, 0.665, 2.08], pipe: [0.63, 0.265, 2.12], tire: [0.945, 0, 1.27] },
  { name: "TRUCK", folder: 3, step: 4, long: 2.9, wide: 1.35, density: () => 0.85,
    lamp: [1.1, 0.64, 2.94], pipe: [1.1, 0.4, 2.8], tire: [1.1, 0, 2.05] },
]
/// Stage pixels right of and below the vehicle's middle on the ground line, nose turned right.
function project(look, degrees, [x, y, z]) {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  const depth = BACK + look.long - (z * c + x * s)
  return [(LENS * (x * c - z * s)) / depth, (LENS * (HIGH - y)) / depth - GROUND]
}
// The colors at the edge of a render are mixed with its sky. Take them from just inside instead.
function cutOut(render, matte, w, h) {
  const { data } = render, cover = matte.data
  const from = new Uint8ClampedArray(data)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const a = cover[i]
      data[i + 3] = a
      if (a === 0 || a >= 250) continue
      let n = 0, r = 0, g = 0, b = 0
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const k = ((y + dy) * w + x + dx) * 4
          if (cover[k] >= 250) { r += from[k]; g += from[k + 1]; b += from[k + 2]; n++ }
        }
      if (n) { data[i] = r / n; data[i + 1] = g / n; data[i + 2] = b / n }
    }
  return render
}
async function pixels(file) {
  const picture = await loadImage(readFileSync(file))
  const c = createCanvas(picture.width, picture.height), pen = c.getContext("2d")
  pen.drawImage(picture, 0, 0)
  return { c, pen, data: pen.getImageData(0, 0, c.width, c.height) }
}
async function frame(look, index) {
  const at = index * look.step
  const base = frames + look.folder + "/f" + index
  const [render, matte] = await Promise.all([pixels(base + ".png"), pixels(base + "_matte.png")])
  const size = render.c.width
  render.pen.putImageData(cutOut(render.data, matte.data, size, size), 0, 0)
  // Mirror it, so that a positive angle turns the nose to the right, and lay its shadow under it.
  const k = look.density(at)
  const side = Math.ceil(SIDE * k)
  const c = createCanvas(side, side), pen = c.getContext("2d")
  pen.imageSmoothingQuality = "high"
  const [cx, cy] = [side / 2, side / 2 + GROUND * k]
  const back = look.long - 0.12, w = look.wide
  pen.filter = `blur(${3.2 * k}px)`
  pen.fillStyle = "rgba(9,3,18,.9)"
  pen.beginPath()
  for (const [x, z] of [[-w, -back], [w, -back], [w, back], [-w, back]]) {
    const [px, py] = project(look, at, [x, 0, z])
    pen.lineTo(cx + px * k, cy + py * k)
  }
  pen.fill()
  pen.filter = "none"
  pen.translate(side, 0)
  pen.scale(-1, 1)
  // Halving first averages every rendered pixel.
  const half = createCanvas(size / 2, size / 2), small = half.getContext("2d")
  small.imageSmoothingQuality = "high"
  small.drawImage(render.c, 0, 0, size / 2, size / 2)
  pen.drawImage(k > 1.5 ? render.c : half, 0, 0, side, side)
  const { data } = pen.getImageData(0, 0, side, side)
  let [x0, y0, x1, y1] = [side, side, 0, 0]
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      if (data[(y * side + x) * 4 + 3] > 6) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1)
      }
  const tenths = (v) => Math.round(v * 10)
  const marks = {}
  for (const part of ["lamp", "pipe", "tire"]) {
    const [x, y, z] = look[part]
    // Past a right angle the lamps are the ones on the nose.
    const spot = part === "lamp" && at > 90 ? [0.6, 0.405, -2.13] : [x, y, z]
    marks[part] = [-1, 1].flatMap((s) => project(look, at, [spot[0] * s, spot[1], spot[2]]).map(tenths))
  }
  return {
    look, at, c, from: [x0, y0], w: x1 - x0, h: y1 - y0, marks,
    box: [(x0 - cx) / k, (y0 - cy) / k, (x1 - cx) / k, (y1 - cy) / k].map(tenths),
  }
}
const vehicles = (
  await Promise.all(
    looks.flatMap((look) =>
      readdirSync(frames + look.folder)
        .map((name) => name.match(/^f(\d+)\.png$/)?.[1])
        .filter(Boolean)
        .map((index) => frame(look, Number(index))),
    ),
  )
).sort((a, b) => a.look.folder - b.look.folder || a.at - b.at)

// Tallest first, each in the highest free place. Two clear pixels keep neighbors apart.
const WIDE = 2048
const taken = [{ x: 610, y: 0, w: 414, h: 512 }]
for (const v of [...vehicles].sort((a, b) => b.h - a.h || b.w - a.w)) {
  const spots = [[0, 0], ...taken.flatMap((t) => [[t.x + t.w + 2, t.y], [t.x, t.y + t.h + 2], [0, t.y + t.h + 2]])]
  const free = ([x, y]) =>
    x + v.w <= WIDE && taken.every((t) => x >= t.x + t.w + 2 || t.x >= x + v.w + 2 || y >= t.y + t.h + 2 || t.y >= y + v.h + 2)
  ;[v.x, v.y] = spots.filter(free).sort((a, b) => a[1] - b[1] || a[0] - b[0])[0]
  taken.push(v)
}
const TALL = Math.ceil(Math.max(...taken.map((t) => t.y + t.h)) / 64) * 64
if (TALL > 2048) throw Error(`The atlas is ${TALL} pixels tall and a browser is sure of only 2048. Lower a density.`)
const canvas = createCanvas(WIDE, TALL)
const g = canvas.getContext("2d")
g.drawImage(palm, 610, 0)
for (const v of vehicles) g.drawImage(v.c, ...v.from, v.w, v.h, v.x, v.y, v.w, v.h)

const table = looks.map((look) => {
  const own = vehicles.filter((v) => v.look === look)
  const turns = own.map((v) => `    rend.Turn { at: ${v.at * 10}, x: ${v.x}, y: ${v.y}, w: ${v.w}, h: ${v.h}, left: ${v.box[0]}, top: ${v.box[1]}, right: ${v.box[2]}, bottom: ${v.box[3]} },`)
  const marks = own.map((v) => `    [${[...v.marks.lamp, ...v.marks.pipe, ...v.marks.tire].join(", ")}],`)
  return `const ${look.name}_TURNS: [rend.Turn; ${own.length}] = [\n${turns.join("\n")}\n]\nconst ${look.name}_MARKS: [[i32; 12]; ${own.length}] = [\n${marks.join("\n")}\n]\n`
})
writeFileSync(
  new URL("src/vehicles.blood", import.meta.url),
  `// Written by examples/driftline/art.mjs. Every angle of every vehicle in the atlas, nose to the right.
//
// The marks are the left and right lamp, exhaust pipe and rear tire as x and y, in tenths of a
// stage pixel from the vehicle's middle on the road. Past a right angle the lamps are on the nose.
namespace driftline

${table.join("\n")}`,
)
console.log(`${vehicles.length} vehicle frames in ${WIDE} x ${TALL}`)

// ---- Drawn parts ----

function box(x, y, w, h, fill, r = 0) {
  g.beginPath()
  g.roundRect(x, y, w, h, r)
  g.fillStyle = fill
  g.fill()
}
function fade(x0, y0, x1, y1, ...stops) {
  const paint = g.createLinearGradient(x0, y0, x1, y1)
  stops.forEach((color, i) => paint.addColorStop(i / (stops.length - 1), color))
  return paint
}
// A striped barrier with a lamp, 134 x 56.
function barrier() {
  for (const x of [22, 104]) {
    box(x, 14, 8, 40, fade(x, 0, x + 8, 0, "#f3d9c9", "#7d5a78"))
    box(x - 10, 51, 28, 5, "#1b1027", 2)
  }
  for (const y of [15, 33]) {
    g.save()
    g.beginPath()
    g.roundRect(1, y, 132, 14, 2)
    g.clip()
    box(1, y, 132, 14, "#fff1dc")
    g.fillStyle = "#ff5a1f"
    for (let x = -20; x < 150; x += 26) {
      g.beginPath()
      g.moveTo(x, y + 14)
      g.lineTo(x + 13, y + 14)
      g.lineTo(x + 27, y)
      g.lineTo(x + 14, y)
      g.fill()
    }
    box(1, y + 10, 132, 4, "rgba(60,14,60,.35)")
    g.restore()
  }
  for (const x of [26, 108]) {
    g.beginPath()
    g.arc(x, 8, 7, 0, 7)
    g.fillStyle = "#ffb327"
    g.fill()
    g.beginPath()
    g.arc(x - 1, 6, 3, 0, 7)
    g.fillStyle = "#fff6cf"
    g.fill()
  }
}
function at(x, y, w, h, draw) {
  g.clearRect(x, y, w, h)
  g.save()
  g.translate(x, y)
  draw()
  g.restore()
}
at(888, 454, 134, 56, barrier)
console.log(stampLetters(g, GlobalFonts, { x: 888, y: 0, w: 22, h: 29, columns: 6, family: "fira-sans", weight: 800 }))
writeFileSync(path, palettePng(g.getImageData(0, 0, WIDE, TALL).data, WIDE, TALL))
