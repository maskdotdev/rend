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

// Mirror sources_key in the launcher to avoid starting a shell and three utilities for
// each warm playtest. Only the launcher can build a missing executable or select a compiler.
export function cachedResolver() {
  const version = readFileSync(join(root, "rend"), "utf8").match(/^blood_version=(\S+)$/m)?.[1]
  if (!version) return
  const list = folder => existsSync(join(root, folder)) ? readdirSync(join(root, folder)).filter(name => !name.startsWith(".")).sort() : []
  const homes = ["tools/export/projects", ...list("tools/kiln").map(name => "tools/kiln/" + name)]
    .filter(home => existsSync(join(root, home, "package.blood")))
  const hash = data => createHash("sha256").update(data).digest("hex")
  const files = homes.flatMap(home => [home + "/package.blood",
    ...list(home + "/src").filter(name => name.endsWith(".blood") && !name.endsWith("_tests.blood")).map(name => `${home}/src/${name}`),
    ...list(home).filter(name => name === "entry.blood.in").map(name => `${home}/${name}`)])
  const sources = files.map(file => hash(readFileSync(join(root, file))) + "  " + file).join("\n")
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

/** Draws a frame of a project in Blood, from one file to another. */
export const drawFrame = (project, from, to) => building("draw-frame", [from, to], project)
/** A finished game.rpk with nothing but the presentation of a project. */
export const packPackets = project => packBinary("pack-packets", JSON.stringify(project))
export const webColors = input => packBinary("web-colors", input)
export function decodeWebP(input) {
  const raw = webColors(input)
  return { width: raw.readUInt32LE(0), height: raw.readUInt32LE(4), data: raw.subarray(8) }
}

/** cartridge.h of the portable player, for the checks that compile one by hand. */
export const sessionHeader = async project => await building("session-header", [], project) + "\n"
/** project.h of the Mac player, for the same. */
export const appHeader = async project => await building("app-header", [], project) + "\n"
/** The artwork of a game with sprites as a package with the portable player carries it, which reads no WebP. */
export const portableArt = raw => packBinary("portable-art", raw)

/** A page of artwork as one player reads it. html_pages.blood names the conversions and keeps their results. */
export const convertPage = (input, ...what) => packBinary("page-convert", input, what)

function packBinary(op, input, more = []) {
  binary = cachedResolver() ?? run(join(root, "rend"), ["projects-path"]).trimEnd()
  const args = [root, process.cwd(), op, ...more]
  const maxBuffer = op === "page-convert" ? 96 << 20 : op === "web-colors" ? 65 << 20 : 32 << 20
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
