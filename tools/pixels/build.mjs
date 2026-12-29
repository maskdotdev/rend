// Builds the same session for native, web, portable and headless players. A project comes from
// readGame. Each output lands in .rend/pixels/NAME under a hash of everything that went into it.
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { deflateSync, inflateSync } from "node:zlib"
import { streamFiles, streamSources, policyFile, detailFile, presenterFiles, uploadFile, blockFile, restoreFile, inflateFile } from "./stream.mjs"
import { tapeScript } from "./tape.mjs"
import { client, extras } from "./host.mjs"
import { embed, OPEN } from "../lib/embed.mjs"
import { natives, windows } from "../lib/natives.mjs"
import { compilerStamp, tools as find } from "../lib/tools.mjs"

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
      const answer = execFileSync(name, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] })
      versions.set(command, command === "./rend blood-path" ? compilerStamp(answer.trim()) : answer)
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

// Only authoring tools link these programs. Reuse the same immutable build
// cache as the game, with the generator's sources and compiler as inputs.
const generatorFiles = name => list(`examples/${name}/art`, /\.blood$/)
export async function artGenerator(name) {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw Error("Invalid generator name")
  const key = () => digest(["rend", "workspace.blood", "package.lock", ...generatorFiles(name)], toolchain("./rend blood-path"))
  const dir = await cached({ name, title: name + " artwork" }, "generator", key, out => {
    run("./rend", ["blood", "build", name + "_art.main", "--release", "-o", join(out, "draw")])
  })
  return join(dir, "draw")
}

const described = ({ typed }) => typed ? ["world.json"] : []

async function blood(project, target, files, tools, developer = false, outside = {}) {
  const session = "tools/pixels/session.mjs", { compile, sources, players } = await load(session)
  const libraries = Object.entries(outside).filter(([name]) => name !== "PATH").map(([, value]) => value) // a path only finds tools
  const stream = project.pictures && !["portable", "web"].includes(target)
  const adaptive = project.pictures?.residencyMiB
  const key = () => digest(["rend", "tools/build-wasm", "tools/pixels/session.blood.in", ...modules(session),
    ...(stream ? streamFiles : []), ...(stream && adaptive ? [policyFile, detailFile] : []), ...(adaptive ? presenterFiles(target) : []),
    ...(stream && project.pictures.blocks ? [blockFile] : []), ...(stream && project.pictures.bake ? [restoreFile] : []), ...(developer === "press" ? [players] : [])],
    JSON.stringify([target, project, developer, ...libraries, ...sources(project).files]) + toolchain("./rend blood-path", ...tools()))
  return cached(project, target, key, async dir => {
    await compile(project, dir, target, developer)
    for (const file of files) {
      if (!existsSync(join(dir, file)) || !readFileSync(join(dir, file)).length) throw Error(`The compiler wrote no ${file}`)
    }
  })
}

/** The folder with game.h and the game in machine code, as game.a for this computer or for a device in natives.mjs. */
export function library(project, target = "native") {
  const device = natives[target]
  return blood(project, target, [device ? device.file : "game.a", "game.h", ...described(project)],
    () => process.platform === "darwin" ? ["xcrun clang --version"] : [], false, device ? device.env() : {})
}

/** The path of game.wasm. `developer` is true for inspection in the browser. Use headless for local tools. */
export async function wasm(project, developer = false, portable = false) {
  const file = join(await blood(project, portable ? "portable" : "web", ["game.wasm", ...described(project)], () => [linker() + " --version"], developer), "game.wasm")
  if (readFileSync(file).length > MODULE_LIMIT) throw Error("game.wasm exceeds 8 MiB")
  return file
}

/** Local commands share one inspection module, including the inputs needed by check and devices.
 *  The site uses wasm(project, true) to leave those players out of its download. */
export const headless = project => wasm(project, "press")

/** The CPU renderer of the quad list as a Wasm module. No game goes into it, so all of them share one. */
export async function quadModule() {
  const files = ["rend", "tools/build-wasm", "tools/pixels/build.mjs", ...["engine", "platform/quads"].flatMap(home =>
    [`${home}/package.blood`, ...list(`${home}/src`, /(?<!_tests)\.blood$/)])]
  const key = () => digest(files, toolchain("./rend blood-path", linker() + " --version"))
  const dir = await cached({ name: "quads", title: "The quad renderer" }, "web", key, async dir =>
    run("./tools/build-wasm", ["quads.draw", join(dir, "quads.wasm")]))
  return join(dir, "quads.wasm")
}

