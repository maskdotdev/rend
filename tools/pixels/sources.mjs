// Finds the Blood code a game is built from. The players and the campaign worker compile exactly
// these files, and hash them to name their output. The game is found by its folder, which can be outside this
// repository. Its dependencies are members of workspace.blood, or folders given with .Path.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { WHEEL } from "./wheel.mjs"
import { serverFiles } from "./facts.mjs"
import { clipSlots } from "./presentation.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const realRoot = realpathSync(root)
const read = file => readFileSync(join(root, file), "utf8")
// The compiler gets a manifest written here, so a setting it would lose is refused.
const settings = ["name", "caps", "deps", "entry", "version", "test_caps", "test_deps"]

const outside = path => /^\.\.(\/|$)/.test(path)
/** Whether a path is in a folder. Both count from here, and the folder may even hold this repository. */
const within = (path, folder) => !outside(relative(resolve(root, folder), resolve(root, path)))

/** Refuses a path that leaves the repository and the game's own folder, directly or through a link. */
function inside(path, own) {
  let real
  try { real = realpathSync(join(root, path)) } catch { throw Error(`There is no ${path}`) }
  if ((outside(path) && !within(path, own)) || real !== join(realRoot, path)) {
    throw Error(`${path} must be in this repository or the game's folder, without links`)
  }
}

/** Reads the one record in a Blood manifest, such as Package { name: "game" }. */
function record(file, type) {
  const tokens = read(file).match(/\/\/.*|"[^"\\\n]*"|\.?\w+|\S/g)?.filter(token => !token.startsWith("//")) ?? []
  let at = 0
  const fail = () => { throw Error(`${file} is not a valid ${type} near '${tokens[at - 1] ?? "the end"}'`) }
  function take(token) {
    if (tokens[at] !== token) return false
    at++
    return true
  }
  function value() {
    const token = tokens[at++] ?? fail()
    if (/^".*"$/.test(token)) return token.slice(1, -1)
    if (token === "[") {
      const list = []
      while (!take("]")) { list.push(value()); take(",") }
      return list
    }
    if (!/^\.?\w+$/.test(token)) fail()
    if (!take("{")) return token
    const fields = new Map()
    while (!take("}")) {
      const key = tokens[at++]
      if (!/^\w+$/.test(key) || key === "type" || fields.has(key) || !take(":")) fail()
      fields.set(key, value())
      take(",")
    }
    return { type: token, ...Object.fromEntries(fields) }
  }
  const { type: found, ...fields } = value()
  if (found !== type || at !== tokens.length) fail()
  return fields
}

export const packageName = home => record(join(home, "package.blood"), "Package").name

/** Reads a package that the game in the folder `own` may use. It gets no capabilities and no native code. */
function open(name, home, own) {
  const file = join(home, "package.blood"), main = home === own
  const fail = message => { throw Error(`${file} ${message}`) }
  inside(file, own)
  const fields = record(file, "Package")
  if (fields.name !== name) fail(`must name its package '${name}', not '${fields.name}'`)
  // A legacy cartridge may also expose its two pure preview functions. Never carry
  // arbitrary FFI declarations or permissions into the generated workspace.
  const cartridge = main && fields.entry === name + ".frame" &&
    JSON.stringify(fields.ffi) === JSON.stringify({ type: "Ffi", symbols: ["rend_frame", "rend_step"] })
  if (cartridge) delete fields.ffi
  const extra = Object.keys(fields).find(key => !settings.includes(key))
  if (extra) fail(`sets '${extra}', which games do not support`)
  const none = caps => Array.isArray(caps) && !caps.length
  if (!none(fields.caps)) fail("must set caps: []. Games get no capabilities")
  const deps = fields.deps ?? []
  if (!Array.isArray(deps)) fail("needs a list of deps")
  for (const { type, name: dep, source, caps = [], ...rest } of deps) {
    if (type !== "Dep" || typeof dep !== "string") fail("needs a name for every Dep")
    if (dep === name) fail("depends on itself")
    if (!none(caps) || Object.keys(rest).length) fail(`must not grant '${dep}' capabilities or native code`)
    if (source && (source.type !== ".Path" || typeof source.path !== "string")) fail(`depends on '${dep}', which is not in this repository`)
  }
  return { name, home, deps, cartridge }
}

// Other manifests are only searched for their names.
function member(name, from) {
  const home = record("workspace.blood", "Workspace").members?.find(home => {
    try { return read(join(home, "package.blood")).match(/\bname:\s*"([^"]*)"/)?.[1] === name }
    catch (error) { if (error.code !== "ENOENT") throw error }
  })
  if (!home) throw Error(`${join(from, "package.blood")} depends on '${name}', which is not in workspace.blood`)
  return home
}

