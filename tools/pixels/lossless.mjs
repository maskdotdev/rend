// Pages of artwork as each player reads them. html_pages.blood converts them and keeps the results in .rend/pages.
// The original PNG stays in the native package.
import { convertPage } from "../export/resolver.mjs"
import { atlasPages } from "../../platform/web/quads.mjs"

/** The smaller of a PNG and its lossless WebP, which counts only when it gives back the same colors. */
export const smaller = png => convertPage(png, "smaller")
export const fontPage = bytes => convertPage(bytes, "mask")
/** A page for a player with machine code. It travels independently of the artwork that always stays in memory. */
export const nativeEncoder = mask => bytes => convertPage(bytes, mask ? "native-mask" : "native")
/** A page in blocks for the graphics card. See bake.blood for the formats and layouts. */
export const gpuEncoder = (format, layout) => bytes => convertPage(bytes, "gpu", String(format), String(layout & 7), ...(layout & 8 ? ["early"] : []))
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

// An unpacked block of artwork: what comes before the atlas, its pages, what follows and the sizes at the end.
export function openAtlas(art) {
  const info = Buffer.from(art.subarray(-44)), size = at => info.readUInt32LE(at), from = size(4) + size(12) + size(16), to = from + size(20)
  return { info, before: art.subarray(0, from), pages: atlasPages(art.subarray(from, to)).map(page => Buffer.from(page)), after: art.subarray(to, to + size(24)) }
}
