// Build the same import-free modules used by the preview and the headless tests.
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  writeFileSync,
  existsSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { projects } from "./public/edits.mjs"

const execute = promisify(execFile)
export const cartridges = {
  foxfire: { sky: "shrine", material: "forest", rules: "trail" },
  driftline: { sky: "coast", material: "road", rules: "road" },
}
const read = (path) => readFileSync(path, "utf8")
let compiler
// The browser supplies just two strings. Paths, caps, entry and the complete
// dependency tree come from this checkout. Edits never touch the checkout.
export async function compileArcade(name, files) {
  if (!Object.hasOwn(cartridges, name)) throw Error("Unknown game.")
  for (const value of [files?.scene, files?.rules]) {
    if (typeof value !== "string" || !value.trim() || value.length > 64000)
      throw Error("Both Blood files are required, up to 64,000 characters each.")
  }
  compiler ??= execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
  const dir = mkdtempSync(resolve(".rend/site/game-source-"))
  const home = "examples/" + name
  try {
    const env = { ...process.env, BLOOD: compiler }
    const linker = resolve(".rend/llvm/bin/wasm-ld")
    if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
    mkdirSync(join(dir, "tools"))
    for (const file of ["rend", "tools/build-wasm", "package.lock"]) copyFileSync(file, join(dir, file))
    for (const dep of ["engine", "examples/cabinet"]) {
      const pkg = join(dir, dep)
      mkdirSync(pkg, { recursive: true })
      copyFileSync(dep + "/package.blood", join(pkg, "package.blood"))
      cpSync(dep + "/src", join(pkg, "src"), { recursive: true })
    }
    writeFileSync(
      join(dir, "workspace.blood"),
      'Workspace { members: ["engine", "examples/cabinet", "' + home + '"] }\n',
    )
    mkdirSync(join(dir, home), { recursive: true })
    copyFileSync(home + "/package.blood", join(dir, home, "package.blood"))
    // The rest of the game, such as the table of its painted cars. The typed world and its extra drivers
    // belong to ./rend playtest. Leave them out, so an edit here only has to compile with the page's own files.
    cpSync(home + "/src", join(dir, home, "src"), {
      recursive: true,
      filter: (path) => !/(_tests|\/world|\/drivers)\.blood$/.test(path),
    })
    writeFileSync(join(dir, home, "src", projects[name].file), files.rules)
    writeFileSync(join(dir, home, "src/scene.blood"), files.scene)
    try {
      await execute("./tools/build-wasm", [name + ".frame", "preview.wasm"], {
        cwd: dir,
        env,
        timeout: 30000,
        maxBuffer: 512 * 1024,
      })
    } catch (e) {
      throw Error(
        String(e.stderr || e.stdout || "The Blood build failed.")
          .split("For toolchain errors")[0]
          .replaceAll(dir + "/", "")
          .slice(0, 1400),
      )
    }
    return readFileSync(join(dir, "preview.wasm"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function arcadeAssets(file, value) {
  const dir = mkdtempSync(".rend/site/arcade-")
  try {
    for (const [name, { sky, material, rules }] of Object.entries(cartridges)) {
      const base = "examples/" + name + "/"
      const url = "/art/" + name
      const path = join(dir, name + ".wasm")
      execFileSync("./tools/build-wasm", [name + ".frame", path])
      value(url + ".wasm", readFileSync(path))
      const source = { rules: read(base + "src/" + rules + ".blood"), scene: read(base + "src/scene.blood") }
      value(url + ".frag", read("examples/cabinet/base.frag") + read(base + material + ".frag"))
      file(url + ".webp", base + "assets/" + sky + ".webp")
      file(url + ".png", base + "assets/atlas.png")
      value(url + ".blood", source.rules)
      value(url + "-scene.blood", source.scene)
    }
    file("/art/cabinet.blood", "examples/cabinet/src/cabinet.blood")
    // Bundle the actual browser player and presenter for the downloadable
    // HTML. Only the cartridge's textures, program and sounds vary by export.
    for (const module of ["arcade", "play", "sound"])
      copyFileSync("site/public/" + module + ".mjs", join(dir, module + ".mjs"))
    for (const module of ["game", "renderer", "buttons"])
      copyFileSync("platform/web/" + module + ".mjs", join(dir, module + ".mjs"))
    const dest = join(dir, "standalone.js")
    execFileSync("bun", [
      "--no-env-file",
      "build",
      join(dir, "play.mjs"),
      "--target=browser",
      "--minify",
      "--outfile",
      dest,
    ])
    value("/standalone.js", read(dest))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
