// ./rend export. Build Blood once and pass the same files to each platform packager.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { buildGame, readProject, sha256 } from "./project.mjs"
import { verify } from "./verify.mjs"
import { web } from "./web.mjs"

const help = `Usage  ./rend export GAME [options]

  ./rend export sunskip
  ./rend export wispwake --targets macos,web,android
  ./rend export check wispwake --runs 100
  ./rend export sunskip --target windows --arch x64 --version 2 --json

Create standalone, offline games. The default is a single playable web page.

  --target NAME     web, macos, linux, windows, android, ios-simulator or ios
  --targets LIST    export several, separated by commas
  --arch ARCH       arm64 or x64 (default host on Mac and Linux, x64 on Windows)
  --version N       positive build number, default 1
  --out DIR         output root, default .rend/exports
  --runs N          with check, replay every packaged sample game N times
  --json            report the artifact paths, sizes and file hashes
  --verbose         show compiler and packaging output

Build Linux on Linux (cross builds use a GNU toolchain) and Apple apps on macOS.
Android uses a local test key.
The iOS device app must be signed and provisioned before installation. No upload.`

const root = fileURLToPath(new URL("../../", import.meta.url))
const state = join(root, ".rend/export")
const MiB = 1 << 20
const platforms = {
  web: ["wasm32"], macos: [process.arch, "arm64", "x64"], linux: [process.arch, "arm64", "x64"],
  windows: ["x64", "arm64"], android: ["arm64"], "ios-simulator": ["arm64"], ios: ["arm64"],
}

function target(name, requested) {
  if (!Object.hasOwn(platforms, name)) throw Error(`Unknown target '${name}'. Run ./rend help export.`)
  const arch = name === "web" ? "wasm32" : requested || platforms[name][0]
  if (!platforms[name].includes(arch)) throw Error(`Cannot build ${name} for ${arch} here`)
  if (["macos", "ios", "ios-simulator"].includes(name) && process.platform !== "darwin") {
    throw Error(`Build ${name} on macOS with Xcode`)
  }
  if (name === "linux" && process.platform !== "linux") throw Error("Build Linux exports on a Linux host")
  return { name, arch, key: name === "web" ? name : `${name}-${arch}` }
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" }, verbose: { type: "boolean" },
      target: { type: "string" }, targets: { type: "string" }, arch: { type: "string" },
      runs: { type: "string" }, out: { type: "string" }, version: { type: "string", default: "1" },
    },
  })
  if (values.help || positionals[0] === "help") return
  const check = positionals[0] === "check"
  if (check) positionals.shift()
  if (!check && values.runs !== undefined) throw Error("--runs is only available with export check")
  if (check && (values.target !== undefined || values.targets !== undefined || values.arch !== undefined)) {
    throw Error("export check reads every target in the game’s version folder")
  }
  if (!/^[1-9][0-9]{0,5}$/.test(values.runs ?? "1")) throw Error("--runs must be an integer from 1 to 999999")
  if (positionals.length !== 1) throw Error("Choose one game. Try ./rend export sunskip")
  if (values.target !== undefined && values.targets !== undefined) throw Error("Use --target or --targets once")
  if (values.arch !== undefined && !["arm64", "x64"].includes(values.arch)) throw Error("--arch accepts arm64 or x64")
  if (!/^[1-9][0-9]{0,7}$/.test(values.version)) throw Error("--version must be an integer from 1 to 99999999")
  const targets = (values.targets ?? values.target ?? "web").split(",").map(s => target(s.trim(), values.arch))
  if (new Set(targets.map(t => t.key)).size !== targets.length) throw Error("Remove the repeated target")
  const out = values.out ? resolve(values.out) : join(root, ".rend/exports")
  return { ...values, check, runs: Number(values.runs ?? 1), name: positionals[0], version: Number(values.version), targets, out }
}

