// Finds the Blood code a game is built from. The players and the campaign worker compile exactly
// these files, and hash them to name their output. The game is found by its folder, which can be outside this
// repository. Its dependencies are members of workspace.blood, or folders given with .Path.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { projects } from "../export/resolver.mjs"

export const workspace = homes => `Workspace { members: ${JSON.stringify(homes)} }\n`

/** The game, the packages it needs, and every file of theirs that a build reads, as stage.blood in tools/export/projects/src
 *  stages them. A package has its folder in `home`, and in `at` the one it gets in a build's workspace. They only differ for a
 *  game outside this repository, which is built in games/NAME. The files go by that second path, and so does `edits`, the text
 *  to build in place of some of them. */
export function sources({ patch, edits, ...project }, mode = "game") {
  const found = projects("staged", [mode], { ...project, ...(edits && { edits: Object.fromEntries(edits) }) })
  return { ...found, files: new Map(found.files) }
}

export function writeFiles(dir, files) {
  for (const [name, text] of files) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}

/** Makes `dir` hold these sources and no others. A file that already matches is left alone, and so is the
 *  compiler's own .blood folder, so building there again only repeats the work an edit touched. */
export function syncFiles(dir, files) {
  mkdirSync(dir, { recursive: true })
  for (const top of readdirSync(dir, { withFileTypes: true })) {
    if (top.name === ".blood") continue
    const paths = top.isDirectory() ? readdirSync(join(dir, top.name), { recursive: true }).map(path => join(top.name, path)) : [top.name]
    for (const path of paths) if (path.endsWith(".blood") && !files.has(path)) rmSync(join(dir, path))
  }
  writeFiles(dir, new Map([...files].filter(([name, text]) => {
    try { return readFileSync(join(dir, name), "utf8") !== text }
    catch (error) { if (error.code === "ENOENT") return true; throw error }
  })))
}
