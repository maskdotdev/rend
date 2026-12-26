// Build the two stage games for the site, in the same session as every other Rend game.
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import { existsSync, readFileSync, mkdtempSync, rmSync, copyFileSync, cpSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { projects } from "./public/edits.mjs"
import { readGame } from "../tools/export/project.mjs"
import { sized, wasm } from "../tools/pixels/build.mjs"
import { packetFiles } from "../tools/pixels/packet-art.mjs"
import { tapeFormat } from "../tools/pixels/tape.mjs"

const execute = promisify(execFile)
// The file with each game's rules. Its export.json names the art and the sounds.
export const cartridges = { foxfire: "trail", driftline: "road" }
/** The recordings of both games by name, for the site and its packages. */
export const recordings = () =>
  new Map(Object.keys(cartridges).flatMap((name) => Object.entries(readGame(name).sounds.recordings)))
const read = (path) => readFileSync(path, "utf8")

/** The headless player for a browser. It stays the only authority on a session and its memory. This leaves out its Node
 *  loader and gives Buffer a browser's meaning. */
export function browserMachine() {
  const source = read("tools/pixels/machine.mjs")
  const text =
    source.slice(source.indexOf("const SEEDED"), source.indexOf("export async function machine")) +
    source.slice(source.indexOf("export function connect"))
  if (!text.startsWith("const SEEDED") || !text.includes("export function connect"))
    throw Error("Check the simulator adapter")
  return "const Buffer = { from: (...args) => new Uint8ClampedArray(...args) };\n" + text
}

const LIMIT = 60000 // ms for one build and its test run. A busy computer takes half of it the first time

// What a visitor reads: each problem once, by the names of their own files.
function explain(error, home) {
  if (error.killed)
    return "The build and its test run took longer than a minute. Look for a loop that never ends."
  const text = String(error.stderr || error.stdout || "The Blood build failed.")
    .split("For toolchain errors")[0]
    .split("file://")[0]
    .replace(/^(ok: .*|error: \d+ definition.*)\n/gm, "")
    .replaceAll(home + "/", "")
    .replaceAll(home + ": ", "")
    .trim()
  return [...new Set(text.split(/\n(?=\[\w+\] |error)/))].join("\n").slice(0, 1400)
}

// Files saved before the rules stood on World need the package they were written for.
const isOld = {
  rules: (text) => /\bimpl cabinet\.Cartridge\b/.test(text),
  scene: (text) => /^\s*(?:priv )?fn .*\bcabinet\.Round</m.test(text),
}

/**
 * Builds a game from the two files of a visitor and returns its module and a description of its World. Paths, caps and
 * everything else come from this checkout. Edits never touch it.
 */
export async function compileArcade(name, files) {
  if (!Object.hasOwn(cartridges, name)) throw Error("Unknown game.")
  for (const value of [files?.scene, files?.rules]) {
    if (typeof value !== "string" || !value.trim() || value.length > 64000)
      throw Error("Both Blood files are required, up to 64,000 characters each.")
  }
  const old = isOld.rules(files.rules)
  if (old !== isOld.scene(files.scene))
    throw Error(
      projects[name].file + " and scene.blood come from different versions of the game. Use two that were saved together.",
    )
  const from = "examples/" + name
  const home = mkdtempSync(".rend/site/game-source-")
  try {
    copyFileSync(from + "/package.blood", join(home, "package.blood"))
    cpSync(from + "/src", join(home, "src"), {
      recursive: true,
      filter: (path) => !path.endsWith("_tests.blood") && !(old && path.endsWith("/drivers.blood")),
    })
    if (old) {
      cpSync("site/compat/cabinet", join(home, "cabinet"), { recursive: true })
      copyFileSync("site/compat/" + name + ".blood", join(home, "src/world.blood"))
      writeFileSync(
        join(home, "package.blood"),
        `Package { name: "${name}", caps: [], deps: [Dep { name: "rend" }, Dep { name: "cabinet", source: .Path { path: "cabinet" } }] }\n`,
      )
    }
    // The extra drivers belong to ./rend playtest and call many of the rules by name. Here they do nothing, so an edit
    // only has to compile with the two files on the page.
    const drivers = join(home, "src/drivers.blood")
    if (existsSync(drivers)) {
      const empty = [...read(drivers).matchAll(/^(?:priv )?fn [^{\n]+-> u32 \{/gm)].map(([head]) => head + " 0 }\n")
      writeFileSync(drivers, "namespace " + name + "\n\n" + empty.join(""))
    }
    writeFileSync(join(home, "src", projects[name].file), files.rules)
    writeFileSync(join(home, "src/scene.blood"), files.scene)
    try {
      await execute(process.execPath, ["site/compile.mjs", home, "preview", name], {
        timeout: LIMIT,
        killSignal: "SIGKILL", // a loop in the rules hears nothing else
        maxBuffer: 512 * 1024,
      })
    } catch (e) {
      throw Error(explain(e, home))
    }
    return { module: readFileSync(join(home, "game.wasm")), world: read(join(home, "world.json")).trim() }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** The games of this checkout. Somebody may have put saved files into it, so an older or edited pair builds like in the
 *  editor. */
async function stock(name, source) {
  const game = readGame(name)
  if (!isOld.rules(source.rules)) {
    try {
      const path = await wasm(game, true)
      return { module: readFileSync(path), project: await sized(game, dirname(path)) }
    } catch {
      console.log("Building " + name + " from its two files alone.")
    }
  }
  const { module, world } = await compileArcade(name, source)
  return { module, project: { ...game, ...JSON.parse(world) } }
}

export async function arcadeAssets(file, value) {
  const dir = mkdtempSync(".rend/site/arcade-")
  try {
    for (const [name, rules] of Object.entries(cartridges)) {
      const base = "examples/" + name + "/"
      const game = readGame(name)
      const { atlas, fragment, lake } = packetFiles(game)
      const url = "/art/" + name
      const source = { rules: read(base + "src/" + rules + ".blood"), scene: read(base + "src/scene.blood") }
      const { module, project } = await stock(name, source)
      value(url + ".wasm", module)
      value(url + ".json", JSON.stringify({ project, format: tapeFormat(project) }))
      value(url + ".frag", fragment.map(read).join(""))
      file(url + ".webp", lake)
      file(url + ".png", atlas)
      value(url + ".blood", source.rules)
      value(url + "-scene.blood", source.scene)
      file("/" + name + "-sound.mjs", base + "sound.mjs")
      copyFileSync(base + "sound.mjs", join(dir, name + "-sound.mjs"))
    }
    for (const [name, path] of recordings()) file("/" + name + ".mp3", path)
    // Bundle the actual browser player and presenter for the downloadable
    // HTML. Only the cartridge's textures, program and sounds vary by export.
    for (const module of ["arcade", "old-links", "play"])
      copyFileSync("site/public/" + module + ".mjs", join(dir, module + ".mjs"))
    for (const module of ["game", "renderer", "buttons", "sound"])
      copyFileSync("platform/web/" + module + ".mjs", join(dir, module + ".mjs"))
    copyFileSync("platform/web/pixel-tape.mjs", join(dir, "tape.mjs"))
    writeFileSync(join(dir, "machine.mjs"), browserMachine())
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
