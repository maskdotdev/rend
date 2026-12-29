// Only the browser download uses lossless WebP. The original PNG stays in
// the native package. Blood verifies the smaller page before returning it.
import { webColors, webPage, webMask, nativePage, bakeGpu } from "../export/resolver.mjs"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { inflateSync } from "node:zlib"
import { atlasPages, backgroundPages } from "../../platform/web/quads.mjs"
import { dense } from "../lib/embed.mjs"
import { decodePng } from "../lib/png.mjs"
import { packAtlas } from "./packet-art.mjs"

// Both the built game and the per-page cache must change with the codec.
export const encoder = () => {
  const digest = createHash("sha256")
  for (const name of ["packet_bytes", "packet_webp", "packet_vp", "packet_vp_kernel", "packet_rows", "packet_vp_tables", "packet_page", "packet_empty", "texture"]) {
    digest.update(readFileSync(new URL(`../export/projects/src/${name}.blood`, import.meta.url)))
  }
  return digest.digest("hex")
}
const kept = fileURLToPath(new URL("../../.rend/pages", import.meta.url))
/** As `smaller`, but every page is encoded once and not again with each change of the code. */
function once(png, convert = smaller, key = encoder()) {
  const file = join(kept, createHash("sha256").update(key).update(png).digest("hex").slice(0, 32))
  if (existsSync(file)) {
    const saved = readFileSync(file), data = saved.subarray(32)
    if (data.length && saved.subarray(0, 32).equals(createHash("sha256").update(data).digest())) return data
  }
  const page = convert(png)
  mkdirSync(kept, { recursive: true })
  writeFileSync(file + "." + process.pid, Buffer.concat([createHash("sha256").update(page).digest(), page]))
  renameSync(file + "." + process.pid, file)
  return page
}

// A font conversion shares the verified cache, never its color key.
export const maskEncoder = () => createHash("sha256").update(encoder())
  .update(readFileSync(new URL("../export/projects/src/packet_mask.blood", import.meta.url))).digest("hex")
export const fontPage = (bytes, key = maskEncoder()) => once(bytes, webMask, key)

// A native page travels independently of the always-resident packet.
export function nativeEncoder(mask) {
  const key = createHash("sha256").update(encoder()).update(mask ? "native-mask" : "native-page")
  for (const name of ["packet_levels", "packet_stream", "packet_filter", "packet_recipe"]) {
    key.update(readFileSync(new URL(`../export/projects/src/${name}.blood`, import.meta.url)))
  }
  const revision = key.digest("hex")
  return bytes => once(bytes, input => nativePage(input, mask), revision)
}

// Baked bytes and original pages have independent cache identities.
// A fallback page is never a substitute for a new encoder revision.
export function bakeKey() {
  const hash = createHash("sha256").update(encoder())
  for (const name of ["bake", "blocks", "packet_stream", "packet_levels", "packet_filter", "packet_recipe"]) {
    hash.update(readFileSync(new URL(`../export/projects/src/${name}.blood`, import.meta.url)))
  }
  return hash.digest("hex")
}

export function gpuEncoder(format, layout) {
  const key = bakeKey() + ":" + format + ":" + layout
  return bytes => once(bytes, input => bakeGpu(input, format, layout), key)
}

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

/** The smaller of a PNG and its lossless WebP, which counts only when it gives back the same colors. */
export function smaller(png) {
  return webPage(png)
}

// An unpacked block of artwork: what comes before the atlas, its pages, what follows and the sizes at the end.
export function openAtlas(art) {
  const info = Buffer.from(art.subarray(-44)), size = at => info.readUInt32LE(at), from = size(4) + size(12) + size(16), to = from + size(20)
  return { info, before: art.subarray(0, from), pages: atlasPages(art.subarray(from, to)).map(page => Buffer.from(page)), after: art.subarray(to, to + size(24)) }
}
/** The packed artwork of a game for quads, with every page as small as it gets. */
export function lighter(packed, squeeze = dense) {
  const { info, before, pages, after } = openAtlas(inflateSync(packed.subarray(4)))
  const optimized = pages.map(page => once(page))
  const atlas = packAtlas(optimized), size = Buffer.alloc(4)
  info.writeUInt32LE(atlas.length, 20)
  const bytes = Buffer.concat([before, atlas, after]), block = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), info])
  size.writeUInt32LE(block.length)
  const result = Buffer.concat([size, squeeze(block)])
  return result.length < packed.length ? result : packed
}
/** Whether two unpacked blocks show the same, however their pages are written. */
export function alike(one, two) {
  if (one.equals(two)) return true
  const [a, b] = [openAtlas(one), openAtlas(two)]
  for (const { info } of [a, b]) info.fill(0, 20, 28) // the sizes of the atlas and the background
  const show = (ours, theirs) => ours.length === theirs.length &&
    ours.every((page, i) => page.equals(theirs[i]) || same(colors(page), colors(theirs[i])))
  return a.info.equals(b.info) && a.before.equals(b.before) && show(a.pages, b.pages) &&
    (a.after.equals(b.after) || a.after.length > 3 && b.after.length > 3 && show(backgroundPages(a.after), backgroundPages(b.after)))
}

// A browser can still open unaligned PNG and WebP directly.
export function webGpuPage(source, mode, early = false) {
  const result = gpuEncoder(1, (early ? 8 : 0) + (mode === "smaller" ? 4 : 1))(source)
  if (early && result.toString("ascii", 0, 4) === "RMP1") return result
  return result.toString("ascii", 0, 4) === "RPI2" && result.readUInt32LE(12) === 17 ? result : source
}
