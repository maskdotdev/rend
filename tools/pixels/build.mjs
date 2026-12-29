// Builds the same session for native, web, portable and headless players. A project comes from
// readGame. Each output lands in .rend/pixels/NAME under a hash of everything that went into it.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  writeFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { building, projects } from "../export/resolver.mjs"
import { natives, windows } from "../lib/natives.mjs"
import { compilerStamp } from "../lib/tools.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const out = project => join(root, ".rend/pixels", project.name)
const here = file => resolve(root, file)
const read = file => readFileSync(here(file))
const silicon = process.platform === "darwin" && process.arch === "arm64"
const macos = "platform/native/macos"

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: ["ignore", 2, 2] })
}

function digest(files, base = "") {
  const hash = createHash("sha256").update(base)
  for (const file of files) {
    const bytes = read(file)
    hash.update(`\0${file}\0${bytes.length}\0`).update(bytes)
  }
  return hash.digest("hex").slice(0, 24)
}

function list(dir, pattern = /./) {
  if (!existsSync(here(dir))) return []
  return readdirSync(here(dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && !entry.name.startsWith(".") && pattern.test(entry.name))
    .map(entry => relative(root, join(entry.parentPath, entry.name))).sort()
}

const versions = new Map()
/** Names the actual tools, so replacing a compiler in place starts a new cache entry. */
function toolchain(...commands) {
  const environment = Object.entries(process.env)
    .filter(([name]) => /^(BLOOD(_.*)?|CC|SDKROOT|DEVELOPER_DIR|MACOSX_DEPLOYMENT_TARGET)$/.test(name)).sort()
  return JSON.stringify([process.platform, process.arch, process.version, environment, ...commands.map(command => {
    if (!versions.has(command)) {
      const [name, ...args] = command.split(" ")
      const answer = execFileSync(name, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] })
      versions.set(command, command === "./rend blood-path" ? compilerStamp(answer.trim()) : answer)
    }
    return versions.get(command)
  })])
}

/** A recipe and every file it imports by a relative path. */
function modules(file, found = new Set()) {
  if (found.has(file)) return found
  found.add(file)
  for (const [, next] of read(file).toString().matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    modules(relative(root, resolve(root, dirname(file), next)), found)
  }
  return found
}

const loaded = new Map()
/** Node keeps the first copy of a module. Refuse an edited one instead of caching the old output under its hash. */
async function load(file) {
  const revision = digest(modules(file))
  if ((loaded.get(file) ?? revision) !== revision) throw Error(`${file} changed after it was loaded. Run the command again.`)
  loaded.set(file, revision)
  return import(pathToFileURL(here(file)).href)
}