function run(command, args, env, cwd = root) {
  const result = spawnSync(command, args, {
    cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 16 * MiB,
  })
  if (result.error?.code === "ENOENT") throw Error(`Install ${command} to use this exporter`)
  if (result.error) throw result.error
  if (run.verbose || result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  if (result.status !== 0) throw Error(`${command} failed (${result.signal || result.status})`)
  return result.stdout
}

function native(game, { name, key, arch }, version, stage, artifact) {
  const build = join(state, "build", key)
  const out = join(stage, "app")
  mkdirSync(out)
  mkdirSync(build, { recursive: true })
  run("./tools/export/native", [], {
    REND_ID: game.id, REND_TITLE: game.title, REND_ARCH: arch, REND_TARGET: name,
    REND_VERSION: String(version), REND_SPRITES: game.sprites ? "ON" : "OFF",
    REND_BUNDLE: game.bundle, REND_BUILD: build, REND_OUT: out,
    REND_JOBS: String(Math.min(8, availableParallelism())),
  })
  if (name === "android") renameSync(join(out, game.title + ".apk"), artifact)
  else run("zip", ["-q", "-9", "-X", "-r", artifact, "."], { ZIPOPT: "", COPYFILE_DISABLE: "1" }, out)
}

function measure(game, name, artifact) {
  const sizes = JSON.parse(run("python3", ["tools/export/measure.py", name, artifact]))
  if (sizes.files.length !== Object.keys(game.files).length ||
      sizes.files.some(f => !game.files[f.name] || f.sha256 !== sha256(game.files[f.name]))) {
    throw Error(`${name} changed the game files during packaging`)
  }
  const shellLimit = (name === "web" ? 1 : 8) * MiB
  if (sizes.shellBytes > shellLimit) throw Error(`${name} shell exceeds its ${shellLimit} byte budget`)
  if (sizes.contentBytes > 8 * MiB) throw Error(`${name} content exceeds its 8 MiB budget`)
  return sizes
}

function pack(game, platform, { out, version }) {
  const { name, arch, key } = platform
  const folder = join(out, game.name, "v" + version, key)
  const filename = name === "web" ? "index.html" : game.title + (name === "android" ? ".apk" : ".zip")
  const artifact = join(folder, filename)
  const receipt = join(folder, "receipt.json")
  mkdirSync(folder, { recursive: true })
  if (existsSync(artifact) || existsSync(receipt)) {
    const previous = existsSync(receipt) && JSON.parse(readFileSync(receipt, "utf8"))
    if (previous?.format !== "rend.export.1" || previous.id !== game.id ||
        (existsSync(artifact) && previous.sha256 !== sha256(readFileSync(artifact)))) {
      throw Error(`Refusing to overwrite unrelated files in ${folder}. Pick another --out or --version.`)
    }
  }
  const stage = mkdtempSync(join(folder, ".stage-"))
  try {
    const temp = join(stage, filename)
    if (name === "web") web(game, version, temp, run)
    else native(game, platform, version, stage, temp)
    const sizes = measure(game, name, temp)
    const result = {
      format: "rend.export.1", id: game.id, version, target: name, arch, renderer: game.renderer,
      controls: game.controls, file: filename, sha256: sha256(readFileSync(temp)), ...sizes,
    }
    writeFileSync(join(stage, "receipt.json"), JSON.stringify(result, null, 2) + "\n")
    renameSync(temp, artifact)
    renameSync(join(stage, "receipt.json"), receipt)
    return { artifact, receipt, ...result }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function main() {
  const opts = options()
  if (!opts) return console.log(help)
  process.chdir(root)
  run.verbose = opts.verbose
  const project = readProject(opts.name)
  if (opts.check) return verify(project, opts, run)
  mkdirSync(state, { recursive: true })
  const bundle = mkdtempSync(join(state, "game-"))
  try {
    const game = buildGame(project, bundle, run)
    const exports = []
    for (const platform of opts.targets) {
      console.error(`Exporting ${game.title} for ${platform.key}…`)
      const result = pack(game, platform, opts)
      exports.push(result)
      if (!opts.json) {
        console.log(result.artifact)
        console.log(`  ${result.compressedBytes.toLocaleString("en-US")} bytes compressed, including ${result.shellBytes.toLocaleString("en-US")} for the player`)
        if (platform.name === "ios") console.log("  Sign and provision the device app before installing it.")
      }
    }
    if (opts.json) console.log(JSON.stringify({ game: game.name, exports }))
  } finally {
    rmSync(bundle, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error("rend export: " + error.message)
  process.exitCode = 1
}