/** The Blood files in a package's src folder, by path. exports.blood is for private tools. */
export function bloodFiles(home, tests = false, own = home) {
  const src = join(home, "src"), paths = []
  inside(src, own)
  for (const entry of readdirSync(join(root, src), { recursive: true, withFileTypes: true })) {
    const path = relative(root, join(entry.parentPath, entry.name))
    if (!path.endsWith(".blood") || entry.name.startsWith(".") || path === join(src, "exports.blood")) continue
    if (tests || !/[/_](tests|spec)\.blood$/.test(path)) paths.push(path)
  }
  return new Map(paths.sort().map(path => {
    inside(path, own)
    return [path, read(path)]
  }))
}

export const manifest = ({ name, deps }, extra = "") =>
  `Package { name: "${name}", caps: [], deps: [${deps.map(dep => `Dep { name: "${dep.name}" }`).join(", ")}]${extra} }\n`
export const workspace = homes => `Workspace { members: ${JSON.stringify(homes)} }\n`

/** The game, the packages it needs, and every file of theirs that a build reads. With `tests`, the game
 *  keeps its test files and its own manifest, which declares what they may use. A package has its folder in `home`, and
 *  in `at` the one it gets in a build's workspace. They only differ for a game outside this repository, which is built
 *  in games/NAME. The files go by that second path, and so does `edits`, the text to build in place of some of them. */
export function sources({ name, home, edits, presentation, reader, screen, fingers, wheel, typing, pictures, messages }, tests = false) {
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(name)) throw Error(`'${name}' cannot name a Blood package`)
  const packages = new Map([[name, open(name, home, home)]])
  for (const { home: from, deps } of packages.values()) {
    for (const { name, source } of deps) {
      const folder = source ? relative(root, resolve(root, from, source.path)) : member(name, from), known = packages.get(name)
      if (!known) packages.set(name, open(name, folder, home))
      else if (known.home !== folder) throw Error(`${from} and another package disagree about '${name}': ${folder} or ${known.home}`)
    }
  }
  const staged = path => outside(path) ? join("games", name, relative(resolve(root, home), resolve(root, path))) : path
  const files = new Map()
  for (const found of packages.values()) {
    const own = tests && found.home === home, settings = join(found.home, "package.blood")
    found.at = staged(found.home)
    files.set(staged(settings), own ? read(settings) : manifest(found, found.cartridge
      ? ', ffi: Ffi { symbols: ["rend_frame", "rend_step"] }' : ""))
    for (const [path, text] of bloodFiles(found.home, own, home)) files.set(staged(path), edits?.get(staged(path)) ?? text)
  }
  const play = "engine/src/play.blood"
  if (screen && files.has(play)) files.set(play, files.get(play).replace("SCREEN: u32 = 0", "SCREEN: u32 = " + screen.kind))
  if (wheel && files.has(play)) files.set(play, files.get(play).replace("WHEEL: u32 = 0", "WHEEL: u32 = " + WHEEL))
  const points = "engine/src/fingers.blood"
  if (fingers && files.has(points)) files.set(points, files.get(points).replace("FINGERS: u32 = 0", "FINGERS: u32 = " + fingers))
  if (typing && files.has(play)) {
    const { fields, bytes, kind } = typing
    const form = "engine/src/form.blood", line = "engine/src/typing.blood"
    files.set(play, files.get(play).replace("TYPING: u32 = 0", "TYPING: u32 = " + kind))
    files.set(form, files.get(form).replace("BYTES: u64 = 200", "BYTES: u64 = " + bytes)
      .replace("[Line; 4]", `[Line; ${fields}]`).replace("1_824", fields * (bytes + 256)))
    files.set(line, files.get(line).replaceAll("; 200]", `; ${bytes}]`))
  }
  if (messages?.server && files.has(play)) {
    for (const [path, text] of serverFiles(messages)) files.set(path, text)
    // Without its default the compiler asks for the one line that joins the world to the session.
    files.set(play, files.get(play).replace("SERVER: u64 = 0", "SERVER: u64 = " + messages.server.part)
      .replace(/(fn server\(.*?\) -> u32) \{ 1 \}/, "$1"))
  }
  const squares = "engine/src/squares.blood"
  if (files.has(squares)) {
    const first = presentation?.squares ? pictures.first : 0
    files.set(squares, files.get(squares).replace("SQUARE_PAGE: u32 = 1", "SQUARE_PAGE: u32 = " + first))
  }
  if (pictures && files.has(play)) {
    const cache = "engine/src/cache.blood"
    files.set(cache, files.get(cache).replaceAll("; 13]", "; " + pictures.places + "]")
      .replace("count: u32 = 13", "count: u32 = " + pictures.places)
      .replaceAll("; 64]", "; " + pictures.files.length + "]"))
    const path = "engine/src/pictures.blood"
    files.set(play, files.get(play).replace("PICTURES: u32 = 0", "PICTURES: u32 = " + pictures.kind))
    files.set(path, files.get(path).replace("PLACES: u64 = 0", "PLACES: u64 = " + pictures.places)
      .replace("FILES: u32 = 0", "FILES: u32 = " + pictures.files.length))
  }
  // The list that a game draws into has as much room as it asks for.
  const list = "engine/src/canvas.blood"
  if (files.has(list)) {
    const pages = pictures ? pictures.first + pictures.places : Array.isArray(presentation?.atlas) ? presentation.atlas.length : 1
    const slots = presentation?.clips ? clipSlots : 0
    const canvas = files.get(list).replace("ATLAS_PAGES: u32 = 14", "ATLAS_PAGES: u32 = " + pages)
      .replace("CLIPS: u64 = 255", "CLIPS: u64 = " + slots)
    const parts = canvas.split("1_279")
    if (parts.length !== 3) throw Error(`${list} must name its room for quads twice as 1_279`)
    let source = parts.join(String((presentation?.quads ?? 1024) + slots))
    if (presentation?.sharp) {
      const flag = "const SHARP_ATLAS: bool = false"
      if (!source.includes(flag)) throw Error(`${list} needs its sharp atlas switch`)
      source = source.replace(flag, "const SHARP_ATLAS: bool = true")
    }
    files.set(list, source)
  }
  const page = "engine/src/reader.blood"
  if (reader && files.has(page)) {
    const source = files.get(page)
    if (!source.includes("[Entry; 1_024]") || !source.includes("[u8; 16_384]")) throw Error(`${page} needs the two reader limits`)
    files.set(page, source.replace("1_024", reader.entries).replace("16_384", reader.bytes))
  }
  // A small standalone cartridge can keep its session adapter beside its manifest.
  // It stays out of the cartridge binary and is compiled by every session command.
  const adapter = join(home, "session.blood"), usual = join(home, "src/session.blood")
  if (existsSync(join(root, adapter))) {
    inside(adapter, home)
    if (files.has(staged(usual))) throw Error(`Choose one of ${adapter} and ${usual}`)
    files.set(staged(usual), read(adapter))
  }
  return { packages: [...packages.values()], files }
}