// Publish an immutable directory with one rename. A simultaneous build of
// the same revision can win the race without invalidating a running client.
async function cached(project, kind, key, write) {
  const parent = join(out(project), kind), revision = key(), to = join(parent, revision)
  if (existsSync(to)) return to
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, ".build-"))
  try {
    await write(dir)
    if (revision !== key()) throw Error(`${project.title} changed during the build. Run it again.`)
    try { renameSync(dir, to) }
    catch (error) { if (!existsSync(to) || !["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error }
    return to
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Runs the build in Blood. `developer` is true for inspection in the browser and "press" for local tools. */
function player(op, project, target, developer, ...places) {
  return building(op, [target, developer === true ? "yes" : developer || "", ...places], edited(project), natives[target]?.env())
}

const edited = project => project.edits ? { ...project, edits: Object.fromEntries(project.edits) } : project

/** Compiles a session into `dir` without keeping it. The sources are staged in `room`, which a caller who may have to
 *  stop this can remove. */
export async function compile(project, dir, target, developer = false, room = out(project)) {
  mkdirSync(room, { recursive: true })
  await player("player-compile", project, target, developer, dir, room)
}

/** The folder with game.h and the game in machine code, as game.a for this computer or for a device in natives.mjs. */
export const library = (project, target = "native") => player("player-build", project, target)

/** The path of game.wasm. `developer` is true for inspection in the browser. Use headless for local tools. */
export const wasm = async (project, developer = false, portable = false) =>
  join(await player("player-build", project, portable ? "portable" : "web", developer), "game.wasm")

/** Local commands share one inspection module, including the inputs needed by check and devices.
 *  The site uses wasm(project, true) to leave those players out of its download. */
export const headless = project => wasm(project, "press")

// The small programs beside a game, which kernel.blood builds and keeps. Each answer is the path of a file.
const kernel = (name, { blocks, baked, adaptive } = {}, env) => building("art-kernel",
  [name, Object.entries({ blocks, baked, adaptive }).flatMap(([flag, on]) => on ? [flag] : []).join()], null, env)

/** The CPU renderer of the quad list as a Wasm module. No game goes into it, so all of them share one. */
export const quadModule = () => kernel("quads")

/** The decoder of streamed pictures for hosts without a Blood machine-code target, or as a "native" library for the SDL
 *  checks and for a device. */
export const streamModule = (target = "scalar", blocks = false, baked = false, adaptive = false) =>
  kernel(target, { blocks, baked, adaptive }, target === "windows-arm64" ? windows("aarch64") : {})

/** What the worker of a page converts pictures with. Only streamed color pages need it. */
export const stripModule = (blocks = false, baked = false, adaptive = false) => kernel("strips", { blocks, baked, adaptive })

/** The project with the size of its world, which only the compiler knows for a typed one, and the layout and fields
 *  that player_world.blood found. `dir` names the folder of a build that exists already. */
export async function sized(project, dir) {
  if (!project.typed || project.layout) return project
  return { ...project, ...JSON.parse(readFileSync(join(dir ?? dirname(await wasm(project)), "world.json"), "utf8")) }
}

/** The path of game.rpk, or null for a game without art. art_build.blood packs it and runs a game's own art.mjs. */
export const artwork = async project => await building("art-build", [], project) || null

/** The .icns file for the apps of a game, which its art.mjs can make as well. */
export const icon = project => building("art-icon", [], project)

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`)

/** One pass, so an inserted value can never be read as another token. */
function fill(file, values) {
  const used = new Set()
  const text = read(file).toString().replace(/@([A-Z]+)@/g, (token, name) => {
    if (!Object.hasOwn(values, name)) throw Error(`${file} has an unknown ${token}`)
    used.add(name)
    return values[name]
  })
  for (const name of Object.keys(values)) if (!used.has(name)) throw Error(`${file} does not use @${name}@`)
  return text
}

/** The files that a page asks for while a preview runs, as paths under `out(project)`. */
export const picturePaths = async project => JSON.parse(await building("page-pictures", [], project))

export function serveFile(project, path, res) {
  if (!project || !/^files\/[a-f0-9]{24}\.(png|webp|mp3|r8|rpi|mip)$/.test(path)) return false
  const file = join(out(project), path)
  if (!existsSync(file) || !lstatSync(file).isFile()) return false
  const type = { ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg", ".r8": "application/octet-stream", ".rpi": "application/octet-stream", ".mip": "application/octet-stream" }[extname(path)]
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" }).end(read(file))
  return true
}

/** The path of a finished page, which html_build.blood puts together. A page can play a recording by itself, let a player
 *  take that over from tick `at`, or show a game that is being edited, tested or measured. An `online` page loads its
 *  large parts from files beside it. */
export const web = (project, { tape, ...options } = {}) => building("page-build", [], { project: edited(project),
  options: { ...options, ...(tape && { tape: Buffer.from(tape).toString("base64") }) } })

/** Writes a finished page to `file`, or the folder of an online one, without a release around it. Returns the measurements
 *  that a receipt has. */
export const exportPage = (project, target, version, file) =>
  projects("page-export", [target, String(version), resolve(file)], edited(project))

/** Opens such a page as ./rend export check does and measures it again. `dir` gets its game.wasm and art.bin. */
export const openPage = (project, target, version, file, dir) =>
  projects("page-check", [target, String(version), resolve(file), "", ...(dir ? [resolve(dir)] : [])], edited(project))

/** The recording format of a project as the text that its page contains. It declares Tape, openTape and worldHash. */
export const tapeScript = project => building("page-tape", [], project)

/** The shaders for quads of an opened block of artwork, in Metal's language. `files` names them for errors. */
export async function metal({ vertex, fragment, atlas = [] }, files) {
  const { metalShaders } = await load("tools/shade/metal.mjs"), { shaderParts } = await load("tools/pixels/packet-art.mjs")
  const pages = atlas.slice(1).map((_, i) => "uPage" + (i + 1))
  return metalShaders({ vertex: shaderParts(vertex.toString(), [files.vertex]), fragment: shaderParts(fragment.toString(), files.fragment),
    attributes: { aPlace: "uvec4", aStyle: "uvec4" }, uniforms: { uStage: "vec2", uScreen: "vec2", uTime: "float" },
    block: { name: "Clips", member: "uBoxes", count: 255 }, samplers: ["uAtlas", "uBack", ...pages] })
}

export async function native(project, { rematch = false, qa = false, version = 1, qaHeader, preview = false, updates = false } = {}) {
  if (project.save?.words && updates) throw Error("The Mac update trial cannot isolate bounded saves yet.")
  if (project.typing) throw Error("The Mac player has no text fields yet. Use --target web.")
  if (project.pictures) throw Error("The standalone Metal player cannot stream pictures. Export with --target macos for SDL or --target web.")
  if (project.messages?.queue) throw Error("The native Mac player cannot run games with messages yet. Use the web or portable player.")
  if (!silicon) throw Error(`${project.title} for Mac requires macOS 15 on Apple silicon. Build the web player here.`)
  if (qa !== Boolean(qaHeader)) throw Error("A QA build needs both qa and qaHeader")
  if ([qa, preview, updates].filter(Boolean).length > 1) throw Error("Choose only one of QA, preview and updates")
  if (!Number.isInteger(version) || version < 1 || version > 99999999) throw Error("version must be from 1 to 99999999")
  const practice = !!(project.typed && rematch)
  if (practice && (preview || updates)) throw Error("Practice needs a standalone recording")
  const lib = await library(practice ? { ...project, typedPractice: true } : project), art = await artwork(project)
  project = await sized(project, lib)
  const recipe = project.icon && await icon(project)
  const inputs = recipe ? [recipe] : []
  const quads = !!project.presentation?.quads, translator = "tools/shade/metal.mjs", opener = "tools/pixels/packet-art.mjs"
  const graphics = quads ? [macos + "/pixel_quads.m", macos + "/image.c"] : project.presentation ? ["platform/desktop/draw.c", "platform/desktop/packet_resources.c", macos + "/pixel_packets.c", macos + "/image.c"] : []
  if (quads) inputs.push("platform/desktop/quad_art.h", macos + "/image.c", macos + "/image.h", ...modules(translator), ...modules(opener))
  else if (graphics.length) inputs.push(...graphics, "platform/desktop/stage.h", macos + "/image.h", "platform/desktop/packet_resources.h")
  const key = () => digest([...list(macos, /^pixel.*\.(m|plist|h)$/), "tools/pixels/host.mjs", "tools/pixels/tape.mjs", "tools/pixels/build.mjs", ...inputs,
    ...(qa ? [qaHeader] : []), join(lib, "game.a"), join(lib, "game.h"), ...(art ? [art] : [])],
  JSON.stringify([project, version, qa, preview, updates, practice]) + toolchain("xcrun clang --version", "xcrun --show-sdk-version"))
  const name = (qa ? project.title + " Test" : project.display) + ".app"
  const dir = await cached(project, qa ? "qa" : updates ? "updates" : "mac", key, async dir => {
    const bundle = join(dir, name), contents = join(bundle, "Contents"), resources = join(contents, "Resources")
    const include = join(dir, "include"), exe = join(contents, "MacOS", project.title)
    for (const folder of [dirname(exe), resources, include]) mkdirSync(folder, { recursive: true })
    const host = await load("tools/pixels/host.mjs"), codec = await load("tools/pixels/tape.mjs")
    writeFileSync(join(include, "project.h"), host.header(project))
    writeFileSync(join(include, "pixel_tape_format.h"), codec.tapeHeader(project))
    if (quads) {
      const { opened, packetFiles } = await load(opener), code = opened(read(art))
      const files = packetFiles({ ...project, presentation: { ...project.presentation, atlas: undefined } })
      writeFileSync(join(include, "quads_metal.h"), host.shaders({ ...code, metal: await metal(code, files) }))
    }
    if (qa) copyFileSync(here(qaHeader), join(include, "pixel_qa.h"))
    if (art) writeFileSync(join(resources, "game.rpk"), read(art))
    if (recipe) {
      const bytes = read(recipe)
      if (bytes.toString("latin1", 0, 4) !== "icns" || bytes.readUInt32BE(4) !== bytes.length) throw Error(`${recipe} made no ICNS`)
      writeFileSync(join(resources, "Game.icns"), bytes)
    }
    writeFileSync(join(contents, "Info.plist"), fill(join(macos, "pixels.plist"), {
      DISPLAY: escape(project.display), TITLE: project.title, ID: project.id + (updates ? ".updates" : ""), VERSION: String(version),
      ICON: recipe ? "<key>CFBundleIconFile</key><string>Game.icns</string>" : "",
    }))
    // Metal draws the quads. Optimize its window and device code for size without
    // changing the compiled game, the shaders or the CPU rasterizer.
    const optimization = quads ? "-Oz" : "-O3"
    // Export the session so that a finished app can be replayed without opening its window.
    run("xcrun", ["clang", "-std=gnu11", optimization, "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=15.0",
      "-Wl,-dead_strip", "-Wl,-exported_symbol,_rend_*", "-I", include, "-I", lib, ...(qa ? ["-DREND_QA"] : []), ...(preview ? ["-DREND_PREVIEW"] : updates ? ["-DREND_TRIAL"] : []),
      ...(practice ? ["-DREND_TYPED_PRACTICE"] : []),
      ...(project.presentation?.clips ? ["-DREND_CLIPS"] : []),
      ...(quads ? ["-DREND_PACKED", "-DREND_QUADS", "-I", macos, ...graphics] : graphics.length ? ["-DREND_NATIVE", "-DREND_PLAYER", "-DREND_PACKED", "-DGL_SILENCE_DEPRECATION",
        ...(project.renderer === "sprites" ? ["-DREND_SPRITES"] : []),
        ...(project.presentation.largeAtlas ? ["-DREND_LARGE_ATLAS"] : []), ...graphics] : []),
      join(macos, "pixels.m"), join(macos, "pixel_devices.m"), join(lib, "game.a"),
      ...["Cocoa", "QuartzCore", "IOSurface", ...(graphics.length ? [quads ? "Metal" : "OpenGL", "ImageIO", "CoreGraphics"] : []), ...(project.audio ? ["AudioToolbox"] : []), ...(project.pad ? ["IOKit"] : [])]
        .flatMap(name => ["-framework", name]),
      "-lz", "-o", exe])
    run("xcrun", ["strip", "-x", exe])
    rmSync(include, { recursive: true })
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle])
    run("codesign", ["--verify", "--strict", "--deep", bundle])
  })
  return join(dir, name)
}

/** The headless player for a browser. It stays the only authority on a session and its memory. This leaves out its Node
 *  loader and gives Buffer a browser's meaning. */
export function browserMachine() {
  const source = read("tools/pixels/machine.mjs").toString()
  const text = source.slice(source.indexOf("const SEEDED"), source.indexOf("export async function machine")) +
    source.slice(source.indexOf("export function connect"))
  if (!text.startsWith("const SEEDED") || !text.includes("export function connect")) throw Error("Check the simulator adapter")
  return "const Buffer = { from: (...args) => new Uint8ClampedArray(...args) };\n" + text
}
