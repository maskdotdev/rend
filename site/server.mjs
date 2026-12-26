import { arcadeAssets, compileArcade } from "./cartridges.mjs"
import { hostedRiftfall } from "./hosted.mjs"
import { forkExample } from "./fork.mjs"
import { packages, trial } from "./delivery.mjs"
import { createServer } from "node:http"
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { join, extname, relative } from "node:path"
import { existsSync, readFileSync, mkdirSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { readProject } from "../tools/export/project.mjs"
import { wasm, artwork } from "../tools/pixels/build.mjs"
import { tapeFormat } from "../tools/pixels/tape.mjs"
import { playTrials } from "../tools/pixels/worker.mjs"
import { build, paths } from "../tools/siege/build.mjs"
import { createHash } from "node:crypto"
import { gzipSync, inflateSync } from "node:zlib"

const run = promisify(execFile)
const root = fileURLToPath(new URL("../", import.meta.url))
process.chdir(root)
const output = ".rend/site"
mkdirSync(output, { recursive: true })
const read = (path) => readFileSync(path, "utf8")
const games = { riftfall: readProject("riftfall"), quiver: readProject("quiver") }
const allowed = new Map()
const file = (url, path) => allowed.set(url, () => readFileSync(path))
const value = (url, bytes) => allowed.set(url, () => bytes)
const json = (url, data) => value(url, JSON.stringify(data))
const media = {
  ".mjs": "text/javascript",
  ".mp3": "audio/mpeg",
  ".js": "text/javascript",
  ".png": "image/png",
  ".blood": "text/plain; charset=utf-8",
  ".vert": "text/plain",
  ".frag": "text/plain",
  ".webp": "image/webp",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".woff2": "font/woff2",
}
for (const name of readdirSync("site/public")) file("/" + name, "site/public/" + name)
file("/", "site/public/index.html")
file("/logo.svg", "docs/rend.svg")
file("/pixel-preview.mjs", "platform/web/pixel-preview.mjs")
file("/renderer.mjs", "platform/web/renderer.mjs")
file("/game.mjs", "platform/web/game.mjs")
file("/buttons.mjs", "platform/web/buttons.mjs")
file("/sound.mjs", "platform/web/sound.mjs")
for (const name of ["clash", "scene"]) file("/" + name + ".blood", "examples/clash/src/" + name + ".blood")

file("/art/atlas.png", "examples/wispwake/assets/atlas.png")
for (const name of ["stage.vert", "stage.frag"]) file("/art/" + name, "engine/shaders/" + name)
for (const name of ["night", "day"]) file("/art/" + name + ".webp", "site/public/" + name + ".webp")
const mac = process.platform === "darwin" && process.arch === "arm64"
json("/tools.json", {
  compiler: execFileSync("./rend", ["blood", "--version"], { encoding: "utf8" }).trim(),
  mac,
})
await arcadeAssets(file, value)
const clashDir = mkdtempSync(join(output, "clash-"))
try {
  const module = join(clashDir, "clash.wasm")
  execFileSync("./tools/build-wasm", ["clash.frame", module])
  value("/clash.wasm", readFileSync(module))
} finally {
  rmSync(clashDir, { recursive: true, force: true })
}

file("/siege-player.mjs", "platform/web/siege.mjs")
file("/tape.mjs", "platform/web/pixel-tape.mjs")
file("/loss.rfr", "tests/riftfall/cases/46-loss.rfr")
for (const [name, pkg, weight] of [
  ["anton", "@fontsource/anton", "400"],
  ["manrope", "@fontsource-variable/manrope", "wght"],
  ["ibm-plex-mono", "@fontsource/ibm-plex-mono", "500"],
]) {
  file(
    "/" + name + ".woff2",
    "site/node_modules/" + pkg + "/files/" + name + "-latin-" + weight + "-normal.woff2",
  )
}
// Keep the existing pixel simulator and its memory layout as the only authority.
// Strip its Node loader and substitute a browser view for Buffer on the RGBA path.
const machine = read("tools/pixels/machine.mjs")
const browser =
  machine.slice(machine.indexOf("const SEEDED"), machine.indexOf("export async function machine")) +
  machine.slice(machine.indexOf("export function connect"))
if (!browser.startsWith("const SEEDED") || !browser.includes("export function connect"))
  throw Error("Check the simulator adapter")
value("/machine.mjs", "const Buffer = { from: (...args) => new Uint8ClampedArray(...args) };\n" + browser)
console.log("Preparing the local Rend exhibits…")
execFileSync("bun", [
  "--no-env-file",
  "build",
  "site/editor.mjs",
  "--target=browser",
  "--minify",
  "--outfile",
  join(output, "editor.mjs"),
])
file("/editor.mjs", join(output, "editor.mjs"))
for (const [name, game] of Object.entries(games)) {
  const path = await wasm(game, true)
  const art = game.art && (await artwork(game))
  file("/" + name + ".wasm", path)
  if (art) file("/" + name + ".rpk", art)
  json("/" + name + ".json", {
    project: game,
    format: tapeFormat(game),
    bytes: readFileSync(path).length,
    artBytes: art ? readFileSync(art).length : 0,
  })
}
const riftfall = await hostedRiftfall(games.riftfall)
value("/riftfall.html", riftfall.html)
value("/riftfall-player.mjs", riftfall.host)
const packagedGame = process.env.REND_SITE_BATTLE || "site/Grand-Siege.html"
if (process.env.REND_SITE_BATTLE || existsSync(packagedGame)) {
  const html = read(packagedGame)
  function section(id) {
    const data = html.match(new RegExp('id="' + id + '">([a-z0-9+/=]+)</script>', "i"))
    if (!data) throw Error("Missing Grand Siege data.")
    return Buffer.from(data[1], "base64")
  }
  value("/siege.wasm", inflateSync(section("battle")))
  value("/field.rpk", section("field"))
  value("/Grand-Siege.html", html)
} else {
  await build("web", { legion: "grand" })
  const grand = paths("grand")
  for (const name of ["siege.wasm", "field.rpk"]) file("/" + name, join(grand.out, name))
  file("/Grand-Siege.html", grand.page)
}
const editable = ["quiver.blood", "view.blood"]
const sources = Object.fromEntries(
  ["package.blood", "export.json", ...editable.map((f) => "src/" + f)].map((f) => [
    f,
    read("examples/quiver/" + f),
  ]),
)
json("/source.json", sources)
json("/fork.json", await forkExample())
const limits = [100, 1000, 5000]
const policies = games.riftfall.policies.filter((p) => !["eclipse", "breach"].includes(p))
async function compare({ a, b, count, seed }, signal) {
  if (
    !policies.includes(a) ||
    !policies.includes(b) ||
    a === b ||
    !limits.includes(count) ||
    !Number.isSafeInteger(seed) ||
    seed < 1 ||
    seed > 999999
  )
    throw Error("Choose two different policies, a supported run count and a seed from 1 to 999999.")
  const result = []
  for (const policy of [a, b]) {
    const report = await playTrials(games.riftfall, { policy, count, seed, rows: true, jobs: 4, signal })
    report.rows = report.rows.map(({ seed, inputs, outcome, hash, metrics }) => ({
      seed,
      inputs,
      outcome,
      hash,
      dodges: metrics.perfectDodges,
      kills: metrics.kills,
    }))
    result.push(report)
  }
  return result
}
json("/baseline.json", await compare({ a: "rush", b: "duelist", count: 1000, seed: 1 }))
// Remember the last few successful edits in this server process only.
const builds = new Map()
async function compile(body, target = "preview") {
  if (target === "macos" && !mac) throw Error("A Mac export needs an Apple silicon build host.")
  const source = { ...sources }
  for (const name of editable) {
    const src = body["src/" + name]
    if (typeof src !== "string" || !src.trim() || src.length > 64000)
      throw Error("Both Blood files are required and must fit in 64,000 characters each.")
    source["src/" + name] = src
  }
  const sourceHash = createHash("sha256").update(JSON.stringify(source)).digest("hex")
  const key = target + sourceHash
  if (builds.has(key)) return builds.get(key)
  const home = relative(root, mkdtempSync(join(root, output, "preview-")))
  try {
    mkdirSync(join(home, "src"))
    for (const [name, text] of Object.entries(source)) writeFileSync(join(home, name), text)
    try {
      await run(process.execPath, ["site/compile.mjs", home, target], {
        timeout: target === "preview" ? 30000 : 90000,
        maxBuffer: 512 * 1024,
      })
    } catch (e) {
      const lines = ([e.stdout, e.stderr].filter(Boolean).join("\n") || e.message)
        .replaceAll(home + "/src/", "")
        .replaceAll(root, "")
        .split("file://")[0]
        .trim()
      throw Error(lines.slice(0, 1900) || "Build failed. Check the two Blood files and try again.")
    }
    const receipt = target === "preview" ? null : JSON.parse(read(join(home, "receipt.json")))
    const bytes = readFileSync(join(home, receipt?.file ?? "game.wasm"))
    const build = { bytes, sourceHash, receipt }
    if (
      receipt &&
      (receipt.target !== target || createHash("sha256").update(bytes).digest("hex") !== receipt.sha256)
    )
      throw Error("The packaged game differs from the build receipt.")
    if (builds.size >= 12) builds.delete(builds.keys().next().value)
    builds.set(key, build)
    return build
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
// A failing assertion is the expected result from this deliberately faulty
// rule. Other process failures must never be presented as a successful search.
async function diagnose() {
  const dir = mkdtempSync(join(output, "targets-"))
  const file = join(dir, "tap.rendcase")
  try {
    let found
    try {
      await run(
        "./rend",
        ["explore", "--seed", "42", "--trials", "10000", "--rule", "faulty", "--save", file, "--json"],
        { timeout: 30000 },
      )
    } catch (e) {
      if (e.code !== 1 || !e.stdout) throw e
      found = JSON.parse(e.stdout)
    }
    if (found?.code !== "assertion_failed" || found.ok !== false) throw Error("No failing case was found.")
    const { stdout } = await run("./rend", ["retry", file, "--repeat", "100", "--json"], { timeout: 30000 })
    const retry = JSON.parse(stdout)
    if (!retry.ok || !retry.assertion_passed || retry.repeats !== 100)
      throw Error("Corrected rule failed the retry.")
    return {
      stats: found.stats,
      expected: found.expected,
      actual: found.actual,
      at: found.first_failure,
      retry,
      tape: read(file),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const port = Number(process.env.PORT || 4317)
const local = new Set(["127.0.0.1:" + port, "localhost:" + port])
const active = new Set()
let stock
function packaged() {
  stock ??= packages().catch((error) => {
    stock = null
    throw error
  })
  return stock
}
createServer(async (req, res) => {
  const end = (status, body, type = "text/plain") => {
    res.setHeader("Content-Type", type)
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    )
    if (
      body.length > 20000 &&
      /gzip/.test(req.headers["accept-encoding"] || "") &&
      !type.includes("woff2") &&
      !type.startsWith("image/")
    ) {
      body = gzipSync(body, { level: 2 })
      res.setHeader("Content-Encoding", "gzip")
    }
    res.writeHead(status)
    res.end(body)
  }
  const host = req.headers.host
  if (!local.has(host)) return end(403, "Local access only")
  const path = req.url.split("?")[0]
  if (req.method === "GET" && ["/platforms.json", "/Quiver.zip", "/Quiver.html"].includes(path)) {
    try {
      const { report, files } = await packaged()
      if (path === "/platforms.json") return end(200, JSON.stringify(report), "application/json")
      const payload = files.get(path.endsWith("zip") ? "macos" : "web")
      if (!payload) return end(404, "This host has no Mac build.")
      res.setHeader("Content-Disposition", "attachment; filename=" + path.slice(1))
      return end(200, payload, "application/octet-stream")
    } catch (e) {
      return end(500, e.message.slice(0, 400))
    }
  }
  if (req.method === "GET" && allowed.has(path)) {
    if (path === "/Grand-Siege.html")
      res.setHeader("Content-Disposition", 'attachment; filename="Grand-Siege.html"')
    return end(
      200,
      allowed.get(path)(),
      media[extname(path)] || (path === "/" ? "text/html" : "application/octet-stream"),
    )
  }
  if (
    req.method !== "POST" ||
    !["/compare", "/compile-game", "/compile", "/offline", "/mac", "/trial", "/diagnose"].includes(path)
  )
    return end(404, "Not found")
  if (
    req.headers.origin !== "http://" + host ||
    req.headers["content-type"] !== "application/json" ||
    req.headers["x-rend-site"] !== "1"
  )
    return end(403, "Open the local site first.")
  if (active.has(path)) return end(429, "A run is already in progress. Try again when it finishes.")
  active.add(path)
  try {
    let text = ""
    req.setEncoding("utf8")
    for await (const part of req) {
      text += part
      if (text.length > 150000) throw Error("Project too large")
    }
    const body = JSON.parse(text)
    if (path === "/diagnose") return end(200, JSON.stringify(await diagnose()), "application/json")
    if (path === "/offline" || path === "/mac") {
      const { bytes, sourceHash, receipt } = await compile(body, path === "/mac" ? "macos" : "web")
      res.setHeader("X-Rend-Source", sourceHash)
      res.setHeader("X-Rend-Receipt", encodeURIComponent(JSON.stringify(receipt)))
      return end(200, bytes, "application/octet-stream")
    }
    if (path === "/trial") {
      const base = (await packaged()).files.get("web")
      const { bytes: revision } = await compile(body, "web")
      return end(200, JSON.stringify(await trial(games.quiver, base, revision)), "application/json")
    }
    if (path === "/compile-game")
      return end(200, await compileArcade(body.name, body.files), "application/wasm")
    if (path === "/compile") return end(200, (await compile(body)).bytes, "application/wasm")
    const abort = new AbortController()
    res.on("close", () => abort.abort())
    return end(200, JSON.stringify(await compare(body, abort.signal)), "application/json")
  } catch (e) {
    if (!res.destroyed) end(400, e.message)
  } finally {
    active.delete(path)
  }
}).listen(port, "127.0.0.1", () => console.log("Rend is ready at http://127.0.0.1:" + port))