// The folders with the shaders and pictures of a presenter, which no package names.
export function presentationFolders({ presentation, pictures }) {
  if (!presentation) return []
  const { atlas, background, vertex, fragment = [] } = presentation
  return ["engine/shaders", ...pictures ? pictures.files.map(file => dirname(file)) : [], ...(atlas?.from ? [join("examples", atlas.from)] : []),
    ...[atlas, background, vertex, ...fragment].flat().filter(file => typeof file === "string" && file.startsWith("@")).map(file => dirname(file.slice(1)))]
}

/** A folder and those in it that can hold a game's files. One with a repository of its own also has a large .git. */
function below(folder) {
  return [folder, ...readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
    .flatMap(entry => below(join(folder, entry.name)))]
}

/** Calls `changed` after a save in any folder a game is built from. Follow the project again before every
 *  build, since an edit can add a package or a folder. */
export function watchSources(changed, find = sources) {
  // On Linux, Node's recursive watcher stops seeing a file once an editor has replaced it.
  const recursive = process.platform === "darwin"
  let open = []
  const close = () => { for (const watcher of open) watcher.close() }
  return {
    close,
    follow(project) {
      const homes = [...new Set([...find(project).packages.map(({ home }) => home), ...presentationFolders(project)])].map(home => resolve(root, home))
      const folders = recursive ? homes : homes.flatMap(below)
      const next = [...new Set(folders)].map(folder => watch(folder, { recursive }, changed))
      close() // only now, so no save falls between the two
      open = next
    },
  }
}

export function writeFiles(dir, files) {
  for (const [name, text] of files) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}

/** Makes `dir` hold these sources and no others. A file that already matches is left alone, and so is the
 *  compiler's own .blood folder, so building there again only repeats the work an edit touched. */
export function syncFiles(dir, files) {
  mkdirSync(dir, { recursive: true })
  for (const top of readdirSync(dir, { withFileTypes: true })) {
    if (top.name === ".blood") continue
    const paths = top.isDirectory() ? readdirSync(join(dir, top.name), { recursive: true }).map(path => join(top.name, path)) : [top.name]
    for (const path of paths) if (path.endsWith(".blood") && !files.has(path)) rmSync(join(dir, path))
  }
  writeFiles(dir, new Map([...files].filter(([name, text]) => {
    try { return readFileSync(join(dir, name), "utf8") !== text }
    catch (error) { if (error.code === "ENOENT") return true; throw error }
  })))
}
