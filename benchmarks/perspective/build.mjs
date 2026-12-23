// Build three offline pages with one Blood cartridge. Only the middle build uses a depth buffer.
// Usage: node benchmarks/perspective/build.mjs [output-directory]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildGame, readProject } from "../../tools/export/project.mjs"
import { web } from "../../tools/export/web.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const destination = resolve(process.argv[2] ?? join(root, ".rend/perspective"))
process.chdir(root)
mkdirSync(destination, { recursive: true })
const bundle = mkdtempSync(join(tmpdir(), "rend-depth-"))
const run = (command, args, { env } = {}) => execFileSync(command, args, { env: { ...process.env, ...env } })
try {
  const game = buildGame(readProject("sunskip"), bundle, run)
  const page = join(destination, "Sunskip.html")
  const proof = join(destination, "Sunskip-Depth.html")
  function build(file, entry) {
    web(game, 1, file, run, entry)
    const bytes = readFileSync(file)
    // Match the export receipt even when Node and Python have different deflate implementations.
    const { compressedBytes } = JSON.parse(run("python3", ["tools/export/measure.py", "web", file]))
    console.log(`${file}   ${bytes.length} bytes, ${compressedBytes} gzip`)
    return bytes
  }
  const before = build(join(bundle, "before.html"))
  const depth = build(proof, "benchmarks/perspective/boot.mjs")
  assert(!before.equals(depth), "the perspective entry must produce a different player")
  assert(before.equals(build(page)), "removing the perspective scene changed the 2D download")
} finally {
  rmSync(bundle, { recursive: true, force: true })
}
