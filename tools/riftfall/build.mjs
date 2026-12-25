// Every target consumes the same Blood package. Headless runs need no artwork,
// window system or JS code inside the simulation loop.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"
import { embed } from "../lib/embed.mjs"
import { tapeHeader, tapeScript } from "../pixels/tape.mjs"
import { assets } from "../../examples/riftfall/layout.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const out = join(root, ".rend/riftfall")
const here = (...parts) => resolve(root, ...parts)
const read = file => readFileSync(here(file))
const source = file => read(file).toString("utf8")
export const project = JSON.parse(source("examples/riftfall/export.json"))
const mac = process.platform === "darwin"
const compiler = process.env.CC || "cc"
const warnings = ["-Wall", "-Wextra", "-Werror"]
const platform = mac ? ["-mmacosx-version-min=15.0", "-Wl,-dead_strip"] : ["-Wl,--gc-sections"]

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: ["ignore", 2, 2] })
}

function digest(files, base = "") {
  const hash = createHash("sha256").update(base)
  for (const file of files) hash.update(file).update("\0").update(read(file))
  return hash.digest("hex").slice(0, 24)
}

function list(dir, pattern = /./) {
  return readdirSync(here(dir), { recursive: true }).filter(name => pattern.test(name))
    .sort().map(name => join(dir, name))
}

function revision() {
  return digest(["rend", "workspace.blood", "package.lock", "tools/build-wasm", "tools/riftfall/build.mjs",
    "examples/riftfall/package.blood", "engine/package.blood", ...["engine/src", "examples/riftfall/src"]
      .flatMap(dir => list(dir, /\.blood$/)).filter(path => !path.endsWith("_tests.blood"))],
  [process.platform, process.arch, process.env.BLOOD, compiler].join("\0"))
}

