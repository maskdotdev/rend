// Build an ICNS directly from the game's lantern sprite. No icon utility
// or intermediate source images are part of the installed app.
import { createRequire } from "node:module"
import { join } from "node:path"
import { assets } from "../../examples/riftfall/layout.mjs"

const require = createRequire(new URL("../../examples/fractara/package.json", import.meta.url))
const { createCanvas, loadImage } = require("@napi-rs/canvas")

function chunk(type, bytes) {
  const head = Buffer.alloc(8)
  head.write(type)
  head.writeUInt32BE(8 + bytes.length, 4)
  return Buffer.concat([head, bytes])
}

export async function lantern() {
  const sheet = await loadImage(join(assets, "symbols.webp"))
  const icons = []
  // 128px is already over twice the source resolution of the lantern.
  for (const [type, size] of [["icp4", 16], ["icp5", 32], ["icp6", 64], ["ic07", 128]]) {
    const tile = createCanvas(size, size), c = tile.getContext("2d")
    c.scale(size / 100, size / 100)
    const sky = c.createRadialGradient(50, 50, 0, 50, 50, 54)
    sky.addColorStop(0, "#27676d")
    sky.addColorStop(.68, "#0b1d31")
    sky.addColorStop(1, "#060917")
    c.fillStyle = sky
    c.beginPath()
    c.roundRect(5, 5, 90, 90, 21)
    c.fill()
    c.lineWidth = 1.2
    c.strokeStyle = "#d1a660"
    c.stroke()
    c.imageSmoothingQuality = "high"
    c.drawImage(sheet, 112, 0, 56, 56, 6, 6, 88, 88)
    icons.push(chunk(type, tile.toBuffer("image/png")))
  }
  return chunk("icns", Buffer.concat(icons))
}
