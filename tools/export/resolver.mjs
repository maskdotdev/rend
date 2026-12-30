// Native tools and JS hosts resolve exactly the same settings. Keep only the executable
// path for this process. Previews must see edits to manifests and assets on the next read.
import { spawn, spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { closeSync, existsSync, openSync, readFileSync, readdirSync, unlinkSync, writeSync } from "node:fs"
import { machine, type } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url)).slice(0, -1)
let binary

// Mirror projects_key in the launcher to avoid starting a shell and three utilities for
// each warm playtest. Only the launcher can build a missing executable or select a compiler.
export function cachedResolver() {
  const folder = join(root, "tools/export/projects")
  const version = readFileSync(join(root, "rend"), "utf8").match(/^blood_version=(\S+)$/m)?.[1]
  if (!version) return
  const files = readdirSync(join(folder, "src")).filter(name =>
    !name.startsWith(".") && name.endsWith(".blood") && !name.endsWith("_tests.blood")).sort()
  const hash = data => createHash("sha256").update(data).digest("hex")
  const sources = ["package.blood", ...files.map(name => "src/" + name), "entry.blood.in"]
    .map(file => hash(readFileSync(join(folder, file))) + "  " + file).join("\n")
  const key = hash(`${type()} ${machine()}\n${version}\n${sources}\n`)
  const file = join(root, ".rend/projects", key, "projects")
  if (existsSync(file)) return file
}

function run(file, args, input) {
  const { error, status, signal, stdout, stderr } = spawnSync(file, args, { encoding: "utf8", input, maxBuffer: 32 << 20 })
  // A program that ends before it has read everything still says with its status how it went.
  if (error && !(error.code === "EPIPE" && status !== null)) throw error
  if (status !== 0) throw Error(stderr.trimEnd().replace(/^rend: /, "") || `Project resolver failed (${signal ?? status})`)
  return stdout
}

export function projects(op, args = [], settings) {
  binary ??= cachedResolver() ?? run(join(root, "rend"), ["projects-path"]).trimEnd()
  return JSON.parse(run(binary, [root, process.cwd(), op, ...args], JSON.stringify(settings)))
}

/** The report of a failed command, as the Blood commands write it, and its text. `game` is what the person typed. */
export function diagnosis(feature, game, message) {
  try { return JSON.parse(run(binary ?? cachedResolver(), [root, process.cwd(), "diagnose", feature, game ?? ""], message)) }
  // Without the resolver there is still the message, such as that its own build failed.
  catch { return { report: { feature, target: game ?? "", ok: false, error: message, cause: message.split("\n")[0], next: `./rend help ${feature}` }, text: message } }
}

/** Runs a long command of the same tool without holding up this process, so several can run at once. `env` adds to the
 *  environment. Its output comes back without the last line break. */
export function building(op, args, settings, env = {}) {
  // Never publish a build under a new source digest with an earlier tool from this process.
  binary = cachedResolver() ?? run(join(root, "rend"), ["projects-path"]).trimEnd()
  return new Promise((done, failed) => {
    const child = spawn(binary, [root, process.cwd(), op, ...args], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] })
    const said = { stdout: "", stderr: "" }
    for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", part => { said[name] += part })
    child.on("error", failed)
    child.stdin.on("error", () => {}) // it ended first, and says why
    child.on("close", (status, signal) => {
      if (status !== 0) return failed(Error(said.stderr.trimEnd() || `The build failed (${signal ?? status})`))
      if (said.stderr) process.stderr.write(said.stderr)
      done(said.stdout.trimEnd())
    })
    child.stdin.end(JSON.stringify(settings))
  })
}

// Plate streams, masks and PCM can be larger than command-line limits.
export function packRecipe(project) { return packBinary("pack-recipe", JSON.stringify(project)) }
export const pictureStream = project => packBinary("picture-cells", JSON.stringify(project))
export function readPictureCells(project) {
  const bytes = pictureStream(project)
  let offset = 0
  const word = () => { const n = bytes.readUInt32LE(offset); offset += 4; return n }
  const count = word(), glyphs = word()
  const read = glyph => {
    const width = word(), height = word(), value = word(), length = word()
    const pixels = bytes.subarray(offset, offset + length)
    offset += length
    if (pixels.length !== length || length !== (glyph ? Math.ceil(width * height / 2) : width * height * 4)) {
      throw Error("Invalid picture cell")
    }
    return glyph ? { width, height, advance: value, mask: pixels } : { width, height, stored: value, rgba: pixels }
  }
  const tiles = Array.from({ length: count }, () => read(false))
  const type = Array.from({ length: glyphs }, () => read(true))
  if (offset !== bytes.length) throw Error("Unexpected data after picture cells")
  return { tiles, type }
}

