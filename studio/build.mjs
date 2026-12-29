// The game tools need no desktop libraries. Build Studio in a private workspace under Rend's build lock.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { sources, syncFiles, workspace, writeFiles } from "../tools/pixels/sources.mjs"
import { app, appOptions } from "./app.mjs"

const [blood, command, ...args] = process.argv.slice(2)
const root = fileURLToPath(new URL("../", import.meta.url))
const home = join(root, ".rend/studio"), build = join(home, "build"), deps = join(home, "deps")
const binary = join(home, "rend-studio")
const patch = { linux: "studio/linux.patch", darwin: "studio/mac.patch" }[process.platform]
const read = path => readFileSync(join(root, path), "utf8")
const digest = bytes => createHash("sha256").update(bytes).digest("hex")
const run = (cwd, program, ...argv) => execFileSync(program, argv, { cwd, stdio: ["ignore", 2, 2] })

// Blood 0.0.19's Linux host uses inline assembly to declare optional system libraries.
// It builds as a workspace member. Fetch and verify every package before staging the pinned sources.
function toolkit(lock, stamp) {
  const members = [...lock.matchAll(/hash: "blake3:([0-9a-f]{64})"\s+path: "(pkg\/[a-z_/]+)"/g)]
  const ready = join(build, "pkg", stamp)
  if (!existsSync(ready)) {
    writeFiles(deps, new Map([["workspace.blood", workspace(["."])], ["package.lock", lock],
      ["package.blood", read("studio/deps/package.blood")]]))
    // --frozen refuses to download, so it only works on a computer that has the packages already.
    // A plain fetch gets them and checks each against its hash. It must not choose others.
    run(deps, blood, "pkg", "fetch")
    if (readFileSync(join(deps, "package.lock"), "utf8") !== lock) throw Error("Fetching the UI packages changed studio/deps/package.lock")
    rmSync(join(build, "pkg"), { recursive: true, force: true })
    for (const [, hash, path] of members) cpSync(join(deps, ".blood/pkgs", hash), join(build, path), { recursive: true })
    if (process.platform === "linux") gpu()
    // Patch only the staged Blood 0.0.19 hosts. Both smooth enlarged pictures, which blurs pixel art.
    // The Linux backend also drops key releases and pointer modifiers.
    if (patch) run(root, "git", "apply", "--no-index", "--directory=.rend/studio/build/pkg/ui", patch)
    writeFileSync(ready, "")
  }
  return members.map(([, , path]) => path)
}

// Link wgpu into the Linux binary so a second computer only needs the system display and font libraries.
function gpu() {
  const arm = process.arch === "arm64"
  const name = "wgpu-linux-" + (arm ? "aarch64" : "x86_64") + "-release.zip"
  const hash = arm ? "015fcdf1dbae82e614a783cc38017e5399ae0927a889fe9b69c9b664bc61b47a"
    : "95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a"
  const zip = join(deps, name)
  if (!existsSync(zip) || digest(readFileSync(zip)) !== hash) {
    console.error("Downloading wgpu-native v29.0.1.1 for Studio")
    run(deps, "curl", "-fsSL", "--retry", "3", "-o", zip, "https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/" + name)
    if (digest(readFileSync(zip)) !== hash) throw Error("Unexpected digest for " + name)
  }
  const dir = join(build, "pkg/ui/linux/third_party")
  run(dir, "unzip", "-oqj", zip, "include/webgpu/*.h", "-d", "webgpu")
  run(dir, "unzip", "-oqj", zip, "lib/libwgpu_native.a")
}

