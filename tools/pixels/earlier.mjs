// Retained WebAssembly builds for pictures and shared browser runs.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { out } from "./build.mjs"

export const NAME = 12 // letters of a build's name that reports show

// ---- Builds of the rules ----

const folder = project => join(out(project), "web")

/** Developer builds of this game that are still here and start with `rules`, newest first. Only they can say how a run ended. */
function builds(project, rules = "") {
  if (!existsSync(folder(project))) return []
  return readdirSync(folder(project)).filter(name => /^[0-9a-f]{24}$/.test(name) && name.startsWith(rules)).map(name => join(folder(project), name))
    .filter(dir => (!project.typed || existsSync(join(dir, "game.h"))) && existsSync(join(dir, "game.wasm")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .filter(dir => readFileSync(join(dir, "game.wasm")).includes("rend_outcome"))
}

/** The folder of the build with these rules. */
export function earlier(project, rules) {
  const found = builds(project, rules)
  if (found.length === 1) return found[0]
  const workers = join(out(project), "../../workers", project.name)
  const all = found.length ? found : builds(project), native = existsSync(workers) && readdirSync(workers).some(name => name.startsWith(rules))
  throw Error(found.length ? `Several builds of ${project.name} match rules '${rules}'. Write more of the name`
    : `No build of ${project.name} here matches rules '${rules}'. ` + (native ? "That is a worker of ./rend playtest, which has its own names. " : "") +
      (all.length ? `These are left, newest first: ${all.slice(0, 8).map(dir => basename(dir).slice(0, NAME)).join(", ")}`
        : "None is left. Check out the older rules and inspect the recording there"))
}