/** Draws a frame of a project in Blood, from one file to another. */
export const drawFrame = (project, from, to) => building("draw-frame", [from, to], project)
/** The program that examples/NAME/art compiles to, for that folder's art.mjs. */
export const artGenerator = name => building("art-generator", [name])
/** A finished game.rpk with nothing but the presentation of a project. */
export const packPackets = project => packBinary("pack-packets", JSON.stringify(project))
export function packCells(input) { return packBinary("pack-cells", input) }

export function fitRow(files, { width, height, count = files.length, cellWidth = 0, cellHeight = 0, percent = 100, mirror = false, threshold = 32 }) {
  if (files.length !== 1 && files.length !== count) throw Error("Expected one picture or a picture for each sprite")
  function words(...values) {
    const bytes = Buffer.alloc(4 * values.length)
    values.forEach((v, i) => bytes.writeUInt32LE(v, 4 * i))
    return bytes
  }
  const header = words(width, height, count, cellWidth, cellHeight, percent, Number(mirror), threshold)
  const input = Buffer.concat([header, ...files.flatMap(file => [words(file.length), file])])
  return packBinary("fit-row", input)
}

export const pngRows = input => packBinary("png-rows", input)
export const iconRgb = input => packBinary("icon-rgb", input)
export const paintPlate = input => packBinary("paint-plate", input)
export const muralWords = input => packBinary("mural-words", input)
export const paletteImage = input => packBinary("palette-png", input)
export const fontGlyphs = input => packBinary("font-glyphs", input)
export const fontDistances = input => packBinary("font-distances", input)
export const webColors = input => packBinary("web-colors", input)
export function decodeWebP(input) {
  const raw = webColors(input)
  return { width: raw.readUInt32LE(0), height: raw.readUInt32LE(4), data: raw.subarray(8) }
}

/** cartridge.h of the portable player, for the checks that compile one by hand. */
export const sessionHeader = async project => await building("session-header", [], project) + "\n"
/** The artwork of a game with sprites as a package with the portable player carries it, which reads no WebP. */
export const portableArt = raw => packBinary("portable-art", raw)

/** A page of artwork as one player reads it. html_pages.blood names the conversions and keeps their results. */
export const convertPage = (input, ...what) => packBinary("page-convert", input, what)

function packBinary(op, input, more = []) {
  binary = cachedResolver() ?? run(join(root, "rend"), ["projects-path"]).trimEnd()
  const args = [root, process.cwd(), op, ...more]
  const maxBuffer = op === "page-convert" ? 96 << 20 : op === "web-colors" || op === "png-rows" ? 65 << 20 : (op === "mural-words" || op === "paint-plate") ? 76 << 20 : 32 << 20
  return runArtBinary(binary, args, input, maxBuffer)
}

export function runArtBinary(binary, args, input, maxBuffer = 32 << 20) {
  let result
  // On macOS even a 3x3 PNG can leave a synchronous socket waiting for
  // EOF. Use a private, unlinked descriptor for every artwork command.
  if (process.platform === "darwin") {
    const path = join(root, ".rend", randomUUID())
    const fd = openSync(path, "wx+", 0o600)
    try {
      unlinkSync(path)
      const data = Buffer.isBuffer(input) ? input : Buffer.from(input)
      for (let at = 0; at < data.length;) at += writeSync(fd, data, at, data.length - at, at)
      result = spawnSync(binary, args, { stdio: [fd, "pipe", "pipe"], maxBuffer })
    } finally { closeSync(fd) }
  } else result = spawnSync(binary, args, { input, maxBuffer })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr.toString().trim() || "Blood could not assemble the artwork")
  return result.stdout
}

export function packPlates(files, width, height) {
  const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const input = [word(width), word(height)]
  for (const file of files) {
    const data = readFileSync(file)
    input.push(word(data.length), data)
  }
  const output = packBinary("pack-plates", Buffer.concat(input))
  let at = 0
  const plates = files.map(() => {
    const n = output.readUInt32LE(at)
    at += 4 + n
    return output.subarray(at - n, at)
  })
  if (at !== output.length) throw Error("Incomplete Blood plate batch")
  return plates
}
