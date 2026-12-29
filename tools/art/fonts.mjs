// Bridge for generators that already have a painted surface in memory.
// Only the replaced rectangle crosses the process boundary.
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { runArtBinary } from "../export/resolver.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
let binary
export function font(mode, options) {
  binary ??= execFileSync(join(root, "rend"), ["font-path"], { encoding: "utf8" }).trim()
  return runArtBinary(binary, [root, mode, "-", JSON.stringify(options)], Buffer.alloc(0), 128 << 20)
}

export function stamp(mode, surface, options) {
  const bytes = font(mode, options)
  const [x, y, w, h, used, count, texels, length] = Array.from({ length: 8 }, (_, i) => bytes.readUInt32LE(4 * i))
  const source = bytes.toString("utf8", 32, 32 + length)
  const data = bytes.subarray(32 + length)
  if (data.length !== 4 * w * h) throw Error("Incomplete font rectangle")
  let image = surface.canvas ?? surface
  if (mode === "latin") {
    const width = Math.max(image.width, Math.ceil((x + w) / 8) * 8)
    const height = Math.max(image.height, Math.ceil((y + h) / 8) * 8)
    image = { width, height, data: Buffer.alloc(width * height * 4) }
    for (let j = 0; j < surface.height; j++)
      image.data.set(surface.data.subarray(j * surface.width * 4, (j + 1) * surface.width * 4), j * width * 4)
  }
  if (x + w > image.width || y + h > image.height) throw Error("The letters do not fit in the atlas.")
  if (surface.canvas) {
    const patch = surface.createImageData(w, h)
    patch.data.set(data)
    surface.putImageData(patch, x, y)
  } else {
    for (let j = 0; j < h; j++)
      image.data.set(data.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * image.width + x) * 4)
  }
  return { image, source, used, count, texels }
}

export function command(mode) {
  execFileSync(join(root, "rend"), ["font", mode, ...process.argv.slice(2)], { stdio: "inherit" })
}