// Publish an immutable directory with one rename. A simultaneous build of
// the same revision can win the race without invalidating a running client.
async function cached(kind, key, write) {
  const parent = join(out, kind)
  const rev = key()
  const to = join(parent, rev)
  if (existsSync(to)) return to
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, ".build-"))
  try {
    await write(dir)
    if (rev !== key()) throw Error("Riftfall source changed during the build. Run it again.")
    try { renameSync(dir, to) }
    catch (error) { if (!existsSync(to) || !["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error }
    return to
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function library() {
  return cached("blood", revision, dir => {
    run("./rend", ["blood", "build", "riftfall.export_reset", "--release", "--opt", "3",
      "--emit", "staticlib", ...(mac ? ["--lto", "thin"] : []), "--rt-prefix", "game",
      "--emit-header", join(dir, "riftfall.h"), "-o", join(dir, "riftfall.a")])
  })
}

export async function wasm() {
  const dir = await cached("wasm", revision, dir =>
    run("./tools/build-wasm", ["riftfall.export_reset", join(dir, "riftfall.wasm")]))
  return join(dir, "riftfall.wasm")
}

export async function trials() {
  const lib = await library()
  const dir = await cached("agents", () => digest(["tools/riftfall/trials.c"], lib), dir => {
    run(compiler, ["-std=c11", "-O3", ...warnings, ...platform, "-pthread", "-I", lib,
      "tools/riftfall/trials.c", join(lib, "riftfall.a"), ...(mac ? [] : ["-ldl", "-lm"]), "-o", join(dir, "trials")])
  })
  return join(dir, "trials")
}

export async function artwork() {
  if (!existsSync(here("examples/fractara/node_modules/@napi-rs/canvas"))) {
    run("npm", ["ci", "--prefix", "examples/fractara", "--no-fund", "--no-audit"])
  }
  const { pack, recordings } = await import("../../examples/riftfall/art.mjs")
  const key = () => digest(["examples/fractara/package-lock.json", "examples/riftfall/art.mjs",
    "examples/riftfall/layout.mjs", "tools/lib/rans.mjs", "tools/lib/plates.mjs", "tools/lib/tiles.mjs", "tools/lib/cue.mjs", ...list(assets, /\.(webp|mrl)$/), ...recordings])
  const dir = await cached("art", key, async dir => {
    const { bytes, report } = await pack()
    writeFileSync(join(dir, "game.rpk"), bytes)
    writeFileSync(join(dir, "sizes.json"), JSON.stringify(report, null, 2) + "\n")
  })
  return join(dir, "game.rpk")
}

const pack = data => deflateSync(data, { level: 9 }).toString("base64")

// Only the host goes through the bundler. The large binary block stays
// outside the JavaScript parser, both here and in the browser.
function minifyHost(dir, source) {
  const entry = join(dir, "host.mjs")
  const result = join(dir, "host.min.mjs")
  writeFileSync(entry, source)
  run("bun", ["--no-env-file", "build", entry, "--target=browser", "--format=esm",
    "--minify", "--outfile", result])
  const script = readFileSync(result, "utf8").replace(/<\/script/gi, "<\\/script")
  rmSync(entry)
  rmSync(result)
  return script
}

export async function web({ demo = false, tape = null, rematch = false } = {}) {
  const [module, art] = await Promise.all([wasm(), artwork()])
  const sources = ["platform/web/riftfall.html", "platform/web/riftfall.mjs",
    "platform/web/unpack.mjs", "tools/lib/embed.mjs"]
  const codec = tapeScript(project)
  const key = () => digest(sources, module + art + demo + rematch + (tape ? pack(tape) : "") + codec)
  const dir = await cached("web", key, dir => {
    const [template, host, unpacker] = sources.map(source)
    const code = deflateSync(read(module), { level: 9 })
    const payload = Buffer.concat([code, read(art)])
    const helpers = codec + unpacker.replace(/^export /gm, "")
    const inline = helpers + "\n" + host.replace("@DEMO@", String(Number(demo)))
      .replace("@TAPE@", tape ? pack(tape) : "").replace("@CODE@", code.length)
      .replace("@LENGTH@", payload.length).replace("@REMATCH@", String(Number(rematch)))
    // The payload is raw script text, never part of the executable JavaScript.
    // Do both substitutions in a single pass so no input can be interpreted as a token.
    const script = minifyHost(dir, inline)
    const html = template.replace(/@(HOST|GAME)@/g, (_, key) => key === "HOST" ? script : embed(payload))
    writeFileSync(join(dir, "Riftfall.html"), html)
  })
  return join(dir, "Riftfall.html")
}

const host = "platform/native/macos"
export async function native({ qa = false } = {}) {
  if (!mac || process.arch !== "arm64") throw Error("Riftfall native requires macOS 15 on Apple silicon. Try ./rend riftfall web.")
  const [lib, art] = await Promise.all([library(), artwork()])
  const name = qa ? "Riftfall Test.app" : "Fractara Riftfall.app"
  const format = tapeHeader(project)
  const key = () => digest([...list(host, /^(rift.*|pixel_tape)\.(m|h|plist)$/), "tools/riftfall/lantern.mjs",
    ...(qa ? ["tests/riftfall/rift_qa.h"] : [])], lib + art + format)
  const dir = await cached(qa ? "qa" : "mac", key, async dir => {
    const bundle = join(dir, name)
    const contents = join(bundle, "Contents"), resources = join(contents, "Resources")
    const exe = join(contents, "MacOS/Riftfall")
    mkdirSync(join(contents, "MacOS"), { recursive: true })
    mkdirSync(resources)
    writeFileSync(join(contents, "Info.plist"), read(join(host, "riftfall.plist")))
    writeFileSync(join(resources, "game.rpk"), read(art))
    writeFileSync(join(dir, "pixel_tape_format.h"), format)
    const { lantern } = await import("./lantern.mjs")
    writeFileSync(join(resources, "Lantern.icns"), await lantern())
    run("xcrun", ["clang", "-std=gnu11", "-O3", "-fobjc-arc", ...warnings, ...platform, "-I", lib, "-I", dir,
      ...(qa ? ["-DRIFT_QA", "-I", "tests/riftfall"] : []),
      join(host, "riftfall.m"), join(host, "rift_devices.m"), join(lib, "riftfall.a"),
      "-framework", "Cocoa", "-framework", "QuartzCore", "-framework", "IOSurface",
      "-framework", "AudioToolbox", "-framework", "IOKit", "-lz", "-o", exe])
    run("xcrun", ["strip", "-x", exe])
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle])
    run("codesign", ["--verify", "--strict", "--deep", bundle])
  })
  return join(dir, name)
}
