// Applies a variant to a private copy of the engine, the builders and one game, then builds it there with the
// repository's own tools. examples/ is only ever read. A copy is named after everything in it.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { games } from "./variants.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const work = join(root, ".rend/judge")
const exec = promisify(execFile)
export const sha = data => createHash("sha256").update(data).digest("hex")

/** Every old text must be there exactly once. `files` maps a path to its text. */
export function applyPatch(files, { id, game, patch }) {
  for (const [path, from, to] of [...games[game].fix ?? [], ...patch]) {
    const text = files.get(path)
    if (text === undefined) throw Error(`${id} patches ${path}, which does not exist`)
    const found = text.split(from).length - 1
    if (found !== 1) throw Error(`${id} expected this once in ${path} and found it ${found} times:\n${from}`)
    if (from === to) throw Error(`${id} has a patch that changes nothing in ${path}`)
    files.set(path, text.replace(from, () => to))
  }
}

function read(home, as = home, files = new Map()) {
  for (const entry of readdirSync(join(root, home), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith(".") || entry.parentPath.includes("node_modules")) continue
    if (entry.name.endsWith("_tests.blood")) continue
    const path = join(entry.parentPath, entry.name)
    files.set(join(as, relative(join(root, home), path)), readFileSync(path))
  }
  return files
}

/** The folder of the variant's private copy. */
export function copy(variant) {
  const { game } = variant, own = "examples/" + game, stage = games[game].host === "stage"
  const files = new Map()
  for (const home of ["engine", "tools", "platform/web", ...(stage ? ["examples/cabinet"] : [])]) read(home, home, files)
  read(game === "embers" ? "benchmarks/judge/embers" : own, own, files)
  for (const file of ["rend", "package.lock"]) files.set(file, readFileSync(join(root, file)))
  files.set("workspace.blood", `Workspace { members: ${JSON.stringify(["engine", ...(stage ? ["examples/cabinet"] : []), own])} }\n`)
  const texts = new Map([...files].filter(([path]) => path.endsWith(".blood")).map(([path, bytes]) => [path, bytes.toString()]))
  applyPatch(texts, variant)
  for (const [path, text] of texts) files.set(path, text)

  const hash = createHash("sha256")
  for (const [path, data] of [...files].sort(([a], [b]) => a < b ? -1 : 1)) hash.update(`\0${path}\0${data.length}\0`).update(data)
  const dir = join(work, "copies", `${variant.id}-${hash.digest("hex").slice(0, 12)}`)
  if (existsSync(dir)) return dir
  mkdirSync(dirname(dir), { recursive: true })
  const temp = mkdtempSync(join(dirname(dir), ".new-"))
  try {
    for (const [path, data] of files) {
      mkdirSync(dirname(join(temp, path)), { recursive: true })
      writeFileSync(join(temp, path), data)
    }
    for (const file of ["rend", "tools/build-wasm"]) cpSync(join(root, file), join(temp, file)) // keeps them executable
    mkdirSync(join(temp, ".rend/pixels", game), { recursive: true })
    symlinkSync(join(root, ".rend/toolchain"), join(temp, ".rend/toolchain"))
    if (existsSync(join(root, "tools/art/node_modules"))) symlinkSync(join(root, "tools/art/node_modules"), join(temp, "tools/art/node_modules"))
    // No variant changes the art, so one packed copy serves them all.
    mkdirSync(join(work, "art", game), { recursive: true })
    symlinkSync(join(work, "art", game), join(temp, ".rend/pixels", game, "art"))
    renameSync(temp, dir)
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    if (!existsSync(dir)) throw error
  }
  return dir
}

const from = (dir, file) => import(pathToFileURL(join(dir, file)).href)

/** The same neutral settings for every variant. Without a save, one variant cannot unlock things in another. */
async function project(dir, game) {
  const { readProject } = await from(dir, "tools/export/project.mjs")
  const own = readProject(game), { settings = {}, about } = games[game]
  return { ...own, ...settings, controls: { ...own.controls, ...settings.controls }, title: "Game", display: "Game", description: about, id: "org.example.game", save: undefined }
}

/** A finished offline page made by the repository's web builder. Pixel games only. */
export async function pixelPage(variant) {
  const dir = copy(variant), { web } = await from(dir, "tools/pixels/build.mjs")
  return readFileSync(await web(await project(dir, variant.game)), "utf8")
}

/** A headless pixel game, as in ./rend playtest. */
export async function pixelMachine(variant) {
  const dir = copy(variant), { machine } = await from(dir, "tools/pixels/machine.mjs")
  return machine(await project(dir, variant.game))
}

/** The Wasm module of a stage game, built by the same script as the site's. */
export async function stageModule(variant) {
  const dir = copy(variant), file = join(dir, ".rend/game.wasm")
  if (!existsSync(file)) {
    const temp = `.rend/game-${process.pid}.wasm`
    try { await exec("./tools/build-wasm", [variant.game + ".frame", temp], { cwd: dir, maxBuffer: 1 << 24 }) }
    catch (error) { throw Error(`${variant.id} did not build\n${error.stdout}${error.stderr}`) }
    renameSync(join(dir, temp), file)
  }
  return readFileSync(file)
}

/** Runs `work` for every item, a few at a time, and keeps the order. */
export async function pool(items, work, width = Math.min(8, Math.ceil(availableParallelism() / 2))) {
  const results = [], queue = [...items.entries()]
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (let next; (next = queue.shift());) results[next[0]] = await work(next[1], next[0])
  }))
  return results
}
