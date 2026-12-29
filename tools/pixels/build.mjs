// Builds the same session for native, web, portable and headless players. A project comes from
// readGame. Each output lands in .rend/pixels/NAME under a hash of everything that went into it.
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { building, projects } from "../export/resolver.mjs"
import { natives, windows } from "../lib/natives.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const out = project => join(root, ".rend/pixels", project.name)
const read = file => readFileSync(resolve(root, file))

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

/** The path of the finished Mac app, which app_build.blood compiles and signs. `qaHeader` names the hooks of a test build. */
export const native = (project, options = {}) => building("app-build", [], { project: edited(project), options })

/** The headless player for a browser. It stays the only authority on a session and its memory. This leaves out its Node
 *  loader and gives Buffer a browser's meaning. */
export function browserMachine() {
  const source = read("tools/pixels/machine.mjs").toString()
  const text = source.slice(source.indexOf("const SEEDED"), source.indexOf("export async function machine")) +
    source.slice(source.indexOf("export function connect"))
  if (!text.startsWith("const SEEDED") || !text.includes("export function connect")) throw Error("Check the simulator adapter")
  return "const Buffer = { from: (...args) => new Uint8ClampedArray(...args) };\n" + text
}
