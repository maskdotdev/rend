// The canvas host supplies straight RGBA. Blood owns the histogram, color
// fitting, row indices and the entire indexed PNG.
import { paletteImage } from "../export/resolver.mjs"

export function palettePng(data, width, height) {
  const input = Buffer.allocUnsafe(8 + data.byteLength)
  input.writeUInt32LE(width)
  input.writeUInt32LE(height, 4)
  input.set(data, 8)
  return paletteImage(input)
}
