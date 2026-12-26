// Prepares the workspace where ./rend test GAME runs, and prints its path. The launcher holds the build
// lock. The compiler's own .blood folder stays between runs, for cached verdicts, --last and --failed.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { readProject } from "../export/project.mjs"
import { sources, workspace, writeFiles } from "./sources.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), lock = join(root, "package.lock")
try {
  const project = readProject(process.argv[2]), { name, renderer } = project
  if (renderer !== "pixels" && renderer !== "draw") throw Error(`${name} has no private test workspace. Try ./rend blood test examples/${name}`)
  const { packages, files } = sources(project, true), stage = join(root, ".rend/tests", name)
  files.set("workspace.blood", workspace(packages.map(({ home }) => home)))
  if (existsSync(lock)) files.set("package.lock", readFileSync(lock, "utf8"))
  mkdirSync(stage, { recursive: true })
  if (realpathSync(stage) !== join(realpathSync(root), ".rend/tests", name)) {
    throw Error("The game's test workspace must be a private directory without symlinks")
  }
  for (const old of readdirSync(stage)) if (old !== ".blood") rmSync(join(stage, old), { recursive: true })
  writeFiles(stage, files)
  console.log(stage)
} catch (error) {
  console.error("rend: " + error.message)
  process.exitCode = 1
}
