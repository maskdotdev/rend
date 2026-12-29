// Native games link the decoder into the same Blood library. Hosts with
// no machine-code target get the same decoder in a private Wasm instance.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const kernels = ["packet_vp_kernel", "packet_vp_tables", "packet_levels", "packet_rows"]
export const inflateFile = "platform/stream/src/inflate.blood"
export const streamFiles = ["platform/stream/src/decode.blood", inflateFile, ...kernels.map(k => "tools/export/projects/src/" + k + ".blood")]
export const restoreFile = "platform/stream/src/unbake.blood"
export const blockFile = "tools/export/projects/src/blocks.blood"
export const uploadFile = "platform/stream/src/upload.blood"
export const policyFile = "platform/stream/src/residency.blood"
export const detailFile = "platform/stream/src/detail.blood"

export function streamSources(blocks = false, baked = false, adaptive = false) {
  const files = new Map()
  for (const source of [...streamFiles, ...(adaptive ? [policyFile, detailFile] : []), ...(blocks ? [blockFile] : []), ...(baked ? [restoreFile] : [])]) {
    const text = readFileSync(join(root, source), "utf8").replace(/^namespace projects/, "namespace image_stream")
    const load = "if codec == 17 || codec == 19 { return baked_strip(data,mut out,w,h,index,codec) }"
    files.set("src/" + source.split("/").at(-1), text.replace("// @BAKED@", baked ? load : ""))
  }
  return files
}
