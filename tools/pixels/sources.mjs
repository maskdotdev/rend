// Finds the Blood code a game is built from. The players and the campaign worker compile exactly
// these files, and hash them to name their output. The game is found by its folder, which can be outside this
// repository. Its dependencies are members of workspace.blood, or folders given with .Path.
import { mkdirSync, readFileSync, readdirSync, rmSync, watch, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { projects } from "../export/resolver.mjs"
import { WHEEL } from "./wheel.mjs"
import { serverFiles } from "./facts.mjs"
import { clipSlots } from "./presentation.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const read = file => readFileSync(join(root, file), "utf8")
const outside = path => /^\.\.(\/|$)/.test(path)

export const manifest = ({ name, deps }, extra = "") =>
  `Package { name: "${name}", caps: [], deps: [${deps.map(dep => `Dep { name: "${dep.name}" }`).join(", ")}]${extra} }\n`
export const workspace = homes => `Workspace { members: ${JSON.stringify(homes)} }\n`

/** The game, the packages it needs, and every file of theirs that a build reads. In `tests` mode, the game
 *  keeps its test files and its own manifest, which declares what they may use. A package has its folder in `home`, and
 *  in `at` the one it gets in a build's workspace. They only differ for a game outside this repository, which is built
 *  in games/NAME. The files go by that second path, and so does `edits`, the text to build in place of some of them. */
export function sources({ name, home, edits, presentation, reader, save, screen, fingers, wheel, typing, pictures, messages }, mode = "game") {
  const { packages, adapter, worker } = projects("sources", [name, home, mode])
  const staged = path => outside(path) ? join("games", name, relative(resolve(root, home), resolve(root, path))) : path
  const files = new Map()
  for (const found of packages) {
    const own = mode === "tests" && found.home === home, settings = join(found.home, "package.blood")
    found.at = staged(found.home)
    files.set(staged(settings), own ? read(settings) : manifest(found, found.cartridge
      ? ', ffi: Ffi { symbols: ["rend_frame", "rend_step"] }' : ""))
    for (const path of found.paths) {
      const destination = staged(path)
      files.set(destination, edits?.get(destination) ?? read(path))
    }
  }
  const play = "engine/src/play.blood"
  if (save?.schema && files.has(play)) files.set(play, files.get(play).replace("SAVE_SCHEMA: u32 = 0", "SAVE_SCHEMA: u32 = " + save.schema))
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
  // Without detail neither its file nor its lines are there, so such a game compiles byte for byte as if nobody had written them.
  const detail = "engine/src/detail.blood"
  if (files.has(detail) && !presentation?.detail) {
    files.delete(detail)
    if (files.has(play)) files.set(play, files.get(play).replace(/^.* \/\/ with detail\n/gm, ""))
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
  if (adapter) files.set(staged(join(home, "src/session.blood")), read(join(home, "session.blood")))
  return { packages, files, worker }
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
