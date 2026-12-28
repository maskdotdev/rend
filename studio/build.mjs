// The game tools need no desktop libraries. Build Studio in a private workspace under Rend's build lock.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { bloodFiles, sources, syncFiles, workspace, writeFiles } from "../tools/pixels/sources.mjs"

const [blood, command, ...args] = process.argv.slice(2)
const root = fileURLToPath(new URL("../", import.meta.url))
const home = join(root, ".rend/studio"), build = join(home, "build"), deps = join(home, "deps")
const binary = join(home, "rend-studio")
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
    run(deps, blood, "pkg", "fetch", "--frozen")
    rmSync(join(build, "pkg"), { recursive: true, force: true })
    for (const [, hash, path] of members) cpSync(join(deps, ".blood/pkgs", hash), join(build, path), { recursive: true })
    if (process.platform === "linux") gpu()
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
  // Patch only the staged Blood 0.0.19 host. Its Linux backend drops key releases
  // and pointer modifiers. It also defaults to linear filtering, which blurs pixel art.
  run(root, "git", "apply", "--no-index", "--directory=.rend/studio/build/pkg/ui", "studio/linux.patch")
}

function prepare() {
  const lock = read("studio/deps/package.lock")
  const stamp = digest([lock, read("studio/deps/package.blood"), read("studio/build.mjs"),
    read("studio/linux.patch"), process.platform, process.arch].join("\n"))
  const { files } = sources({ name: "sunridge", home: "studio/game" }, true)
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
  constants.push("const HELP: str = " + literal(read("studio/help.txt")))
  files.set("studio/package.blood", read("studio/package.blood"))
  for (const [path, text] of bloodFiles("studio", true)) files.set(path, text)
  files.set("studio/src/sources.blood", "namespace studio\n\n" + constants.join("\n") + "\n")
  const version = digest(stamp + JSON.stringify([...files]))
  const cache = join(home, "version")
  if (command === "build" && existsSync(binary) && existsSync(cache) && readFileSync(cache, "utf8") === version) return
  const packages = toolkit(lock, stamp)
  // Keep the compiler cache and the UI packages between builds.
  for (const folder of ["engine", "studio"]) {
    const own = [...files].filter(([path]) => path.startsWith(folder + "/"))
    syncFiles(join(build, folder), new Map(own.map(([path, text]) => [path.slice(folder.length + 1), text])))
  }
  writeFileSync(join(build, "workspace.blood"), workspace(["engine", "studio", "studio/game", ...packages]))
  if (command === "test") {
    run(build, blood, "test", "studio", "studio/game", ...args)
    return
  }
  run(build, blood, "build", "studio.main", "--release", "-o", binary + ".new")
  renameSync(binary + ".new", binary)
  writeFileSync(cache, version)
}

try {
  mkdirSync(home, { recursive: true })
  prepare()
  if (command === "build") console.log(binary)
} catch (e) {
  console.error("rend studio: " + e.message)
  process.exitCode = 1
}
