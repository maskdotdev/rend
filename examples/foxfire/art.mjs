// Adds the drawn parts of Foxfire's atlas: a hanging bough, three crow frames and the letters. The
// painted fox, thorns, lantern and ground already in assets/atlas.png stay as they are, so this can
// run again. assets/bough.png is the bough as it was painted, reaching in from the left.
//
//   node examples/foxfire/art.mjs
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

// Turned so that it hangs from above the picture, with its cut end out of sight. The lantern below
// its old place at 42, 140 stays.
const BOUGH = { x: 100, y: 0, w: 238, h: 238 }
const bough = await loadImage(readFileSync(new URL("assets/bough.png", import.meta.url)))
g.clearRect(0, 0, 342, 138)
g.clearRect(BOUGH.x, BOUGH.y, BOUGH.w, BOUGH.h)
g.clearRect(0, 138, 40, 48)
g.save()
g.beginPath()
g.rect(BOUGH.x, BOUGH.y, BOUGH.w, BOUGH.h)
g.clip()
g.translate(BOUGH.x + 121, BOUGH.y - 22)
g.scale(0.82, 0.82)
g.rotate(Math.PI / 3)
g.drawImage(bough, 0, 0)
g.restore()

// Each frame is 112 x 88 and faces left, toward the fox.
const CROWS = { x: 0, y: 248, w: 112, h: 88 }

function feathers(points, fill) {
  g.beginPath()
  g.moveTo(points[0][0], points[0][1])
  for (const p of points.slice(1)) {
    if (p.length === 2) g.lineTo(p[0], p[1])
    else g.quadraticCurveTo(p[0], p[1], p[2], p[3])
  }
  g.closePath()
  g.fillStyle = fill
  g.fill()
}

// `lift` moves the wing tips from above the back to below the belly.
function crow(lift) {
  const body = g.createLinearGradient(0, 24, 0, 66)
  body.addColorStop(0, "#5b4a86")
  body.addColorStop(0.45, "#2b2147")
  body.addColorStop(1, "#120d22")
  const wing = g.createLinearGradient(0, 44 - Math.abs(lift), 0, 44 + Math.abs(lift))
  wing.addColorStop(0, lift < 0 ? "#8a6ab4" : "#33274f")
  wing.addColorStop(1, lift < 0 ? "#33274f" : "#7d5ea6")
  // Far wing, tail, body, near wing.
  feathers([[50, 44], [58, 44 + lift * 0.62, 78, 44 + lift * 0.86], [74, 46 + lift * 0.4], [84, 45 + lift * 0.45], [68, 48]], "#1b1430")
  feathers([[70, 44], [92, 44, 108, 38], [99, 46], [110, 48], [98, 52], [104, 58], [84, 58, 66, 54]], "#1b1430")
  feathers([[18, 41], [24, 29, 38, 31], [60, 31, 82, 46], [74, 62, 50, 62], [30, 62, 24, 50]], body)
  const tip = 44 + lift
  feathers(
    [
      [38, 42],
      [40, 44 + lift * 0.7, 60, tip],
      [59, 44 + lift * 0.72],
      [72, 45 + lift * 0.88],
      [68, 46 + lift * 0.56],
      [81, 46 + lift * 0.62],
      [75, 47 + lift * 0.34],
      [86, 47 + lift * 0.3],
      [72, 52, 48, 54],
    ],
    wing,
  )
  // A hooked beak, a warm rim along the back and a lit eye.
  feathers([[21, 36], [12, 37, 5, 46], [14, 45, 23, 46]], "#d99a4e")
  feathers([[21, 42], [14, 43, 5, 46], [14, 47, 23, 46]], "#8f5b32")
  g.strokeStyle = "#ff9a5c"
  g.lineWidth = 1.6
  g.beginPath()
  g.moveTo(24, 34)
  g.quadraticCurveTo(33, 28, 45, 32)
  g.quadraticCurveTo(64, 34, 80, 45)
  g.stroke()
  g.fillStyle = "#ff3b2f"
  g.beginPath()
  g.arc(29, 39, 3.4, 0, 7)
  g.fill()
  g.fillStyle = "#ffe9a8"
  g.beginPath()
  g.arc(28.4, 38.4, 1.5, 0, 7)
  g.fill()
}
g.clearRect(CROWS.x, CROWS.y, CROWS.w * 3, CROWS.h)
for (const [i, lift] of [-38, -6, 34].entries()) {
  g.save()
  g.beginPath()
  g.rect(CROWS.x + i * CROWS.w, CROWS.y, CROWS.w, CROWS.h)
  g.clip()
  g.translate(CROWS.x + i * CROWS.w, CROWS.y)
  crow(lift)
  g.restore()
}

console.log(stampLetters(g, GlobalFonts, { x: 664, y: 0, w: 20, h: 27, columns: 18 }))
writeFileSync(path, canvas.toBuffer("image/png"))
