// node site/compile.mjs HOME preview|web|macos [GAME]. HOME holds the package of one game, Quiver unless it is named.
// The local server supplies two Blood files under fixed names, with the
// checked-in zero-capability manifest. Preview executes only Wasm. Packaging
// checks the Apple silicon app and its signature without launching the app.
import { writeFileSync } from "node:fs"
import { packApp } from "../tools/pixels/app.mjs"
import { join, resolve } from "node:path"
import { execFileSync } from "node:child_process"
import { compile, exportPage } from "../tools/pixels/build.mjs"
import { readGame } from "../tools/export/project.mjs"
import { sources, workspace, writeFiles } from "../tools/pixels/sources.mjs"
const home = process.argv[2]
const project = { ...readGame(process.argv[4] ?? "quiver"), home }
try {
  const target = process.argv[3]
  if (target === "preview") await compile(project, home, "web", true, home)
  else {
    if (target !== "web" && target !== "macos") throw Error("Unknown package")
    const arch = target === "web" ? "wasm32" : "arm64"
    const file = target === "web" ? "index.html" : "Quiver.zip"
    const run = (cmd, args, options) => execFileSync(cmd, args, { encoding: "utf8", ...options })
    const version = 2
    const path = resolve(home, file)
    const info = target === "web" ? exportPage(project, target, version, path) : await packApp(project, version, path, run)
    const receipt = {
      format: "rend.export.1",
      id: project.id,
      version,
      target,
      arch,
      renderer: "pixels",
      controls: project.controls,
      file,
      ...info,
    }
    writeFileSync(join(home, "receipt.json"), JSON.stringify(receipt))
  }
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
