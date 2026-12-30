import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { compile } from "../tools/pixels/build.mjs"
import { readGame } from "../tools/export/project.mjs"
import { sources, workspace, writeFiles } from "../tools/pixels/sources.mjs"
const home = process.argv[2]
const project = { ...readGame(process.argv[4]), home }
try {
  await compile(project, home, "web", true, home)
} catch (error) {
  // The session's hook discovery can reject an incomplete program before
  // building it. Ask the compiler for the failing line in that case too.
  const { files, packages } = sources(project)
  files.set("workspace.blood", workspace(packages.map((p) => p.home)))
  const cwd = join(home, "diagnostics")
  writeFiles(cwd, files)
  const blood = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
  try {
    execFileSync(blood, ["check", "--db", ".blood", "--all-errors"], { cwd, stdio: ["ignore", "inherit", "inherit"] })
  } catch {
    process.exit(1)
  }
  console.error(error.message)
  process.exitCode = 1
}
