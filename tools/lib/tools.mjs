// Asks the launcher which outside tools a build would use. It stops with one line when one is missing or too old.
import { execFileSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const found = new Map()

/** Where a stage keeps the cache of the pinned compiler, like BLOOD_CACHE in tools/kiln/host/src/processes.blood. */
export const bloodCache = ".blood/" + readFileSync(root + "rend", "utf8").match(/^blood_version=(\S+)$/m)[1]

/** The launcher checked the pinned version. Also notice local rebuilds in place, without reading the
 *  whole executable on every command. A baseline independently hashes the compiler and builds afresh. */
export function compilerStamp(path) {
  const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true })
  return [path, dev, ino, size, mtimeNs, ctimeNs].join("\0")
}

/** Paths or names for "native", "wasm" or "wasm-ld". Call it only when something must be built. */
export function tools(kind, env = process.env) {
  const key = JSON.stringify([kind, env.PATH, env.BLOOD_CC, env.BLOOD_WASM_LD])
  if (!found.has(key)) {
    try {
      found.set(key, execFileSync("./rend", ["tools", kind], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
        .trim().split("\n"))
    } catch (error) {
      throw Error(error.stderr?.trim().replace(/^rend: /, "") || error.message, { cause: error })
    }
  }
  return found.get(key)
}
