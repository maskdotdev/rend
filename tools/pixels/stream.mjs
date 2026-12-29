// Native games link the decoder into the same Blood library. Hosts with
// no machine-code target get the same decoder in a private Wasm instance.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const kernels = ["packet_vp_kernel", "packet_vp_tables", "packet_levels", "packet_rows"]
export const inflateFile = "platform/stream/src/inflate.blood"
export const streamFiles = ["platform/stream/src/decode.blood", inflateFile, ...kernels.map(k => "tools/export/projects/src/" + k + ".blood")]
export const streamBridge = `
@export("rend_unstrip")
pub fn rend_unstrip(data: [u8], mut state: [u8], mut out: [u32], w: u32, h: u32, row: u32, codec: u32) -> u32 {
    image_stream.unpack(data,mut state,mut out,w,h,row,codec)
}
`

export const restoreFile = "platform/stream/src/unbake.blood"
export const blockFile = "tools/export/projects/src/blocks.blood"
export const blockBridge = `
@export("rend_blocks")
pub fn rend_blocks(mut pixels: [u32], w: u32, h: u32, y: u32, format: u32) -> u32 {
    image_stream.blocks(mut pixels,w,h,y,format)
}
`

const clearsFile = "platform/stream/src/clears.blood"
const openingFile = "platform/stream/src/opening.blood"
export const uploadFile = "platform/stream/src/upload.blood"
export const policyFile = "platform/stream/src/residency.blood"
export const detailFile = "platform/stream/src/detail.blood"

// Stage complete files under image_stream. Private helper names must
// never become declarations in a game's namespace. The native decoder
// already includes the planner and the refinement encoder.
export function presenterFiles(target) {
  if (target === "portable") return [clearsFile]
  if (target === "web") return [clearsFile, uploadFile, openingFile, policyFile]
  return [clearsFile, uploadFile]
}

const openingBridge = `
@export("rend_opening")
pub fn rend_opening(words: [u32], mut plan: [u32], w: u32, h: u32) -> u32 {
    image_stream.opening(words,mut plan,w,h)
}
`
const scheduleBridge = `
@export("rend_upload")
pub fn rend_upload(state: u32, bytes: u32, busy: u32, gap: u32, blocks: u32) -> u32 {
    image_stream.upload(state,bytes,busy,gap,blocks)
}

@export("rend_detail_wait")
pub fn rend_detail_wait(pending: u32, frames: u32) -> u32 { image_stream.detail_wait(pending,frames) }

@export("rend_residency")
pub fn rend_residency(mut plan: [u32]) -> u32 { image_stream.residency(mut plan) }
`
const webBridge = `
@export("rend_take_waiting")
pub fn rend_take_waiting(elapsed: f64, mut p: [u32]) -> u32 {
    rend.pacing.take_waiting(elapsed,mut p)
}

@export("rend_link_wait")
pub fn rend_link_wait(polls: u32, query: u32) -> u32 { image_stream.link_wait(polls,query) }

@export("rend_black_page")
pub fn rend_black_page(file: [u8]) -> u32 { image_stream.black_page(file) }
`
const detailBridge = `
@export("rend_detail")
pub fn rend_detail(mut pixels: [u32], w: u32, h: u32, row: u32, format: u32, base: u32) -> u32 {
    image_stream.detail(mut pixels,w,h,row,format,base)
}
`

export function presenterBridge(target) {
  if (target === "portable") return openingBridge
  return openingBridge + scheduleBridge + (target === "web" ? webBridge : detailBridge)
}

export function streamSources(blocks = false, baked = false, adaptive = false) {
  const files = new Map()
  for (const source of [...streamFiles, ...(adaptive ? [policyFile, detailFile] : []), ...(blocks ? [blockFile] : []), ...(baked ? [restoreFile] : [])]) {
    const text = readFileSync(join(root, source), "utf8").replace(/^namespace projects/, "namespace image_stream")
    const load = "if codec == 17 || codec == 19 { return baked_strip(data,mut out,w,h,index,codec) }"
    files.set("src/" + source.split("/").at(-1), text.replace("// @BAKED@", baked ? load : ""))
  }
  return files
}
