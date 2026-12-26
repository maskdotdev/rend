// Builds the same session for native, web, portable and headless players. A project comes from
// readGame. Each output lands in .rend/pixels/NAME under a hash of everything that went into it.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { deflateSync } from "node:zlib"
import { tapeScript } from "./tape.mjs"
import { client } from "./host.mjs"
import { mediaFiles, packMedia } from "./media.mjs"
import { embed } from "../lib/embed.mjs"
import { tools as find } from "../lib/tools.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const out = project => join(root, ".rend/pixels", project.name)
const here = file => resolve(root, file)
const read = file => readFileSync(here(file))
const silicon = process.platform === "darwin" && process.arch === "arm64"
const macos = "platform/native/macos", MODULE_LIMIT = 8 << 20, ART_LIMIT = 16 << 20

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
      versions.set(command, execFileSync(name, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }))
    }
    return versions.get(command)
  })])
}
const linker = () => process.env.BLOOD_WASM_LD ||
  (existsSync(here(".rend/llvm/bin/wasm-ld")) ? ".rend/llvm/bin/wasm-ld" : find("wasm-ld")[0])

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

async function blood(project, target, files, tools, developer = false) {
  const session = "tools/pixels/session.mjs", { compile, sources } = await load(session)
  const key = () => digest(["rend", "tools/build-wasm", "tools/pixels/session.blood.in", "tools/pixels/play.blood.in", "tools/pixels/pacing.blood.in", ...modules(session)],
    JSON.stringify([target, project, developer, ...sources(project).files]) + toolchain("./rend blood --version", ...tools()))
  return cached(project, target, key, async dir => {
    await compile(project, dir, target, developer)
    for (const file of files) {
      if (!existsSync(join(dir, file)) || !readFileSync(join(dir, file)).length) throw Error(`The compiler wrote no ${file}`)
    }
  })
}

/** The folder with game.a and game.h. */
export function library(project) {
  return blood(project, "native", ["game.a", "game.h"], () => process.platform === "darwin" ? ["xcrun clang --version"] : [])
}

export async function wasm(project, developer = false, portable = false) {
  const file = join(await blood(project, portable ? "portable" : "web", ["game.wasm"], () => [linker() + " --version"], developer), "game.wasm")
  if (readFileSync(file).length > MODULE_LIMIT) throw Error("game.wasm exceeds 8 MiB")
  return file
}

/** The art and icon that another folder's art.mjs makes for this game, or null. They are made once for each
 *  version of the module, the environment variables it names and the files it read. */