// Only Studio links Lua. The exported games and normal Rend tools stay independent.
function lua() {
  const name = "lua-5.4.9"
  const sha = "2335b6c582a52654f94612bf10d2f4672805d05329aa6568b1d8cd9e5c6fb8e6"
  const tar = join(deps, name + ".tar.gz"), dir = join(build, "studio/lua")
  if (existsSync(join(dir, sha))) return
  if (!existsSync(tar) || digest(readFileSync(tar)) !== sha) {
    console.error("Downloading Lua 5.4.9 for Studio code mode")
    run(deps, "curl", "-fsSL", "--retry", "3", "-o", tar, "https://www.lua.org/ftp/" + name + ".tar.gz")
    if (digest(readFileSync(tar)) !== sha) throw Error("Unexpected digest for " + name)
  }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  run(dir, "tar", "-xzf", tar, "--strip-components=2", name + "/src")
  writeFileSync(join(dir, sha), "")
}

function prepare() {
  const lock = read("studio/deps/package.lock")
  const stamp = digest([lock, read("studio/deps/package.blood"), read("studio/build.mjs"),
    patch ? read(patch) : "", process.platform, process.arch].join("\n"))
  const tests = command === "test"
  const { files, packages: game } = sources({ name: "sunridge", home: "studio/game" }, tests ? "tests" : "game")
  const kit = ["package.blood", "export.json", "src/world.blood", "src/scene.blood", "src/sprite.blood"]
  // Embed the exact game sources the desktop preview is built from. No template directory at runtime.
  const literal = text => JSON.stringify(text).replaceAll("$", () => "$$")
  const constants = kit.map(path => {
    const name = path.split("/").at(-1).split(".")[0].toUpperCase()
    const source = read("studio/game/" + path)
    return "const " + name + "_SOURCE: str = " + literal(source)
  })
  const tools = JSON.stringify({ tools: JSON.parse(read("studio/tools.json")) })
  constants.push("const TOOLS: str = " + literal(tools))
  const codeTools = JSON.stringify({ tools: JSON.parse(read("studio/code-tools.json")) })
  constants.push("const CODE_TOOLS: str = " + literal(codeTools))
  constants.push("const CODE_API: str = " + literal(read("studio/code.lua")))
  constants.push("const LUA_LICENSE: str = " + literal(read("studio/deps/LUA-LICENSE.txt")))
  constants.push("const HELP: str = " + literal(read("studio/help.txt")))
  files.set("studio/package.blood", read("studio/package.blood"))
  for (const path of ["studio/code.c", "studio/alert.c"]) files.set(path, read(path))
  // Studio is a native host with FFI. Only its game goes through the game resolver.
  for (const entry of readdirSync(join(root, "studio/src"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.endsWith(".blood")) continue
    if (!tests && /(^|_)(tests|spec)\.blood$/.test(entry.name)) continue
    const path = relative(root, join(entry.parentPath, entry.name))
    files.set(path, read(path))
  }
  files.set("studio/src/sources.blood", "namespace studio\n\n" + constants.join("\n") + "\n")
  const version = digest(stamp + JSON.stringify([...files]))
  const cache = join(home, "version")
  if (!tests && existsSync(binary) && existsSync(cache) && readFileSync(cache, "utf8") === version) return
  const packages = toolkit(lock, stamp)
  lua()
  // Keep the compiler cache and the UI packages between builds.
  for (const folder of ["engine", "studio"]) {
    const own = [...files].filter(([path]) => path.startsWith(folder + "/"))
    syncFiles(join(build, folder), new Map(own.map(([path, text]) => [path.slice(folder.length + 1), text])))
  }
  writeFileSync(join(build, "workspace.blood"), workspace(["studio", ...game.map(pkg => pkg.at), ...packages]))
  if (tests) {
    run(build, blood, "test", "studio", "studio/game", ...args)
    return
  }
  run(build, blood, "build", "studio.main", "--release", "-o", binary + ".new")
  renameSync(binary + ".new", binary)
  writeFileSync(cache, version)
}

try {
  const options = command === "app" && appOptions(home, args)
  mkdirSync(home, { recursive: true })
  prepare()
  if (command === "build") console.log(binary)
  if (options) console.log(app(root, binary, options).join("\n"))
} catch (e) {
  console.error("rend studio: " + e.message)
  process.exitCode = 1
}
