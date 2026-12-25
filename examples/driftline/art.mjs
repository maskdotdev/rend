// Adds the drawn parts of Driftline's atlas: the letters, a truck and a roadworks barrier. The
// painted cars and the palm already in assets/atlas.png stay as they are, so this can run again.
//
//   node examples/driftline/art.mjs
//
// It prints the `Letters` value that src/scene.blood uses.
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { stampLetters } from "../../tools/art/letters.mjs"

const require = createRequire(new URL("../../tools/art/package.json", import.meta.url))
const { createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas")
const path = fileURLToPath(new URL("assets/atlas.png", import.meta.url))
const image = await loadImage(readFileSync(path))
const canvas = createCanvas(1024, 512)
const g = canvas.getContext("2d")
g.drawImage(image, 0, 0)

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
// The back of a box truck, 134 x 150.
function truck() {
  for (const x of [8, 100]) box(x, 122, 26, 28, "#0d0716", 4)
  box(3, 2, 128, 122, fade(0, 0, 0, 124, "#ff9d6b", "#b0406f", "#4a1c57", "#2a1240"), 5)
  box(8, 8, 118, 104, fade(8, 0, 126, 0, "#8d3f79", "#5d2b69", "#3a1c55"), 2)
  // Doors, hinges and locking bars.
  box(66, 8, 2, 104, "#170a26")
  for (const x of [20, 46, 86, 112]) {
    box(x, 10, 3, 100, fade(0, 10, 0, 110, "#ffb48f", "#9c5480", "#53306a"))
    box(x - 3, 74, 9, 4, "#e5a2a0")
  }
  for (const y of [18, 54, 92]) {
    box(8, y, 6, 5, "#d98b95")
    box(120, y, 6, 5, "#d98b95")
  }
  box(3, 2, 128, 3, "#ffd9a8", 2)
  // Marker lights along the roof, then the bumper.
  for (const x of [14, 60, 67, 74, 116]) box(x, 5, 6, 3, "#ffce5c", 1)
  box(0, 114, 134, 15, fade(0, 114, 0, 129, "#54365f", "#1b0d29"), 3)
  for (let i = 0; i < 9; i++) box(26 + i * 9.4, 117, 5, 8, i % 2 ? "#f4e4d2" : "#d6264a")
  for (const x of [5, 111]) {
    box(x, 116, 18, 9, "#ff2645", 2)
    box(x + 3, 118, 12, 3, "#ffc3a8", 1)
  }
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
at(888, 300, 134, 150, truck)
at(888, 454, 134, 56, barrier)
console.log(stampLetters(g, GlobalFonts, { x: 888, y: 0, w: 22, h: 29, columns: 6, family: "fira-sans", weight: 800 }))
writeFileSync(path, canvas.toBuffer("image/png"))
