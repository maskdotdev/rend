// Optional release compressor. Never runs when opening a preview or saving HTML.
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { root } from "./build.mjs"

export function compress(page) {
  const local = join(root, ".rend/deps/legions-zip", process.platform === "win32" ? "Scripts/python.exe" : "bin/python3")
  const python = process.env.REND_PYTHON || (existsSync(local) ? local : "python3")
  const result = spawnSync(python, [join(root, "tools/siege/compact.py")],
    { input: page, maxBuffer: 1536 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || "The ZIP builder stopped")
  if (!result.stdout.length || result.stdout.length >= 1024 ** 2) throw new Error("Invalid Emberfall ZIP size")
  return result.stdout
}
