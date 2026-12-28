// Native tools and JS hosts resolve exactly the same settings. Keep only the executable
// path for this process. Previews must see edits to manifests and assets on the next read.
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url)).slice(0, -1)
let binary

function run(file, args, input) {
  const { error, status, signal, stdout, stderr } = spawnSync(file, args, { encoding: "utf8", input, maxBuffer: 32 << 20 })
  if (error) throw error
  if (status !== 0) throw Error(stderr.trimEnd().replace(/^rend: /, "") || `Project resolver failed (${signal ?? status})`)
  return stdout
}

export function projects(op, args = [], settings) {
  binary ??= run(join(root, "rend"), ["projects-path"]).trimEnd()
  return JSON.parse(run(binary, [root, process.cwd(), op, ...args], JSON.stringify(settings)))
}
