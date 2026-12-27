// The pages of an atlas as they travel to a browser. A lossless WebP of one takes about a third less than its PNG, and every
// browser with WebGL 2 reads both. The packed artwork of a game keeps the PNG for the other players and the tools. Without
// FFmpeg on the computer that builds the page the PNG travels.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { atlasPages } from "../../platform/web/quads.mjs"
import { decodePng } from "../lib/png.mjs"
import { packAtlas } from "./packet-art.mjs"

const ffmpeg = (args, input) => {
  const { status, stdout } = spawnSync("ffmpeg", ["-v", "error", "-nostdin", "-threads", "1", ...args], { input, maxBuffer: 1 << 28 })
  return status === 0 ? stdout : null
}
let version
/** Which encoder is here, for the name of what was built with it, or nothing. */
export const encoder = () => version ??= ffmpeg(["-encoders"])?.includes(" libwebp ") ? ffmpeg(["-version"]).toString().split("\n")[0] : ""

const FORM = 1 // goes up when the same picture is written in another way
const kept = fileURLToPath(new URL("../../.rend/pages", import.meta.url))
/** As `smaller`, but every page is encoded once and not again with each change of the code. */
function once(png) {
  const file = join(kept, createHash("sha256").update(encoder() + FORM).update(png).digest("hex").slice(0, 32))
  if (existsSync(file)) return readFileSync(file)
  const page = smaller(png)
  mkdirSync(kept, { recursive: true })
  writeFileSync(file + "." + process.pid, page)
  renameSync(file + "." + process.pid, file)
  return page
}

const raw = ["-f", "rawvideo", "-pix_fmt", "bgra"]
/** The size and the colors of a page, a PNG or a lossless WebP, as BGRA. */
function colors(page) {
  if (page[0] === 82) {
    if (!encoder()) throw Error("Install FFmpeg with libwebp to compare this artwork, which holds WebP pages")
    // A browser believes the sizes in the header, which FFmpeg does not even read.
    const long = page.readUInt32LE(16)
    if (page.toString("latin1", 8, 16) !== "WEBPVP8L" || page.readUInt32LE(4) !== page.length - 8 || page.length !== 20 + long + long % 2) return {}
    const bits = page.readUInt32LE(21)
    return { width: (bits & 16383) + 1, height: (bits >> 14 & 16383) + 1, bgra: ffmpeg(["-f", "webp_pipe", "-i", "-", ...raw, "-"], page) }
  }
  const { width, height, data } = decodePng(page, "An atlas page"), channels = data.length / width / height
  if (channels !== 4 && channels !== 3) return {}
  const bgra = Buffer.alloc(width * height * 4, 255)
  for (let from = 0, to = 0; to < bgra.length; from += channels, to += 4) {
    bgra[to] = data[from + 2]; bgra[to + 1] = data[from + 1]; bgra[to + 2] = data[from]
    if (channels === 4) bgra[to + 3] = data[from + 3]
  }
  return { width, height, bgra }
}
// Colors count as the card gets them, multiplied by their alpha.
function same(a, b) {
  if (!a.bgra || a.width !== b.width || a.height !== b.height || a.bgra.length !== b.bgra?.length) return false
  const card = (list, i, k) => Math.round(list[i + k] * list[i + 3] / 255)
  for (let i = 0; i < a.bgra.length; i += 4) {
    if (a.bgra[i + 3] !== b.bgra[i + 3]) return false
    for (let k = 0; k < 3; k++) if (a.bgra[i + k] !== b.bgra[i + k] && card(a.bgra, i, k) !== card(b.bgra, i, k)) return false
  }
  return true
}

/** The smaller of a PNG and its lossless WebP, which counts only when it gives back the same colors. */
export function smaller(png) {
  const page = colors(png)
  if (!page.bgra) return png
  let webp = ffmpeg([...raw, "-s", `${page.width}x${page.height}`, "-i", "-", "-c:v", "libwebp", "-lossless", "1", "-compression_level", "6", "-quality", "100", "-pix_fmt", "bgra", "-f", "webp", "-"], page.bgra)
  if (webp?.toString("latin1", 8, 16) !== "WEBPVP8L") return png
  // FFmpeg cannot go back in a pipe to write how long it got, so a long page has that at its end. It ends with its picture.
  const long = webp.readUInt32LE(16)
  webp = webp.subarray(0, 20 + long + long % 2)
  webp.writeUInt32LE(webp.length - 8, 4)
  return webp.length < png.length && same(page, colors(webp)) ? webp : png
}

// An unpacked block of artwork: what comes before the atlas, its pages, what follows and the sizes at the end.
function open(art) {
  const info = Buffer.from(art.subarray(-44)), size = at => info.readUInt32LE(at), from = size(4) + size(12) + size(16), to = from + size(20)
  return { info, before: art.subarray(0, from), pages: atlasPages(art.subarray(from, to)).map(page => Buffer.from(page)), after: art.subarray(to, to + size(24)) }
}
/** The packed artwork of a game for quads, with every page as small as it gets. */
export function lighter(packed) {
  if (!encoder()) return packed
  const { info, before, pages, after } = open(inflateSync(packed.subarray(4))), atlas = packAtlas(pages.map(once)), size = Buffer.alloc(4)
  info.writeUInt32LE(atlas.length, 20)
  const bytes = Buffer.concat([before, atlas, after]), block = Buffer.concat([bytes, Buffer.alloc(-bytes.length & 3), info])
  size.writeUInt32LE(block.length)
  return Buffer.concat([size, deflateSync(block, { level: 9 })])
}
/** Whether two unpacked blocks show the same, however their pages are written. */
export function alike(one, two) {
  if (one.equals(two)) return true
  const [a, b] = [open(one), open(two)]
  for (const { info } of [a, b]) info.writeUInt32LE(0, 20)
  return a.info.equals(b.info) && a.before.equals(b.before) && a.after.equals(b.after) && a.pages.length === b.pages.length &&
    a.pages.every((page, i) => page.equals(b.pages[i]) || same(colors(page), colors(b.pages[i])))
}
