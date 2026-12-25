// Build the three players. A headless agent never needs Fractara assets, a browser, AppKit or a GPU.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"
import { roster } from "./rosters.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
// Each game owns its installed players, art, replay and immutable helper cache.
export function paths(legion = false) {
  const { folder, title: name } = roster(legion)
  const out = join(root, ".rend/siege", folder)
  return { out, name, page: join(out, name + ".html"), app: join(out, name + ".app"), legion }
}
export const { out, page, app } = paths()
const bytes = file => readFileSync(join(root, file))
const text = file => bytes(file).toString("utf8")
const mac = process.platform === "darwin"

export function run(command, args) {
  // Keep stdout clean for the caller's single agent response.
  execFileSync(command, args, { cwd: root, stdio: ["ignore", 2, 2] })
}

// CLI calls reuse their compiled helper, including across agents. Build in a private directory and
// publish a complete executable in one rename. An existing process keeps the old executable.
function revision() {
  const hash = createHash("sha256")
  hash.update([process.platform, process.arch, process.env.BLOOD, process.env.CC].join("\0"))
  for (const file of ["rend", "workspace.blood", "package.lock", "tools/build-wasm", "tools/siege/build.mjs", "tools/siege/rosters.mjs", "tools/siege/play.c",
    "tools/siege/lab/package.blood", "tools/siege/bridge/package.blood", "examples/siege/package.blood", "engine/package.blood"]) hash.update(bytes(file))
  for (const dir of ["tools/siege/bridge/src", "tools/siege/lab/src", "examples/siege/src", "engine/src"]) {
    for (const name of readdirSync(join(root, dir), { recursive: true }).sort()) {
      if (name.endsWith(".blood") && !name.endsWith("_tests.blood")) hash.update(name).update(bytes(join(dir, name)))
    }
  }
  return hash.digest("hex").substring(0, 24)
}

// A warm launch should take only file checks. The art packer records the actual sprites and fonts
// it used, so a changed sprite also invalidates the bundle. An explicit build always recompiles.
function visualKey(key, inputs) {
  const hash = createHash("sha256").update(key).update(process.env.FRACTARA_ROOT ?? "")
  for (const path of ["examples/siege/art.mjs", "examples/siege/interface.mjs",
    "examples/siege/pack.mjs", "examples/siege/terrain.mjs", "examples/siege/terrain-codec.mjs",
    "examples/siege/legion-art.mjs", "examples/siege/spell-art.mjs",
    "tools/art/package-lock.json",
    "platform/web/siege.html", "platform/web/siege.mjs", "platform/native/macos/siege.m",
    "platform/native/macos/siege.plist"]) hash.update(bytes(path))
  for (const file of inputs) {
    const { size, mtimeNs } = statSync(file, { bigint: true })
    hash.update(file + "/" + size + "/" + mtimeNs)
  }
  return hash.digest("hex")
}

function current(key, { out, app, page }) {
  try {
    const { digest, inputs, targets } = JSON.parse(readFileSync(join(out, "visual.json"), "utf8"))
    if (!inputs?.length || digest !== visualKey(key, inputs)) return {}
    return {
      digest,
      native: targets.native && ["Info.plist", "MacOS/FractaraSiege", "Resources/field.rpk", "Resources/Citadel.icns"]
        .every(file => existsSync(join(app, "Contents", file))),
      web: targets.web && existsSync(page) && existsSync(join(out, "field.rpk")),
    }
  } catch {
    return {}
  }
}

function archive(entry, dir, name) {
  // Apple clang consumes Blood's ThinLTO archive directly. Keep the
  // portable headless helper independent of any particular host linker.
  const lib = join(dir, name + ".a")
  run("./rend", ["blood", "build", entry, "--release", "--opt", "3", "--emit", "staticlib",
    ...(mac ? ["--lto", "thin"] : []), "--rt-prefix", "game", "--emit-header", join(dir, name + ".h"), "-o", lib])
  return lib
}
export const compile = dir => archive("siege_bridge.reset", dir, "siege")
const compileWorld = dir => archive("training.world", dir, "world")

// The helper sees a siege only as `words` opaque words behind the training entry point.
export function compileAgent(dir, legion, binary) {
  const lib = compileWorld(dir)
  run(process.env.CC || "cc", ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror", "-pthread",
    ...(mac ? ["-mmacosx-version-min=15.0", "-Wl,-dead_strip"] : ["-Wl,--gc-sections"]),
    "-DWORLD_WORDS=" + roster(legion).words, "-I", dir, "tools/siege/play.c", lib, ...(!mac ? ["-ldl", "-lm"] : []), "-o", binary])
}

function buildAgent(dir, key, { out, legion }) {
  const binary = join(dir, "play")
  compileAgent(dir, legion, binary)
  if (revision() !== key) throw new Error("Sources changed during compilation. Run the command again.")
  const path = join(out, "bin", key, "play")
  mkdirSync(join(out, "bin", key), { recursive: true })
  renameSync(binary, path)
  return path
}

