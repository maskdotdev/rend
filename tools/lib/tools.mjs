// Asks the launcher which outside tools a build would use. It stops with one line when one is missing or too old.
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const found = new Map()

/** Paths or names for "native", "wasm", "wasm-ld" or "bun". Call it only when something must be built. */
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
