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

export const clearsFile = "platform/stream/src/clears.blood"
export const openingFile = "platform/stream/src/opening.blood"
export function openingSource(web) {
  const plan = readFileSync(join(root, clearsFile), "utf8").replace("namespace image_stream", "")
    .replace("pub fn opening(", '@export("rend_opening")\npub fn rend_opening(')
  if (!web) return plan
  return plan + readFileSync(join(root, openingFile), "utf8").replace("namespace image_stream", "")
    .replace("pub fn link_wait(", '@export("rend_link_wait")\npub fn rend_link_wait(')
    .replace("pub fn black_page(", '@export("rend_black_page")\npub fn rend_black_page(')
}

export const uploadFile = "platform/stream/src/upload.blood"
// Compile this scalar function directly into the presenter-facing module.
// It has no pointers into the world or the decoder's private memory.
export function uploadSource() {
  return readFileSync(join(root, uploadFile), "utf8").replace("namespace image_stream", "")
    .replace("pub fn detail_wait(", '@export("rend_detail_wait")\npub fn rend_detail_wait(')
    .replace("pub fn upload(", '@export("rend_upload")\npub fn rend_upload(')
}

export const policyFile = "platform/stream/src/residency.blood"
export const policyBridge = `
@export("rend_residency")
pub fn rend_residency(mut plan: [u32]) -> u32 { image_stream.residency(mut plan) }

@export("rend_detail")
pub fn rend_detail(mut pixels: [u32], w: u32, h: u32, row: u32, format: u32, base: u32) -> u32 {
    image_stream.detail(mut pixels,w,h,row,format,base)
}
`

export function streamSources(blocks = false, baked = false, adaptive = false) {
  const files = new Map()
  for (const source of [...streamFiles, ...(adaptive ? [policyFile] : []), ...(blocks ? [blockFile] : []), ...(baked ? [restoreFile] : [])]) {
    const text = readFileSync(join(root, source), "utf8").replace(/^namespace projects/, "namespace image_stream")
    const load = "if codec == 17 || codec == 19 { return baked_strip(data,mut out,w,h,index,codec) }"
    files.set("src/" + source.split("/").at(-1), text.replace("// @BAKED@", baked ? load : ""))
  }
  return files
}