// The scalar variant runs on hosts without a Blood machine-code target.
// The standalone native variant is for the SDL verification harness.
export async function streamModule(target = "scalar", blocks = false, baked = false, adaptive = false) {
  const intel = target === "macos-x64", win = target === "windows-arm64", native = target !== "scalar"
  const ld = native ? null : linker()
  const tools = intel ? ["xcrun clang --version", "xcrun --show-sdk-path"] : native ? [] : [ld + " --version"]
  const env = win ? windows("aarch64") : {}
  const inputs = win ? ["tools/lib/natives.mjs", "tools/lib/mingw.sh"] : []
  const key = () => digest(["rend", "tools/pixels/build.mjs", "tools/pixels/stream.mjs", ...inputs, ...streamFiles, ...(adaptive ? [policyFile, detailFile, uploadFile] : []), ...(blocks ? [blockFile] : []), ...(baked ? [restoreFile] : [])],
    toolchain("./rend blood-path", ...tools) + (env.LIB ?? ""))
  const file = intel ? "stream.dylib" : win ? "stream.dll" : native ? "decode.a" : "decode.wasm"
  const dir = await cached({ name: "image_stream", title: "Stream decoder" }, target, key, dir => {
    const cwd = join(dir, "build")
    mkdirSync(join(cwd, "src"), { recursive: true })
    writeFileSync(join(cwd, "workspace.blood"), 'Workspace { members: ["."] }')
    writeFileSync(join(cwd, "package.blood"), 'Package { name: "image_stream", caps: [], entry: "image_stream.unpack", ffi: Ffi { symbols: ["rend_*"] } }')
    if (adaptive) writeFileSync(join(cwd, "src/upload.blood"), read(uploadFile).toString()
      .replace(/^pub fn detail_wait\(/m, '@export("rend_detail_wait")\npub fn detail_wait(')
      .replace(/^pub fn upload\(/m, '@export("rend_upload")\npub fn upload('))
    for (const [name, source] of streamSources(blocks, baked, adaptive)) {
      writeFileSync(join(cwd, name), source.replace(/^pub fn residency\(/m, '@export("rend_residency")\npub fn residency(')
        .replace(/^pub fn detail\(/m, '@export("rend_detail")\npub fn detail(')
        .replace(/^pub fn unpack\(/m, '@export("rend_unstrip")\npub fn unpack(')
        .replace(/^pub fn blocks\(/m, '@export("rend_blocks")\npub fn blocks('))
    }
    const compiler = execFileSync("./rend", ["blood-path"], { cwd: root, encoding: "utf8" }).trim()
    // Blood supports dynamic libraries on Intel Macs. Resolve cross-unit
    // relocations with full LTO before linking the Mach-O image.
    const emit = intel ? ["--emit", "cdylib", "--target", "x86_64-apple-macosx12.0", "--lto", "full"] :
      win ? ["--emit", "cdylib", "--target", "aarch64-pc-windows-msvc"] : ["--emit", "staticlib"]
    const options = native ? [...emit, "--rt-prefix", "game", "--emit-header", join(dir, "game.h")] :
      ["--target", "wasm32-unknown-unknown", "--emit", "cdylib"]
    execFileSync(compiler, ["build", "image_stream.unpack", "--release", "--opt", "3", ...options, "-o", join(dir, file)],
      { cwd, stdio: ["ignore", 2, 2], env: native ? { ...process.env, ...env } :
        { ...process.env, BLOOD_CPU: "-mno-simd128", BLOOD_WASM_LD: existsSync(here(ld)) ? here(ld) : ld } })
    if (intel) execFileSync("xcrun", ["install_name_tool", "-id", "@executable_path/../Frameworks/stream.dylib", join(dir, file)])
    rmSync(cwd, { recursive: true })
  })
  return join(dir, file)
}

// The worker lives outside the game. Only streamed color pages need this kernel.
export async function stripModule(blocks = false, baked = false, adaptive = false) {
  const source = "platform/web/strip", ld = linker()
  const shared = "tools/export/projects/src/packet_levels.blood"
  const key = () => digest(["rend", "tools/pixels/build.mjs", shared, ...(adaptive ? [detailFile] : []), ...(blocks ? [blockFile] : []), ...(baked ? [inflateFile, restoreFile] : []), ...list(source, /\.blood$/)],
    toolchain("./rend blood-path", ld + " --version"))
  const dir = await cached({ name: "strips", title: "Picture strips" }, "web", key, dir => {
    const cwd = join(dir, "build")
    for (const file of list(source, /\.blood$/)) {
      const target = join(cwd, relative(source, file))
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(here(file), target)
    }
    if (adaptive) {
      writeFileSync(join(cwd, "src/detail.blood"), read(detailFile).toString().replace("namespace image_stream", "namespace strip")
        .replace(/^pub fn detail\(/m, '@export("rend_detail")\npub fn detail('))
    }
    if (blocks) {
      writeFileSync(join(cwd, "src/blocks.blood"), read(blockFile).toString().replace("namespace projects", "namespace strip")
        .replace("pub fn blocks(", '@export("blocks")\npub fn blocks('))
    }
    if (baked) {
      for (const file of [inflateFile, restoreFile]) {
        writeFileSync(join(cwd, "src", file.split("/").at(-1)), read(file).toString().replace("namespace image_stream","namespace strip"))
      }
      writeFileSync(join(cwd, "src/gpu.blood"), `namespace strip
@export("unbake")
pub fn unbake(data: [u8], mut out: [u32], w: u32, h: u32, expand: u32, crc: u32) -> u32 {
    if w == 0 || h == 0 || w > 4096 || h > 4096 || std.hash.crc32(data) != crc { return 0 }
    baked_strip(data, mut out, w.to_u64(), h.to_u64(), expand, 17)
}
`)
    }
    writeFileSync(join(cwd, "src/levels.blood"), read(shared).toString().replace("namespace projects", "namespace strip"))
    const compiler = execFileSync("./rend", ["blood-path"], { cwd: root, encoding: "utf8" }).trim()
    execFileSync(compiler, ["build", "strip.convert", "--release", "--target", "wasm32-unknown-unknown",
      "--emit", "cdylib", "-o", join(dir, "strip.wasm")], { cwd, stdio: ["ignore", 2, 2],
      env: { ...process.env, BLOOD_WASM_LD: existsSync(here(ld)) ? here(ld) : ld } })
    rmSync(cwd, { recursive: true })
  })
  return join(dir, "strip.wasm")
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
  const code = () => {
    const files = modules(module)
    for (const source of generatorFiles(from)) files.add(source)
    if (files.has("tools/art/palette.mjs")) {
      for (const name of ["packet_palette", "packet_empty", "packet_bytes"]) files.add(`tools/export/projects/src/${name}.blood`)
    }
    if (files.has("tools/art/fonts.mjs")) {
      files.add("package.lock")
      files.add("tools/art/fonts/package.blood")
      for (const file of readdirSync(here("tools/art/fonts/src")))
        if (file.endsWith(".blood")) files.add("tools/art/fonts/src/" + file)
      for (const name of ["woff", "ttf", "glyph", "kern", "distance", "letters", "bytes"]) files.add(`tools/export/projects/src/packet_${name}.blood`)
    }
    if (files.has("tools/art/png.mjs")) {
      for (const name of ["packet_filter", "packet_bytes", "packet_rows", "texture"]) files.add(`tools/export/projects/src/${name}.blood`)
    }
    if (files.has("tools/art/squares.mjs")) {
      for (const name of ["packet_empty", "packet_page", "packet_webp"]) files.add(`tools/export/projects/src/${name}.blood`)
    }
    if (files.has("tools/art/pack.mjs")) {
      for (const name of ["packet", "packet_bytes", "packet_webp", "packet_vp", "packet_vp_kernel", "packet_rows", "packet_vp_tables", "packet_fonts", "packet_ttf", "packet_recipe", "packet_fit", "packet_smooth", "texture", "packet_cells", "packet_cue", "packet_rans", "packet_tiles", "packet_plate", "packet_prepared"]) {
        files.add(`tools/export/projects/src/${name}.blood`)
      }
    }
    return [...files, runner, "tools/art/package-lock.json"]
  }
  // A recipe may import artGenerator. Toolchain settings are already
  // keyed below. Stop the environment scan at the build host so a PATH
  // lookup in a platform linker cannot invalidate unrelated artwork.
  // Keep hashing all source bytes, including the host, in code().
  const variables = () => {
    const host = "tools/pixels/build.mjs"
    const recipe = modules(module, new Set([host]))
    recipe.delete(host)
    return [...new Set([...recipe].flatMap(file =>
      [...read(file).toString().matchAll(/\bprocess\.env\.(\w+)/g)].map(([, name]) => name)))].sort()
  }
  const version = () => digest(code(), JSON.stringify([project.renderer, variables().map(name => [name, process.env[name]])]) + toolchain())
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
      try { run(process.execPath, [runner, module, stage, project.renderer ?? ""]) }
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

/** The project with the size of its world, which only the compiler knows for a typed one, and the layout and fields
 *  that describeWorld in world.mjs found. `dir` names the folder of a build that exists already. */
export async function sized(project, dir) {
  if (!project.typed || project.layout) return project
  return { ...project, ...JSON.parse(readFileSync(join(dir ?? dirname(await wasm(project)), "world.json"), "utf8")) }
}

/** The path of game.rpk, or null for a game without art. */
export async function artwork(project) {
  if (!project.art && !project.presentation) return null
  const { pack, artInputs } = await load("tools/art/pack.mjs")
  const source = project.art && (await prepared(project))?.art
  const packets = project.presentation && await load("tools/pixels/packet-art.mjs")
  const atlas = project.presentation?.atlas?.from
    ? relative(root, (await prepared(project, project.presentation.atlas)).art) : undefined
  const key = () => digest([...(project.art ? artInputs(project, source) : []),
    ...(project.art ? ["tools/export/projects/src/packet_prepared.blood", "tools/export/resolver.mjs"] : []),
    ...(packets ? [...modules("tools/pixels/packet-art.mjs"), ...packets.packingSources(), ...packets.packetFiles(project, atlas).inputs] : [])], JSON.stringify(project) + toolchain())
  const dir = await cached(project, "art", key, async dir => {
    const { bytes: original, report } = project.art ? await pack(project, source, join(dir, "game.rpk")) : {}
    const bytes = packets ? await packets.packPackets(project, original, atlas, dir) : original
    const size = bytes.length > 4 ? bytes.readUInt32LE(0) : 0
    if (!size || size % 4 || size > ART_LIMIT) throw Error("game.rpk must unpack to whole words and at most 16 MiB")
    if (!packets && !source) writeFileSync(join(dir, "game.rpk"), bytes)
    writeFileSync(join(dir, "sizes.json"), JSON.stringify(report ?? {}, null, 2) + "\n")
  })
  return join(dir, "game.rpk")
}

/** The recordings that a table of sounds plays, as a list of names and sizes before their bytes. */
function recorded({ sounds }) {
  const parts = Object.entries(sounds.recordings).map(([name, file]) => [name, read(file)])
  const list = Buffer.from(JSON.stringify(parts.map(([name, data]) => [name, data.length]))), head = Buffer.alloc(4)
  head.writeUInt32LE(list.length)
  return deflateSync(Buffer.concat([head, list, ...parts.map(([, data]) => data)]), { level: 9 })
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

// Only the host goes through the bundler. The large binary block stays
// outside the JavaScript parser, both here and in the browser.
function minify(dir, source, flags = {}) {
  const entry = join(dir, "host.mjs"), result = join(dir, "host.min.mjs")
  writeFileSync(entry, source)
  run("bun", ["--no-env-file", "build", entry, "--target=browser", "--format=esm", "--minify",
    ...Object.entries(flags).flatMap(([key, value]) => ["--define", "import.meta." + key + "=" + value]), "--outfile", result])
  const script = readFileSync(result, "utf8").replace(/<\/script/gi, "<\\/script")
  rmSync(entry)
  rmSync(result)
  return script
}

// The two offline payloads are independent. A verifier can unpack the code
// and assets without running any page script. See pageHost in tools/lib/embed.mjs.
function bootstrap(program, opening) {
  // Start decompressing before the parser reaches inline pictures. Open
  // the real canvas in parallel. The player gets this same context back
  // from getContext, with the same readback policy for tests.
  const launch = opening ? `const decoded=new Response(stream).text();
const canvas=document.getElementById("game")
if(!(${opening.workerDisplay})(canvas))(${opening.context})(canvas,[location.search,location.hash].some(s=>new URLSearchParams(s.slice(1)).has("test")))
child.textContent=await decoded
if(document.readyState==="loading")await new Promise(r=>document.addEventListener("DOMContentLoaded",r,{once:true}))` :
    "child.textContent=await new Response(stream).text()"
  const start = opening ? `const tag=document.getElementById("decoder")
try{
(${opening.start})(tag)` : "try{"
  const body = `${start}
const host=document.getElementById("host")
const bytes=(${OPEN})(host.textContent).slice(0,${program.length})
host.remove()
const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))
const child=document.createElement("script")
child.type="module"
${launch}
document.body.append(child)
}catch(e){${opening ? "tag.close?.();" : ""}const o=document.getElementById("failure");o.hidden=false;o.textContent=String(e)}`
  const host = `<script type="application/octet-stream" id="host">${embed(program)}</script>\n`
  return host + (opening ? `<script type="application/octet-stream" id="decoder">${opening.code}</script>\n<script>(async()=>{${body}})()</script>\n` : `<script type="module">\n${body}\n</script>`)
}

// A served page gets paths. An offline page has one non-executable element per piece, read only when needed.
async function musicFor(project, beside) {
  const recipe = "tools/pixels/music.mjs", { cut, pulse } = await load(recipe)
  const tracks = [], inline = []
  for (const track of project.music.tracks) {
    const { file, volume, loopStart, loopEnd } = track
    const key = () => digest([recipe, file], JSON.stringify([loopStart, loopEnd]))
    const folder = await cached(project, "music", key, async dir => {
      writeFileSync(join(dir, "track.json"), JSON.stringify(cut({ ...track, file: here(file) }, dir)))
    })
    const { repeat, lengths } = JSON.parse(read(join(folder, "track.json")))
    tracks.push({ volume, repeat, parts: lengths.map((frames, i) => {
      const path = join(folder, i + ".mp3")
      if (beside) return [beside(read(path), ".mp3"), frames]
      const id = inline.length
      inline.push(`<script type="audio/mpeg" id="music${id}">${read(path).toString("base64")}</script>\n`)
      return [id, frames]
    }) })
  }
  return { settings: { fade: project.music.fade, tracks, pulse: pulse() }, html: inline.join("") }
}

// Puts files next to a page under names that change with their contents. A page that stays open across an edit can
// still ask for its old ones.
function besidePage(folder) {
  mkdirSync(join(folder, "files"), { recursive: true })
  return (bytes, extension) => {
    const path = "files/" + createHash("sha256").update(bytes).digest("hex").slice(0, 24) + extension
    if (!existsSync(join(folder, path))) writeFileSync(join(folder, path), bytes)
    return path
  }
}

export async function picturePaths(project, beside = besidePage(out(project)), previews, areas) {
  const { pictureBytes, pictureArea } = await load("tools/pixels/packet-art.mjs")
  const { files, fonts } = project.pictures
  if (project.pictures.bake) {
    const { webGpuPage } = await load("tools/pixels/lossless.mjs")
    return files.map((file, i) => {
      const raw = pictureBytes(file)
      if (areas) areas.push(pictureArea(file, raw))
      let bytes = webGpuPage(raw, project.pictures.bake, !!previews)
      if (previews && bytes.toString("ascii", 0, 4) === "RMP1") {
        const end = 24 + bytes.readUInt32LE(16)
        previews[i] = beside(bytes.subarray(0, end), ".mip", i)
        bytes = bytes.subarray(end)
      }
      return beside(bytes, bytes.readUInt32LE(0) === 0x32495052 ? ".rpi" : extname(file))
    })
  }
  if (!fonts) return files.map(file => beside(pictureBytes(file), extname(file)))
  const { fontPage, maskEncoder } = await load("tools/pixels/lossless.mjs")
  const key = maskEncoder()
  return files.map(file => beside(fontPage(pictureBytes(file), key), ".r8"))
}

export function serveFile(project, path, res) {
  if (!project || !/^files\/[a-f0-9]{24}\.(png|webp|mp3|r8|rpi|mip)$/.test(path)) return false
  const file = join(out(project), path)
  if (!existsSync(file) || !lstatSync(file).isFile()) return false
  const type = { ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg", ".r8": "application/octet-stream", ".rpi": "application/octet-stream", ".mip": "application/octet-stream" }[extname(path)]
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" }).end(read(file))
  return true
}

export async function web(project, { demo = false, tape = null, rematch = false, at, preview = false, playtest = false,
  pace = false, online = false } = {}) {
  if (demo && !project.demo) throw Error(`${project.title} has no demo`)
  find("bun")
  const practice = !!(project.typed && rematch)
  if (practice && (!tape || demo || preview || playtest || pace || online)) throw Error("Practice needs a standalone recording")
  if (practice && at !== undefined && (!Number.isSafeInteger(at) || at < 0 || at >= 0xffffffff)) throw Error("Invalid practice index")
  const module = await wasm(practice ? { ...project, typedPractice: true } : project)
  const art = await artwork(project), { typed, sounds, music, vibration, buttons, presentation, reader } = project
  project = await sized(project, dirname(module))
  const host = "platform/web/pixels.mjs", page = "platform/web/pixels.html"
  const helpers = ["platform/web/unpack.mjs"], pads = Object.keys(buttons ?? {}).length > 0
  // Only what a game asks for enters its page. The bundler finds these by their paths from the build folder, because
  // it counts the letters of a path when it shortens names. A full path would put the checkout into the page's bytes.
  const adapter = "platform/web/packet-presenter.mjs", cover = "platform/web/overlay", hearing = "platform/web/event-sound.mjs"
  const { messages, screen, fingers, typing, pictures } = project
  const settingsPanel = !!(music || vibration)
  const data = sounds?.table.endsWith(".json") // the bundler reads it, and nothing in it runs
  const stage = (reader ? ", #reader" : "") + (typing ? ", #fields" : "")
  const styles = [...(typed || pads ? [cover + ".css"] : []), ...(typed ? ["platform/web/hints.css"] : []),
    ...(pads ? ["platform/web/pads.css"] : []), ...(settingsPanel ? ["platform/web/settings.css"] : []), ...(reader ? ["platform/web/reader.css"] : []),
    ...(typing ? ["platform/web/typing.css"] : []), ...(screen ? ["platform/web/screen.css"] : []),
    ...(screen && pads ? ["platform/web/screen-pads.css"] : [])]
  const progressive = pictures?.mipFirst && !preview
  const adaptive = !!(progressive && pictures.residencyMiB)
  const baked = presentation?.blocks && !preview
  // A preview can gain pages or custom shaders while running. A fixed player
  // only needs the readers for the artwork bundled with it.
  const directories = Array.isArray(presentation?.atlas) || Array.isArray(presentation?.background)
  let arrange = preview ? "materials" : ""
  if (!preview && presentation?.quads && presentation.fragment) {
    const { source } = await load("tools/pixels/presentation.mjs")
    const text = presentation.fragment.map(file => read(source(project.home, file)).toString()).join("\n")
    arrange = /^#define REND_ORDERED 1$/m.test(text) && !/^#define REND_SPLIT /m.test(text) ? "orderedMaterials" : "materials"
  }
  const quads = `{ ${preview || directories ? "pagedPresenter" : "singlePagePresenter"} as quadPresenter, quadContext${arrange && ", " + arrange} }`
  // Only a fixed single-page export can assume exactly one decoded background.
  // The preview may replace the whole renderer recipe while a game is running.
  const flags = presentation?.quads ? {
    rendBackgrounds: !!preview || directories, rendClips: !!preview || !!presentation.clips,
    rendMaterials: !!arrange, rendPictures: !!pictures,
    rendVariants: adaptive, rendBaked: !!baked,
  } : {}
  const imports = [[baked, "{ bakedAtlas }", "platform/web/baked.mjs"], [presentation && !presentation.quads, `{ packetPresenter }`, adapter], [presentation?.quads, quads, "platform/web/quads.mjs"], [presentation?.quads, `{ followDisplay }`, "platform/web/display.mjs"],
    [adaptive, "{ firstFrame }", "platform/web/opening.mjs"],
    [typed, `{ createHints }`, cover + ".mjs"], [pads, `{ createPads }`, cover + ".mjs"], [pads, `{ createButtons }`, "platform/web/buttons.mjs"],
    [playtest, `{ createWitness }`, "platform/web/playtest.mjs"], [pace, `{ createPace }`, "platform/web/pace.mjs"], [sounds, `{ createEventSound }`, hearing], [sounds, data ? "SOUNDS" : "* as SOUNDS", sounds?.table],
    [settingsPanel, `{ createSettings }`, "platform/web/settings.mjs"], [music, `{ createMusic }`, "platform/web/music.mjs"],
    [vibration, `{ createVibration }`, "platform/web/vibration.mjs"], [reader, `{ createReader }`, "platform/web/reader.mjs"],
    [fingers, `{ trackFingers }`, "platform/web/fingers.mjs"],
    [project.wheel, `{ trackWheel }`, "platform/web/wheel.mjs"],
    [typing, `{ createForm }`, "platform/web/typing.mjs"],
    [pictures, pictures?.fonts ? "{ createMasks as createPictures }" : adaptive ? "{ createAdaptive as createPictures, primePictures }" : progressive ? "{ createProgressive as createPictures }" : pictures?.bake ? "{ createBaked as createPictures }" : "{ createPictures }", "platform/web/pictures.mjs"], [online, `{ openFile }`, "platform/web/files.mjs"],
    [screen, `{ followScreen }`, "platform/web/screen.mjs"],
    [project.save?.words, `{ openCheckpoints }`, "platform/web/checkpoints.mjs"],
    [messages?.server, `{ createServer }`, "platform/web/facts.mjs"],
    [messages, `{ createMessages }`, "platform/web/messages.mjs"], [messages?.adapter, `{ connect as connectMessages }`, messages?.adapter],
    [messages?.connection, `{ withConnection }`, "platform/web/connection.mjs"]].filter(([asked]) => asked)
  const parts = [...imports.flatMap(([,, file]) => [...modules(file)]), ...styles, ...Object.values(sounds?.recordings ?? {})]
  const pages = presentation?.quads && await load("tools/pixels/lossless.mjs")
  if (pages) parts.push("tools/pixels/machine.mjs", "tools/pixels/lossless.mjs")
  else if (messages?.server) parts.push("tools/pixels/machine.mjs")
  const strips = pictures && !pictures.fonts && await stripModule(pictures.blocks, pictures.bake, adaptive)
  if (strips) parts.push(strips)
  if (pictures) parts.push(...pictures.files)
  if (music) {
    parts.push("tools/pixels/music.mjs")
    for (const { file } of music.tracks) {
      if (!existsSync(here(file)) || !lstatSync(here(file)).isFile() || realpathSync(here(file)) !== here(file)) {
        throw Error(`Supply a music file at ${file} without links.`)
      }
      parts.push(file)
    }
  }
  const key = () => digest([host, page, ...new Set(parts), "tools/pixels/tape.mjs", "tools/pixels/host.mjs", "platform/web/pixel-tape.mjs", ...helpers, "tools/pixels/build.mjs", "tools/lib/embed.mjs", module, ...(art ? [art] : [])],
    JSON.stringify([project, demo, rematch, ...(practice ? [at] : []), tape && pack(tape), preview, ...(playtest ? ["playtest"] : []), ...(pace ? ["pace"] : []), ...(online ? ["online"] : []), ...(pages ? [pictures?.fonts ? pages.maskEncoder() : pages.encoder()] : []), ...(pictures?.bake || presentation?.blocks ? [pages.bakeKey()] : [])]) + toolchain("bun --version"))
  const name = project.title + ".html"
  const dir = await cached(project, "page", key, async dir => {
    const code = deflateSync(read(module), { level: 9 }), images = !art ? Buffer.alloc(0) : pages ? pages.lighter(read(art)) : read(art)
    const pieces = [code, ...(art ? [images] : []), ...(sounds ? [recorded(project)] : [])], payload = Buffer.concat(pieces)
    const beside = online ? besidePage(dir) : (preview || playtest) && besidePage(out(project))
    const first = online ? pieces.map(bytes => [beside(bytes, ".bin"), bytes.length]) : []
    const settings = { ...client(project), vibration, settings: project.settings, ...((typed || pads || sounds) && extras(project, sounds && !data ? (await load(sounds.table)).reads : undefined)) }
    if (presentation?.quads) {
      // Keep the missing-capability diagnostics. These two require an enabled feature.
      const { drawErrors } = await load("tools/pixels/machine.mjs")
      settings.drawErrors = { ...drawErrors }
      if (!preview && !pictures) delete settings.drawErrors[6] // empty picture place
      if (!preview && !presentation.clips) delete settings.drawErrors[5] // clip box limit
    }
    if (messages?.server) settings.askErrors = (await load("tools/pixels/machine.mjs")).askErrors
    let inline = ""
    if (pictures) {
      const { files, ...options } = pictures
      if (strips && !adaptive) options.strips = pack(read(strips))
      const previews = progressive ? Array(files.length).fill(null) : null
      const areas = adaptive ? (options.areas = []) : null
      if (beside) options.paths = await picturePaths(project, beside, previews, areas)
      else {
        let i = 0
        await picturePaths(project, (bytes, ext, index) => {
          const id = ext === ".mip" ? "mip" + (index+1) : "picture" + (++i)
          inline += `<script type="application/octet-stream" id="${id}">${bytes.toString("base64")}</script>\n`
          return id
        }, previews, areas)
      }
      if (previews) options.previews = previews
      settings.pictures = options
    }
    if (baked) {
      const raw = inflateSync(images.subarray(4), {maxOutputLength:16<<20})
      pages.gpuAtlases(raw,1).forEach((bytes,i)=>{
        if (bytes) inline += `<script type="application/octet-stream" id="atlas${i}" data-bytes="${bytes.length}">${deflateSync(bytes,{level:9}).toString("base64")}</script>\n`
      })
    }
    const score = music && await musicFor(project, beside)
    if (score) settings.music = score.settings
    const script = imports.map(([, names, file]) => `import ${names} from ${JSON.stringify(relative(dir, here(file)).replaceAll("\\", "/"))}\n`).join("") +
      tapeScript(project) + helpers.map(file => read(file).toString().replace(/^export /gm, "")).join("\n") + "\n" + fill(host, {
      PACKETS: String(!!presentation), FRAME: String(project.frameWords ?? project.width * project.height),
      VARIANTS: String(adaptive),
      BAKED: baked ? "bakedAtlas(inflate)" : "null", MATERIALS: arrange || "undefined", QUADS: String(!!presentation?.quads), SPRITES: String(project.renderer === "sprites"), LARGE: String(!!presentation?.largeAtlas),
      WHEEL: String(!!project.wheel),
      FINGERS: String(!!fingers), TYPING: String(!!typing), PICTURES: String(!!pictures),
      SCREEN: String(!!screen), MESSAGES: String(!!messages), SERVER: String(!!messages?.server), CONTINUOUS: String(!!messages?.continuous), ADAPTER: messages?.connection ? "withConnection(connectMessages)" : messages?.adapter ? "connectMessages" : "null",
      PRACTICE: String(practice), PRACTICEAT: String(at ?? 0xffffffff), TYPED: String(typed), BUTTONS: String(pads), SOUNDS: String(!!sounds), MUSIC: String(!!music), VIBRATION: String(!!vibration), SETTINGS: String(settingsPanel), READER: String(!!reader), IMAGES: String(images.length),
      PREVIEW: String(preview), PLAYTEST: String(playtest), PACE: String(pace), AUDIO: String(!!project.audio), SAVES: String(!!project.save && !project.save.words), BOUNDED: String(!!project.save?.words), PAD: String(project.pad), TOUCH: String(project.touch),
      PROJECT: JSON.stringify(settings), DEMO: String(Number(demo)), TAPE: tape ? pack(tape) : "",
      ONLINE: String(online), CODE: String(code.length), LENGTH: String(payload.length), REMATCH: String(Number(rematch)),
    })
    const program = deflateSync(minify(dir, script, flags), { level: 9 })
    const opening = adaptive && {
      workerDisplay: (await load("platform/web/display.mjs")).workerDisplay,
      context: (await load("platform/web/quads.mjs")).quadContext,
      start: (await load("platform/web/opening.mjs")).startDecoder,
      code: minify(dir, `import { adaptiveDecoder } from ${JSON.stringify(relative(dir, here("platform/web/pictures.mjs")).replaceAll("\\", "/"))}
adaptiveDecoder("${pack(read(strips))}")`),
    }
    const boot = bootstrap(program, opening)
    writeFileSync(join(dir, name), fill(page, {
      DISPLAY: escape(project.display), DESCRIPTION: escape(project.description),
      WIDTH: String(project.width), HEIGHT: String(project.height),
      ASPECT: String(+(100 * project.width / project.height).toFixed(6)),
      EARLY: opening ? boot : "", HOST: opening ? "" : boot, GAME: online ? JSON.stringify(first) : embed(payload),
      PRELOAD: first.slice(0, sounds ? -1 : undefined).map(([path]) => `<link rel="preload" href="${path}" as="fetch">\n`).join(""), STAGE: stage,
      STYLE: styles.map(file => {
        const css = fill(file, file === "platform/web/pads.css" ? { STAGE: stage + (typed ? ", #note:not(.small)" : "") } : {})
        // Our fixed sheets have no strings. Keep descendant selectors and spaces inside calc().
        return css.replace(/\/\*[^]*?\*\//g, "").replace(/\s+/g, " ").replace(/ *([};,]) */g, "$1").replace(/([{:]) /g, "$1").trim()
      }).join(""),
      MUSIC: (score?.html ?? "") + inline,
      COVER: (screen ? `<div id="safe"></div>` : "") + (typed ? `\n  <p id="note" role="status" hidden></p>` : "") +
        (pads ? `\n  <div id="pads" hidden></div>` : ""),
    }))
  })
  return join(dir, name)
}

/** The shaders for quads of an opened block of artwork, in Metal's language. `files` names them for errors. */
export async function metal({ vertex, fragment, atlas = [] }, files) {
  const { metalShaders } = await load("tools/shade/metal.mjs"), { shaderParts } = await load("tools/pixels/packet-art.mjs")
  const pages = atlas.slice(1).map((_, i) => "uPage" + (i + 1))
  return metalShaders({ vertex: shaderParts(vertex.toString(), [files.vertex]), fragment: shaderParts(fragment.toString(), files.fragment),
    attributes: { aPlace: "uvec4", aStyle: "uvec4" }, uniforms: { uStage: "vec2", uScreen: "vec2", uTime: "float" },
    block: { name: "Clips", member: "uBoxes", count: 255 }, samplers: ["uAtlas", "uBack", ...pages] })
}

const COVER = macos + "/pixel_cover.metal"
let compiler
/** The version of Apple's shader compiler, or null. Xcode installs it separately, so a Mac that builds games can be without it. */
function metalCompiler() {
  if (compiler === undefined) {
    try { compiler = execFileSync("xcrun", ["-sdk", "macosx", "metal", "--version"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) }
    catch { compiler = null }
  }
  return compiler
}

/** Writes quads_metal.h for the translated shaders into `folder` and next to it their compiled library, which runs on
 *  every graphics card that macOS 15 supports. Returns what the linker needs to put the library into the player. */
export async function metalParts(code, text, folder, { prebuilt = true } = {}) {
  const { shaders } = await load("tools/pixels/host.mjs"), cover = read(COVER).toString()
  const publish = built => writeFileSync(join(folder, "quads_metal.h"), shaders({ ...code, metal: text, cover, built }))
  if (!prebuilt || !metalCompiler()) { publish(); return [] }
  const file = name => join(folder, name), quads = file("quads.metal"), library = file("quads.metallib")
  writeFileSync(quads, text)
  // The same rules as in setup() of pixel_quads.m. Places are exact and colors may take the short way.
  const stages = [["places", quads, "safe", "-DREND_ONLY_VERTEX"], ["colors", quads, "relaxed", "-DREND_ONLY_FRAGMENT"], ["laying", here(COVER), "safe"]]
  for (const [name, from, math, ...only] of stages) {
    const { status, stderr, error } = spawnSync("xcrun", ["-sdk", "macosx", "metal", "-mmacosx-version-min=15.0", "-fmetal-math-mode=" + math, ...only,
      "-c", from, "-o", file(name + ".air")], { cwd: root, encoding: "utf8", maxBuffer: 16 << 20 })
    if (error) throw error
    if (status) throw Error("the shaders do not compile: " + stderr.slice(Math.max(0, stderr.search(/^.*: (fatal )?error:/m))).trim())
  }
  run("xcrun", ["-sdk", "macosx", "metallib", ...stages.map(([name]) => file(name + ".air")), "-o", library])
  publish(readFileSync(library))
  return ["-Wl,-sectcreate,__TEXT,__rend_quads," + library]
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
  const recipe = project.icon && ((await prepared(project))?.icon ?? join(project.home, "assets/icon.icns"))
  const inputs = recipe ? [recipe] : []
  const quads = !!project.presentation?.quads, translator = "tools/shade/metal.mjs", opener = "tools/pixels/packet-art.mjs"
  const graphics = quads ? [macos + "/pixel_quads.m", macos + "/image.c"] : project.presentation ? ["platform/desktop/draw.c", "platform/desktop/packet_resources.c", macos + "/pixel_packets.c", macos + "/image.c"] : []
  if (quads) inputs.push(COVER, "platform/desktop/quad_art.h", macos + "/image.c", macos + "/image.h", ...modules(translator), ...modules(opener))
  else if (graphics.length) inputs.push(...graphics, "platform/desktop/stage.h", macos + "/image.h", "platform/desktop/packet_resources.h")
  const key = () => digest([...list(macos, /^pixel.*\.(m|plist|h)$/), "tools/pixels/host.mjs", "tools/pixels/tape.mjs", "tools/pixels/build.mjs", ...inputs,
    ...(qa ? [qaHeader] : []), join(lib, "game.a"), join(lib, "game.h"), ...(art ? [art] : [])],
  JSON.stringify([project, version, qa, preview, updates, practice, quads && metalCompiler()]) + toolchain("xcrun clang --version", "xcrun --show-sdk-version"))
  const name = (qa ? project.title + " Test" : project.display) + ".app"
  const dir = await cached(project, qa ? "qa" : updates ? "updates" : "mac", key, async dir => {
    const bundle = join(dir, name), contents = join(bundle, "Contents"), resources = join(contents, "Resources")
    const include = join(dir, "include"), exe = join(contents, "MacOS", project.title)
    for (const folder of [dirname(exe), resources, include]) mkdirSync(folder, { recursive: true })
    let shaders = []
    const host = await load("tools/pixels/host.mjs"), codec = await load("tools/pixels/tape.mjs")
    writeFileSync(join(include, "project.h"), host.header(project))
    writeFileSync(join(include, "pixel_tape_format.h"), codec.tapeHeader(project))
    if (quads) {
      const { opened, packetFiles } = await load(opener), code = opened(read(art))
      const files = packetFiles({ ...project, presentation: { ...project.presentation, atlas: undefined } })
      shaders = await metalParts(code, await metal(code, files), include)
      if (!shaders.length) console.error(`${project.title} compiles its shaders at the first launch, because this Mac has no Metal compiler. Run: xcodebuild -downloadComponent MetalToolchain`)
    }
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
    // Metal draws the quads. Optimize its window and device code for size without
    // changing the compiled game, the shaders or the CPU rasterizer.
    const optimization = quads ? "-Oz" : "-O3"
    // Export the session so that a finished app can be replayed without opening its window.
    run("xcrun", ["clang", "-std=gnu11", optimization, "-fobjc-arc", "-Wall", "-Wextra", "-Werror", "-mmacosx-version-min=15.0",
      "-Wl,-dead_strip", "-Wl,-exported_symbol,_rend_*", "-I", include, "-I", lib, ...(qa ? ["-DREND_QA"] : []), ...(preview ? ["-DREND_PREVIEW"] : updates ? ["-DREND_TRIAL"] : []),
      ...(practice ? ["-DREND_TYPED_PRACTICE"] : []),
      ...(project.presentation?.clips ? ["-DREND_CLIPS"] : []),
      ...(quads ? ["-DREND_PACKED", "-DREND_QUADS", "-I", macos, ...graphics, ...shaders] : graphics.length ? ["-DREND_NATIVE", "-DREND_PLAYER", "-DREND_PACKED", "-DGL_SILENCE_DEPRECATION",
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