export async function prepared(project, recipe) {
  recipe ??= (await load("tools/art/pack.mjs")).preparation(project.home)
  if (!recipe) return null
  const { from, art, icon } = recipe, module = `examples/${from}/art.mjs`, runner = "tools/art/prepare.mjs"
  if (!existsSync(here(module)) || realpathSync(here(module)) !== join(realpathSync(root), module)) {
    throw Error(`${project.home}/assets/pack.json needs ${module}, in this repository and without links`)
  }
  const code = () => [...modules(module), runner, "tools/art/package-lock.json"]
  const variables = () => [...new Set(code().flatMap(file =>
    [...read(file).toString().matchAll(/\bprocess\.env\.(\w+)/g)].map(([, name]) => name)))].sort()
  const version = () => digest(code(), JSON.stringify(variables().map(name => [name, process.env[name]])) + toolchain())
  const revision = version(), home = join(root, ".rend/art", from, revision), list = join(home, "inputs.json")
  const find = () => {
    try { return join(home, digest(JSON.parse(readFileSync(list, "utf8")))) }
    catch (error) { if (error.code === "ENOENT") return null; throw error }
  }
  let dir = find()
  if (!dir || !existsSync(dir)) {
    mkdirSync(home, { recursive: true })
    const stage = mkdtempSync(join(home, ".build-"))
    try {
      try { run(process.execPath, [runner, module, stage]) }
      catch (error) {
        const names = variables()
        throw Error(`${module} could not make the art for ${project.title}.` +
          (names.length ? ` It reads ${names.join(", ")} from the environment.` : ""), { cause: error })
      }
      if (revision !== version()) throw Error(`${module} changed during the build. Run it again.`)
      renameSync(join(stage, "inputs.json"), list)
      dir = find()
      if (!dir) throw Error(`A file that ${module} read is gone. Run it again.`)
      try { renameSync(stage, dir) }
      catch (error) { if (!existsSync(dir)) throw error }
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  const made = name => {
    const file = join(dir, name)
    if (!existsSync(file) || !lstatSync(file).isFile()) throw Error(`${module} made no ${name}`)
    return file
  }
  return { art: made(art), icon: icon && made(icon) }
}

/** What a host may know about the world of a typed game. See describeWorld in world.mjs. */
export const world = async (project, developer = false) =>
  JSON.parse(readFileSync(join(dirname(await wasm(project, developer)), "world.json"), "utf8"))

/** The path of game.rpk, or null for a game without art. A typed game always has one, for its shaders. */
export async function artwork(project) {
  if (project.renderer === "draw") {
    const key = () => digest(["tools/pixels/media.mjs", ...mediaFiles(project)], JSON.stringify([project.art, project.sounds, project.width, project.height]) + toolchain())
    const dir = await cached(project, "art", key, dir => {
      const bytes = packMedia(project)
      if (bytes.readUInt32LE(0) > ART_LIMIT) throw Error(`The art and sounds of ${project.title} exceed 16 MiB`)
      writeFileSync(join(dir, "game.rpk"), bytes)
    })
    return join(dir, "game.rpk")
  }
  if (!project.art && !project.presentation) return null
  const { pack, artInputs } = await load("tools/art/pack.mjs")
  const source = project.art && (await prepared(project))?.art
  const packets = project.presentation && await load("tools/pixels/packet-art.mjs")
  const atlas = typeof project.presentation?.atlas === "object"
    ? relative(root, (await prepared(project, project.presentation.atlas)).art) : undefined
  const key = () => digest([...(project.art ? artInputs(project, source) : []),
    ...(packets ? [...modules("tools/pixels/packet-art.mjs"), ...packets.packetFiles(project, atlas).inputs] : [])], JSON.stringify(project) + toolchain())
  const dir = await cached(project, "art", key, async dir => {
    const { bytes: original, report } = project.art ? await pack(project, source) : {}
    const bytes = packets ? await packets.packPackets(project, original, atlas) : original
    const size = bytes.length > 4 ? bytes.readUInt32LE(0) : 0
    if (!size || size % 4 || size > ART_LIMIT) throw Error("game.rpk must unpack to whole words and at most 16 MiB")
    writeFileSync(join(dir, "game.rpk"), bytes)
    writeFileSync(join(dir, "sizes.json"), JSON.stringify(report ?? {}, null, 2) + "\n")
  })
  return join(dir, "game.rpk")
}

const pack = data => deflateSync(data, { level: 9 }).toString("base64")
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

// The bundler finds these by their full paths and keeps only what the page uses.
const imports = table => `import { createStage } from ${JSON.stringify(here("platform/web/packets.mjs"))};
${table ? `import * as SOUNDS from ${JSON.stringify(here(table))}; import { createSound } from ${JSON.stringify(here("platform/web/sound.mjs"))}`
    : "const SOUNDS = null, createSound = null"};\n`

// Only the host goes through the bundler. The large binary block stays
// outside the JavaScript parser, both here and in the browser.
function minify(dir, source) {
  const entry = join(dir, "host.mjs"), result = join(dir, "host.min.mjs")
  writeFileSync(entry, source)
  run("bun", ["--no-env-file", "build", entry, "--target=browser", "--format=esm", "--minify", "--outfile", result])
  const script = readFileSync(result, "utf8").replace(/<\/script/gi, "<\\/script")
  rmSync(entry)
  rmSync(result)
  return script
}

// The two offline payloads are independent. A verifier can unpack the code
// and assets without running any page script.
function bootstrap(source) {
  return `try{
const bytes=Uint8Array.from(atob("${pack(Buffer.from(source))}"),c=>c.charCodeAt(0))
const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))
const child=document.createElement("script")
child.type="module"
child.textContent=await new Response(stream).text()
document.body.append(child)
}catch(e){const o=document.getElementById("failure");o.hidden=false;o.textContent=String(e)}`
}

export async function web(project, { demo = false, tape = null, rematch = false, preview = false } = {}) {
  if (demo && !project.demo) throw Error(`${project.title} has no demo`)
  find("bun")
  const module = await wasm(project), art = await artwork(project)
  const typed = project.renderer === "draw", table = project.sounds?.table
  const host = "platform/web/pixels.mjs", page = typed ? "platform/web/packets.html" : "platform/web/pixels.html"
  const helpers = ["platform/web/unpack.mjs"], about = typed && await world(project)
  const adapter = "platform/web/packet-presenter.mjs"
  // Only a typed game brings the buttons on a touch screen and the sounds made from its table.
  const parts = typed ? [...modules("platform/web/packets.mjs"), "platform/web/sound.mjs", "platform/web/packets.css", ...(table ? modules(table) : [])]
    : project.presentation ? [...modules(adapter)] : []
  const key = () => digest([host, page, ...parts, "tools/pixels/tape.mjs", "tools/pixels/host.mjs", "platform/web/pixel-tape.mjs", ...helpers, "tools/pixels/build.mjs", "tools/lib/embed.mjs", module, ...(art ? [art] : [])],
    JSON.stringify([project, demo, rematch, tape && pack(tape), preview]) + toolchain("bun --version"))
  const name = project.title + ".html"
  const dir = await cached(project, "page", key, async dir => {
    const code = deflateSync(read(module), { level: 9 })
    const payload = Buffer.concat(art ? [code, read(art)] : [code])
    const sounds = table ? await load(table) : {}
    const settings = typed ? client(project, about, sounds.reads) : client(project)
    const present = typed ? imports(table) : project.presentation ? `import { packetPresenter } from ${JSON.stringify(here(adapter))}\n` : ""
    const script = present + tapeScript(settings.words === project.words ? project : { ...project, words: settings.words }) + helpers.map(file => read(file).toString().replace(/^export /gm, "")).join("\n") + "\n" + fill(host, {
      PACKETS: String(!!project.presentation), FRAME: String(project.frameWords ?? project.width * project.height),
      SPRITES: String(project.renderer === "sprites"), LARGE: String(!!project.presentation?.largeAtlas),
      DRAW: String(typed), PREVIEW: String(preview), AUDIO: String(!!project.audio), SAVES: String(!!project.save), PAD: String(!!settings.pad), TOUCH: String(!!settings.touch),
      PROJECT: JSON.stringify(settings), DEMO: String(Number(demo)), TAPE: tape ? pack(tape) : "",
      CODE: String(code.length), LENGTH: String(payload.length), REMATCH: String(Number(rematch)),
    })
    writeFileSync(join(dir, name), fill(page, {
      DISPLAY: escape(project.display), DESCRIPTION: escape(project.description),
      WIDTH: String(project.width), HEIGHT: String(project.height),
      ASPECT: String(+(100 * project.width / project.height).toFixed(6)),
      HOST: bootstrap(minify(dir, script)), GAME: embed(payload),
      ...(typed && { STYLE: read("platform/web/packets.css").toString().replace(/\/\*[^]*?\*\//g, "").replace(/\s+/g, " ").trim() }),
    }))
  })
  return join(dir, name)
}

export async function native(project, { qa = false, version = 1, qaHeader, preview = false, updates = false } = {}) {
  if (!silicon) throw Error(`${project.title} for Mac requires macOS 15 on Apple silicon. Build the web player here.`)
  if (qa !== Boolean(qaHeader)) throw Error("A QA build needs both qa and qaHeader")
  if ([qa, preview, updates].filter(Boolean).length > 1) throw Error("Choose only one of QA, preview and updates")
  if (!Number.isInteger(version) || version < 1 || version > 99999999) throw Error("version must be from 1 to 99999999")
  const lib = await library(project), art = await artwork(project)
  const recipe = project.icon && ((await prepared(project))?.icon ?? join(project.home, "assets/icon.icns"))
  const inputs = recipe ? [recipe] : []
  const graphics = project.presentation ? ["platform/desktop/draw.c", "platform/desktop/packet_resources.c", macos + "/pixel_packets.c", macos + "/image.c"] : []
  if (graphics.length) inputs.push(...graphics, "platform/desktop/stage.h", macos + "/image.h", "platform/desktop/packet_resources.h")
  const key = () => digest([...list(macos, /^pixel.*\.(m|plist|h)$/), "tools/pixels/host.mjs", "tools/pixels/tape.mjs", "tools/pixels/build.mjs", ...inputs,
    ...(qa ? [qaHeader] : []), join(lib, "game.a"), join(lib, "game.h"), ...(art ? [art] : [])],
  JSON.stringify([project, version, qa, preview, updates]) + toolchain("xcrun clang --version", "xcrun --show-sdk-version"))
  const name = (qa ? project.title + " Test" : project.display) + ".app"
  const dir = await cached(project, qa ? "qa" : updates ? "updates" : "mac", key, async dir => {
    const bundle = join(dir, name), contents = join(bundle, "Contents"), resources = join(contents, "Resources")
    const include = join(dir, "include"), exe = join(contents, "MacOS", project.title)
    for (const folder of [dirname(exe), resources, include]) mkdirSync(folder, { recursive: true })
    const host = await load("tools/pixels/host.mjs"), codec = await load("tools/pixels/tape.mjs")
    writeFileSync(join(include, "project.h"), host.header(project))
    writeFileSync(join(include, "pixel_tape_format.h"), codec.tapeHeader(project))
    if (qa) copyFileSync(here(qaHeader), join(include, "pixel_qa.h"))
    if (art) writeFileSync(join(resources, "game.rpk"), read(art))
    if (recipe) {
      const icon = read(recipe)
      if (icon.toString("latin1", 0, 4) !== "icns" || icon.readUInt32BE(4) !== icon.length) throw Error(`${recipe} made no ICNS`)
      writeFileSync(join(resources, "Game.icns"), icon)
    }
    writeFileSync(join(contents, "Info.plist"), fill(join(macos, "pixels.plist"), {
      DISPLAY: escape(project.display), TITLE: project.title, ID: project.id + (updates ? ".updates" : ""), VERSION: String(version),
      ICON: recipe ? "<key>CFBundleIconFile</key><string>Game.icns</string>" : "",
    }))
    // Export the session so that a finished app can be replayed without opening its window.
    run("xcrun", ["clang", "-std=gnu11", "-O3", "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=15.0",
      "-Wl,-dead_strip", "-Wl,-exported_symbol,_rend_*", "-I", include, "-I", lib, ...(qa ? ["-DREND_QA"] : []), ...(preview ? ["-DREND_PREVIEW"] : updates ? ["-DREND_TRIAL"] : []),
      ...(graphics.length ? ["-DREND_NATIVE", "-DREND_PLAYER", "-DREND_PACKED", "-DGL_SILENCE_DEPRECATION",
        ...(project.renderer === "sprites" ? ["-DREND_SPRITES"] : []),
        ...(project.presentation.largeAtlas ? ["-DREND_LARGE_ATLAS"] : []), ...graphics] : []),
      join(macos, "pixels.m"), join(macos, "pixel_devices.m"), join(lib, "game.a"),
      ...["Cocoa", "QuartzCore", "IOSurface", ...(graphics.length ? ["OpenGL", "ImageIO", "CoreGraphics"] : []), ...(project.audio ? ["AudioToolbox"] : []), ...(project.pad ? ["IOKit"] : [])]
        .flatMap(name => ["-framework", name]),
      "-lz", "-o", exe])
    run("xcrun", ["strip", "-x", exe])
    rmSync(include, { recursive: true })
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle])
    run("codesign", ["--verify", "--strict", "--deep", bundle])
  })
  return join(dir, name)
}
