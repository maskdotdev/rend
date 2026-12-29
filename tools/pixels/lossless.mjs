// Pages of artwork as each player reads them. html_pages.blood converts them and keeps the results in .rend/pages.
// The original PNG stays in the native package.
import { convertPage, webColors } from "../export/resolver.mjs"
import { atlasPages } from "../../platform/web/quads.mjs"
import { decodePng } from "../lib/png.mjs"

/** The smaller of a PNG and its lossless WebP, which counts only when it gives back the same colors. */
export const smaller = png => convertPage(png, "smaller")
export const fontPage = bytes => convertPage(bytes, "mask")
/** A page for a player with machine code. It travels independently of the artwork that always stays in memory. */
export const nativeEncoder = mask => bytes => convertPage(bytes, mask ? "native-mask" : "native")
/** A page in blocks for the graphics card. See bake.blood for the formats and layouts. */
export const gpuEncoder = (format, layout) => bytes => convertPage(bytes, "gpu", String(format), String(layout & 7), ...(layout & 8 ? ["early"] : []))
/** A baked page for a browser, or the source where it opens that directly. */
export const webGpuPage = (source, mode, early = false) =>
  convertPage(source, "web", ...(mode === "smaller" ? ["small"] : []), ...(early ? ["early"] : []))
/** The packed artwork of a game for quads, with every page as small as it gets. */
export const lighter = packed => convertPage(packed, "package")

// Only pages with a whole number of blocks at every level get a companion.
// Leave the packet and the simulation's copy of it alone.
export function gpuAtlases(art, format) {
  const { info, pages } = openAtlas(art)
  const encode = gpuEncoder(format, info.readUInt32LE(28) ? 2 : 0)
  return pages.map(page => {
    const data = encode(page)
    return data.toString("ascii", 0, 4) === "RGT1" ? data : null
  })
}

function colors(page) {
  if (page[0] === 82) {
    try {
      const pixels = webColors(page)
      return { width: pixels.readUInt32LE(0), height: pixels.readUInt32LE(4), rgba: pixels.subarray(8) }
    } catch { return {} }
  }
  const { width, height, data } = decodePng(page, "An atlas page"), channels = data.length / width / height
  if (channels !== 4 && channels !== 3) return {}
  const rgba = Buffer.alloc(width * height * 4, 255)
  for (let from = 0, to = 0; to < rgba.length; from += channels, to += 4) {
    rgba[to] = data[from]; rgba[to + 1] = data[from + 1]; rgba[to + 2] = data[from + 2]
    if (channels === 4) rgba[to + 3] = data[from + 3]
  }
  return { width, height, rgba }
}
// Colors count as the card gets them, multiplied by their alpha.
function same(a, b) {
  if (!a.rgba || a.width !== b.width || a.height !== b.height || a.rgba.length !== b.rgba?.length) return false
  const card = (list, i, k) => Math.round(list[i + k] * list[i + 3] / 255)
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (a.rgba[i + 3] !== b.rgba[i + 3]) return false
    for (let k = 0; k < 3; k++) if (a.rgba[i + k] !== b.rgba[i + k] && card(a.rgba, i, k) !== card(b.rgba, i, k)) return false
  }
  return true
}

// An unpacked block of artwork: what comes before the atlas, its pages, what follows and the sizes at the end.
export function openAtlas(art) {
  const info = Buffer.from(art.subarray(-44)), size = at => info.readUInt32LE(at), from = size(4) + size(12) + size(16), to = from + size(20)
  return { info, before: art.subarray(0, from), pages: atlasPages(art.subarray(from, to)).map(page => Buffer.from(page)), after: art.subarray(to, to + size(24)) }
}
/** Whether two unpacked blocks show the same, however their pages are written. */
export function alike(one, two) {
  if (one.equals(two)) return true
  const [a, b] = [openAtlas(one), openAtlas(two)]
  for (const { info } of [a, b]) info.writeUInt32LE(0, 20)
  return a.info.equals(b.info) && a.before.equals(b.before) && a.after.equals(b.after) && a.pages.length === b.pages.length &&
    a.pages.every((page, i) => page.equals(b.pages[i]) || same(colors(page), colors(b.pages[i])))
}