// This library can run all three layouts. Keep its exports and worker code
// out of the players, and share one immutable build across training runs.
export function buildBatch(legion, fresh = false) {
  const fingerprint = () => {
    const hash = createHash("sha256").update(revision())
    for (const path of ["platform/agents/worlds.h", "platform/agents/worlds.c"]) hash.update(bytes(path))
    return hash.digest("hex").slice(0, 24)
  }
  const key = fingerprint()
  const dest = join(out, "bin", key)
  const name = mac ? "worlds.dylib" : "worlds.so"
  const library = join(dest, name)
  const { count, words } = roster(legion)
  const descriptor = { schema: 1, library, fighters: count, state_words: words, action_words: 3, observation_words: 16,
    map_shape: [2, 18, 42] }
  if (!fresh && existsSync(library)) return descriptor
  mkdirSync(dest, { recursive: true })
  const dir = mkdtempSync(join(dest, "training-"))
  try {
    const lib = compileWorld(dir)
    const exports = ["open", "forks", "jobs", "launch", "pending", "poll", "wait", "close"].map(fn => "-Wl,-exported_symbol,_rend_" + fn)
    run(process.env.CC || "cc", ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror", "-pthread", "-fPIC",
      "-I", dir, "platform/agents/worlds.c", lib, ...(mac ? ["-dynamiclib", "-Wl,-dead_strip", ...exports] :
        ["-shared", "-Wl,--gc-sections,--exclude-libs,ALL,-z,defs", "-ldl", "-lm"]), "-o", join(dir, name)])
    if (key !== fingerprint()) throw new Error("Sources changed during compilation. Run the command again.")
    renameSync(join(dir, name), library)
    return descriptor
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function buildMac(dir, proof, { out, name: title, legion }) {
  const name = proof ? "Siege Proof.app" : title + ".app"
  const bundle = join(dir, name)
  const contents = join(bundle, "Contents")
  mkdirSync(join(contents, "MacOS"), { recursive: true })
  mkdirSync(join(contents, "Resources"))
  const plist = text("platform/native/macos/siege.plist")
  writeFileSync(join(contents, "Info.plist"), legion
    ? plist.replace("games.rend.emberfall", legion === "grand" ? "games.rend.emberfall.grand" : "games.rend.emberfall.legions").replaceAll("Fractara Siege", title)
    : plist)
  for (const file of ["field.rpk", "Citadel.icns"]) copyFileSync(join(dir, file), join(contents, "Resources", file))
  const exe = join(contents, "MacOS", "FractaraSiege")
  run("xcrun", ["clang", "-std=gnu11", "-O3", "-Wall", "-Wextra", "-Werror", "-fobjc-arc",
    "-mmacosx-version-min=15.0", "-Wl,-dead_strip", ...(proof ? ["-DSIEGE_PROOF"] : []),
    ...roster(legion).flags, "-I", dir,
    "platform/native/macos/siege.m", join(dir, "siege.a"), "-framework", "Cocoa", "-framework", "QuartzCore",
    "-framework", "IOSurface", "-lz", "-o", exe])
  run("xcrun", ["strip", "-x", exe])
  run("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle])
  run("codesign", ["--verify", "--strict", bundle])
  const path = join(out, name)
  const previous = join(dir, "previous-" + name)
  if (existsSync(path)) renameSync(path, previous)
  try { renameSync(bundle, path) } catch (error) {
    if (existsSync(previous)) renameSync(previous, path)
    throw error
  }
  return path
}

// The offline variants carry a recording or request a seed or demo. All use
// the unmodified game module, host and art from the regular player.
function variant(legion, name, attribute) {
  const { out, page } = paths(legion)
  const file = join(out, name + ".html")
  const staged = file + "." + process.pid
  writeFileSync(staged, readFileSync(page, "utf8").replace("<canvas ", "<canvas " + attribute + " "))
  renameSync(staged, file)
  return file
}

export const replayPage = (tape, legion = false) =>
  variant(legion, "Emberfall Replay", 'data-replay="' + tape.toString("base64") + '"')
export function seedPage(seed, legion = false, demo = false) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Invalid siege seed")
  if (demo && !legion) throw new Error("The demo requires Legions")
  return variant(legion, "Emberfall " + (demo ? "Demo " : "") + seed, `data-seed="${seed}"` + (demo ? " data-demo" : ""))
}
export const demoPage = (legion = true) => variant(legion, "Emberfall Demo", "data-demo")

// The session and the offline page run the same portable game. Store it by revision so an
// already running agent can finish a batch while someone edits or rebuilds the game.
function portable(dir, key, fresh, { out }, training = false) {
  const module = training ? "world.wasm" : "siege.wasm"
  const folder = join(out, "bin", key)
  const cached = join(folder, module)
  if (!fresh && existsSync(cached)) return cached
  const wasm = join(dir, module)
  run("./tools/build-wasm", [training ? "training.world" : "siege_bridge.reset", wasm])
  if (revision() !== key) throw new Error("Sources changed during compilation. Run the command again.")
  mkdirSync(folder, { recursive: true })
  renameSync(wasm, cached)
  return cached
}

export function webParts(name, dir, wasm) {
  const code = readFileSync(wasm)
  return {
    host: text("platform/web/" + name + ".mjs").replace("export ", ""),
    wasm: deflateSync(code, { level: 9 }).toString("base64"),
    codeBytes: code.length,
    art: readFileSync(join(dir, "field.rpk")).toString("base64"),
  }
}

// Give agents an exclusive output path and replace local previews atomically.
export function savePreview(name, data, save) {
  if (save !== undefined) {
    writeFileSync(save, data, { flag: "wx" })
    return save
  }
  const file = join(paths(true).out, name)
  const staged = file + "." + process.pid
  writeFileSync(staged, data)
  renameSync(staged, file)
  return file
}

export function drillPage(wasm, tape, { gate, save }) {
  const parts = { ...webParts("drill", paths(true).out, wasm), gate, tape: tape.toString("base64") }
  const html = text("platform/web/drill.html").replace(/{{(host|wasm|codeBytes|art|tape|gate)}}/g, (_, key) => parts[key])
  return savePreview("Emberfall Drill.html", html, save)
}

function buildWeb(dir, wasm, { page, out, legion }) {
  const parts = webParts("siege", dir, wasm)
  let template = text("platform/web/siege.html")
  if (legion) template = template.replace("<canvas ", legion === "grand" ? "<canvas data-legion data-grand " : "<canvas data-legion ")
    .replaceAll("The Siege of Emberfall", roster(legion).title)
    .replace("smooth motion.", "smooth motion. Press D to watch the demo, H to hide controls or L to toggle terrain lighting. T tracks a fighter, V or right-click zooms, arrow keys pan and clicking the map refocuses.")
  const html = template.replace(/{{(host|wasm|codeBytes|art)}}/g, (_, name) => parts[name])
  writeFileSync(join(dir, "index.html"), html)
  copyFileSync(wasm, join(dir, "siege.wasm"))
  renameSync(join(dir, "siege.wasm"), join(out, "siege.wasm"))
  renameSync(join(dir, "index.html"), page)
  return page
}

export async function build(target, { proof = false, fresh = false, inspect, legion = false, viewer = false } = {}) {
  const install = paths(legion)
  const { out, app, page } = install
  const web = target === "web" || target === "both"
  const native = target === "native" || target === "both"
  const session = target === "session"
  const training = session && !viewer
  if ((web || native) && !legion) throw Error("Use ./rend run emberfall to open the original battle.")
  const agent = target === "agent" || target === "both" || session
  if (!web && !native && !agent) throw new Error("Choose web, native, both, agent or session")
  if (native && !mac) throw new Error("The native siege player needs macOS. Use ./rend siege web or ./rend siege playtest.")
  const key = revision()
  const cached = join(out, "bin", key, "play")
  const wasm = join(out, "bin", key, training ? "world.wasm" : "siege.wasm")
  const prior = native || web ? current(key, install) : {}
  if (!fresh && !proof && !inspect && (!native || prior.native) && (!web || prior.web) &&
      (!agent || existsSync(cached)) && (!session || existsSync(wasm))) {
    return { ...(native && { native: app }), ...(web && { web: page }), ...(agent && { agent: cached }), ...(session && { wasm }) }
  }
  mkdirSync(out, { recursive: true })
  const dir = mkdtempSync(join(out, "build-"))
  try {
    const files = {}
    let inputs
    if (native || web) {
      // Importing the packer installs the locked canvas and fonts if they are missing.
      const { packArt } = await import("../../examples/siege/art.mjs")
      try { inputs = await packArt(dir, { inspect, legion }) } catch (error) {
        throw new Error("Could not pack the siege art. Set FRACTARA_ROOT to your Fractara checkout. " + error.message)
      }
    }
    const needAgent = agent && (fresh || proof || !existsSync(cached))
    if (native) compile(dir)
    if (agent) files.agent = needAgent ? buildAgent(dir, key, install) : cached
    if (native) files.native = buildMac(dir, false, install)
    if (native && proof) files.proof = buildMac(dir, true, install)
    if (session) files.wasm = portable(dir, key, fresh, install, training)
    if (web) files.web = buildWeb(dir, portable(dir, key, fresh || proof, install), install)
    if (inputs) {
      renameSync(join(dir, "field.rpk"), join(out, "field.rpk"))
      if (revision() !== key) throw new Error("Sources changed during compilation. Run the command again.")
      // Building just one player must not evict the other player built from the same sources.
      const digest = visualKey(key, inputs)
      const targets = {
        native: native || (digest === prior.digest && !!prior.native),
        web: web || (digest === prior.digest && !!prior.web),
      }
      writeFileSync(join(dir, "visual.json"), JSON.stringify({ digest, inputs, targets }))
      renameSync(join(dir, "visual.json"), join(out, "visual.json"))
    }
    return files
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
