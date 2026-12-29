// ./rend export. Build Blood once and pass the same files to each platform packager.
import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { tools } from "../lib/tools.mjs"
import { targets as platforms, playerFor } from "./targets.mjs"
import { projects } from "./resolver.mjs"
import { lightBudget } from "./budget.mjs"
import { buildLight } from "./light.mjs"
import { called, buildGame, gameArgument, readGame, sha256 } from "./project.mjs"
import { downloadName, inspect, packageKey, siteFiles, verify } from "./verify.mjs"
import { web } from "./web.mjs"

const help = `Usage  ./rend export GAME [options]

  ./rend export sunskip
  ./rend export wispwake --targets macos,web,android
  ./rend export check wispwake --runs 100
  ./rend export sunskip --target windows --arch x64 --version 2 --json
  ./rend export sunskip --target macos --player both
  ./rend export sunskip --target macos --player light

Create standalone games. The default is a single offline web page.

  --target NAME     web, online, macos, linux, windows, android, ios-simulator or ios
                    online makes a folder for a site, from a game with a typed world
  --targets LIST    export several, separated by commas
  --arch ARCH       arm64 or x64 (default host on Mac and Linux, x64 on Windows)
  --player KIND     session by default, portable to force SDL on Mac
                    cartridge for compact games, also sdl, blood, both or light
  --version N       positive build number, default 1
  --out DIR         output root, default .rend/exports
  --runs N          with check, replay every packaged sample game N times,
                    or play N seeds of a session export
  --json            report the artifact paths, sizes and file hashes
  --interpret       leave the machine code out of a portable session package. It is smaller and slower
  --pace            put a stopwatch into the portable player and let the game's bot play. The package installs beside
                    the game, never over it, and goes to .rend/measure. Give its pace.json to ./rend pace GAME --from
  --seconds N       with --pace, how long it measures, default 1200
  --verbose         show compiler and packaging output

Build Linux on Linux (cross builds use a GNU toolchain) and Apple apps on macOS.
The Blood and light players need an Apple silicon Mac and a one-button sprite game.
Light draws on a 320×180 grid and checks memory.json before packaging.
Run ./tools/check-light --live to measure Sunskip in a real window.
Session players include input recording, the game’s controls, saves and its playable demos.
Android uses a local test key.
The iOS device app must be signed and provisioned before installation. No upload.`

const root = fileURLToPath(new URL("../../", import.meta.url))
const state = join(root, ".rend/export")
const MiB = 1 << 20

function target(name, requested) {
  if (!Object.hasOwn(platforms, name)) throw Error(`Unknown target '${name}'. Run ./rend help export.`)
  const native = name === "macos" || name === "linux"
  const arch = name === "web" || name === "online" ? "wasm32" : requested || (native ? process.arch : platforms[name][0])
  if (!platforms[name].includes(arch)) throw Error(`Cannot build ${name} for ${arch} here`)
  if (["macos", "ios", "ios-simulator"].includes(name) && process.platform !== "darwin") {
    throw Error(`Build ${name} on macOS with Xcode`)
  }
  if (name === "linux" && process.platform !== "linux") throw Error("Build Linux exports on a Linux host")
  return { name, arch, key: packageKey(name, arch) }
}

/** Replaces the SDL player for macOS, or adds the Blood one beside it. Every other target is always SDL or web. */
function withPlayers(targets, choice) {
  if (choice === undefined || ["session", "portable", "cartridge"].includes(choice)) return targets
  if (!["sdl", "blood", "both", "light"].includes(choice)) {
    throw Error("--player accepts sdl, blood or both, or light for compact cartridges, cartridge, portable or session")
  }
  if (choice === "sdl") {
    if (targets.every(t => t.arch === "wasm32")) throw Error("--player sdl needs a native target, such as --target macos")
    return targets
  }
  const mac = targets.find(t => t.name === "macos")
  if (!mac) throw Error(`--player ${choice} needs the macos target`)
  if (mac.arch !== "arm64" || process.arch !== "arm64") {
    throw Error(`--player ${choice} needs --arch arm64 on an Apple silicon Mac`)
  }
  const player = choice === "both" ? "blood" : choice
  const chosen = { ...mac, player, key: packageKey(mac.name, mac.arch, player) }
  return targets.flatMap(t => t !== mac ? t : choice === "both" ? [mac, chosen] : chosen)
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" }, verbose: { type: "boolean" },
      target: { type: "string" }, targets: { type: "string" }, arch: { type: "string" },
      player: { type: "string" }, interpret: { type: "boolean" }, pace: { type: "boolean" }, seconds: { type: "string" }, runs: { type: "string" }, out: { type: "string" }, version: { type: "string", default: "1" },
    },
  })
  if (values.help || positionals[0] === "help") return
  const check = positionals[0] === "check"
  if (check) positionals.shift()
  if (!check && values.runs !== undefined) throw Error("--runs is only available with export check")
  if (check) {
    const flag = ["target", "targets", "arch", "player", "interpret", "pace"].find(key => values[key] !== undefined)
    if (flag) throw Error(`Remove --${flag}. export check reads every target and player in the game’s version folder`)
  }
  if (!/^[1-9][0-9]{0,5}$/.test(values.runs ?? "1")) throw Error("--runs must be an integer from 1 to 999999")
  if (positionals.length !== 1) throw Error("Choose one game. Try ./rend export sunskip")
  if (values.target !== undefined && values.targets !== undefined) throw Error("Use --target or --targets once")
  if (values.arch !== undefined && !["arm64", "x64"].includes(values.arch)) throw Error("--arch accepts arm64 or x64")
  if (!/^[1-9][0-9]{0,7}$/.test(values.version)) throw Error("--version must be an integer from 1 to 99999999")
  const targets = (values.targets ?? values.target ?? "web").split(",").map(s => target(s.trim(), values.arch))
  if (new Set(targets.map(t => t.key)).size !== targets.length) throw Error("Remove the repeated target")
  if (values.seconds !== undefined && !values.pace) throw Error("--seconds goes with --pace")
  if (values.pace) {
    if (values.out || values.player) throw Error("--pace measures the portable player and always goes to .rend/measure")
    if (targets.some(({ arch }) => arch === "wasm32")) throw Error("A page has a stopwatch of its own. Use ./rend pace GAME --on page")
    if (!/^[1-9][0-9]{0,3}$/.test(values.seconds ?? "1200") || values.seconds > 1800) throw Error("--seconds must be an integer from 1 to 1800")
    values.player = "portable"
  }
  const out = values.out ? resolve(values.out) : join(root, values.pace ? ".rend/measure" : ".rend/exports")
  return {
    ...values, check, runs: Number(values.runs ?? 1), name: gameArgument(positionals[0]), version: Number(values.version), out,
    targets: withPlayers(targets, values.player).map(target => ({ ...target, interpret: values.interpret,
      ...(values.pace && { pace: { id: randomBytes(16).toString("hex"), seconds: Number(values.seconds ?? 1200) } }) })),
  }
}

function run(command, args, { cwd = root, env, input, maxBuffer = 16 * MiB } = {}) {
  const result = spawnSync(command, args, {
    cwd, env: { ...process.env, ...env }, encoding: "utf8", input, maxBuffer,
  })
  if (result.error?.code === "ENOENT") throw Error(`Install ${command} to use this exporter`)
  if (result.error) throw result.error
  if (run.verbose || result.status !== 0) {
    if (result.stdout && !input) process.stderr.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  if (result.status !== 0) throw Error(`${command} failed (${result.signal || result.status})`)
  return result.stdout
}

function native(game, { name, key, arch, player = "sdl" }, version, stage, artifact) {
  const build = join(state, "build", key)
  const out = join(stage, "app")
  mkdirSync(out)
  mkdirSync(build, { recursive: true })
  const env = {
    REND_ID: game.id, REND_TITLE: game.title, REND_ARCH: arch, REND_TARGET: name, REND_PLAYER_KIND: player,
    REND_PORTRAIT: game.height > game.width ? "ON" : "OFF",
    REND_VERSION: String(version), REND_SPRITES: game.sprites ? "ON" : "OFF",
    REND_BUNDLE: game.bundle, REND_BUILD: build, REND_OUT: out,
    REND_JOBS: String(Math.min(8, availableParallelism())),
  }
  if (player === "light") {
    const files = Object.entries(game.files).map(([name, data]) => ({ name, bytes: data.length, sha256: sha256(data) }))
    const { poolLimitBytes, headlessLimitBytes } = lightBudget(game, files)
    env.REND_LIGHT_POOL_BYTES = String(poolLimitBytes)
    env.REND_LIGHT_HEADLESS_BYTES = String(headlessLimitBytes)
  }
  run("./tools/export/native", [], { env })
  if (name === "android") renameSync(join(out, game.title + ".apk"), artifact)
  else run("zip", ["-q", "-9", "-X", "-r", artifact, "."], { cwd: out, env: { ZIPOPT: "", COPYFILE_DISABLE: "1" } })
}

/** Writes a packet game with its player and measures the result. */
function make(game, platform, version, temp) {
  const { name, arch, player } = platform
  if (name === "web") web(game, version, temp, run)
  else native(game, platform, version, dirname(temp), temp)
  const [{ sizes }] = inspect(game, [{ target: name, arch, player, version, artifact: temp }], run)
  if (sizes.files.length !== Object.keys(game.files).length ||
      sizes.files.some(f => !game.files[f.name] || f.sha256 !== sha256(game.files[f.name]))) {
    throw Error(`${name} changed the game files during packaging`)
  }
  return { ...sizes, ...(player === "light" && { memory: lightBudget(game, sizes.files) }) }
}

async function pack(game, platform, { out, version }, make, contentOf) {
  const { name, arch, player, key, pace } = platform
  const release = join(out, game.name, "v" + version)
  const existing = releaseKind(game, { out, version })
  if (existing && existing !== (typeof game.controls === "object" ? "session" : "cartridge")) {
    throw Error("A session export and a legacy cartridge need separate versions or output directories")
  }
  const folder = join(release, key)
  const filename = downloadName(game.title, name)
  const artifact = join(folder, filename)
  const receipt = join(folder, "receipt.json")
  mkdirSync(release, { recursive: true })
  if (existsSync(artifact) || existsSync(receipt)) {
    const previous = existsSync(receipt) && JSON.parse(readFileSync(receipt, "utf8"))
    const unchanged = () => {
      if (!existsSync(artifact)) return true
      if (name !== "online") return previous.sha256 === sha256(readFileSync(artifact))
      const files = siteFiles(artifact)
      return previous.sha256 === files[0].sha256 && isDeepStrictEqual(previous.site, files)
    }
    if (previous?.format !== "rend.export.1" || previous.id !== game.id || !unchanged()) {
      throw Error(`Refusing to overwrite unrelated files in ${folder}. Pick another --out or --version.`)
    }
  }
  // A failed first build must leave the other players in this release checkable.
  const stage = mkdtempSync(join(release, ".stage-"))
  try {
    const temp = join(stage, filename)
    const content = await contentOf?.()
    if (pace) pace.content = content
    const sizes = await make(game, platform, version, temp, run)
    if (content !== await contentOf?.()) throw Error(`${game.title} changed during the export. Run it again.`)
    const result = {
      format: "rend.export.1", id: game.id, version, target: name, arch, player,
      renderer: game.renderer, controls: game.controls, file: filename, ...(content && { content }), ...(pace && { pace: { id: pace.id, seconds: pace.seconds } }), ...sizes,
    }
    writeFileSync(join(stage, "receipt.json"), JSON.stringify(result, null, 2) + "\n")
    mkdirSync(folder, { recursive: true })
    if (name === "online" && existsSync(artifact)) renameSync(artifact, join(stage, "old"))
    renameSync(temp, artifact)
    renameSync(join(stage, "receipt.json"), receipt)
    return { artifact, receipt, ...result }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

/** Packs each target and prints its path and size, or one JSON object at the end. */
async function report(project, opts, gameFor, make, contentOf) {
  const exports = []
  for (const platform of opts.targets) {
    console.error(`Exporting ${project.title} for ${platform.key}…`)
    const result = await pack(gameFor(platform), platform, opts, make, contentOf)
    exports.push(result)
    if (!opts.json) {
      console.log(result.artifact)
      const bytes = n => n.toLocaleString("en-US")
      const gzip = platform.name === "web" ? `, ${bytes(result.compressedBytes)} with gzip` : ""
      console.log(`  ${bytes(result.downloadBytes)} bytes${gzip}, including ${bytes(result.shellBytes)} for the player`)
      if (result.initialBytes) console.log(`  ${bytes(result.initialBytes)} bytes to open the game, ${Object.entries(result.opening).map(([part, size]) => `${part} ${bytes(size)}`).join(", ")}`)
      if (result.firstPictures?.prefetchBytes) {
        const { count, bytes: total, prefetchBytes } = result.firstPictures
        console.log(`  Up to ${bytes(total)} more bytes in the first second for ${count} requested pictures and ${bytes(prefetchBytes)} bytes of predicted previews`)
      } else if (result.firstPictures) console.log(`  ${bytes(result.firstPictures.bytes)} bytes more for the ${result.firstPictures.count} pictures that the game asks for in its first second${project.messages?.adapter ? ", before its server has said anything" : ""}`)
      if (result.memory) {
        const { namedBytes, namedLimitBytes } = result.memory
        console.log(`  Named buffers use ${bytes(namedBytes)} of ${bytes(namedLimitBytes)} bytes. Headless check passed.`)
        console.log("  Use a live check to measure foreground memory.")
      }
      if (platform.pace) console.log(`  It plays by itself for ${platform.pace.seconds} seconds and leaves pace.json. Then run ./rend pace ${called(project)} --from pace.json --hardware ${platform.name === "ios-simulator" ? "simulator" : "physical --power battery"}`)
      if (platform.name === "ios") console.log("  Sign and provision the device app before installing it.")
    }
  }
  if (opts.json) console.log(JSON.stringify({ game: project.name, exports }))
}

// Keep adding targets to an existing version in its original format. A corrupt
// or mixed folder must fail before dispatching to a verifier or replacing a file.
function releaseKind(project, { out, version }) {
  const folder = join(out, project.name, "v" + version)
  if (!existsSync(folder)) return
  let kind
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue
    const path = join(folder, entry.name, "receipt.json")
    if (!existsSync(path)) continue
    const { controls } = JSON.parse(readFileSync(path, "utf8"))
    const next = typeof controls === "object" ? "session" : "cartridge"
    if (kind && kind !== next) throw Error("A release cannot mix sessions with compact cartridges")
    kind = next
  }
  return kind
}

async function main() {
  const opts = options()
  if (!opts) return console.log(help)
  process.chdir(root)
  run.verbose = opts.verbose
  const { project, targets } = projects("export", [opts.name, opts.player ?? ""])
  for (const target of opts.targets) if (target.name === "online") playerFor(targets, target)
  // Keep compact releases and standalone four-field cartridges reproducible.
  const compact = typeof project.controls === "string"
  const existing = compact && releaseKind(project, opts)
  const session = !compact || (opts.player ? ["session", "portable"].includes(opts.player) :
    existing ? existing === "session" : existsSync(join(project.home, "session.json")))
  if (session) {
    const game = compact ? readGame(opts.name) : project, player = await import("../pixels/export.mjs")
    if (opts.check) return player.verify(game, opts, run)
    player.accept(game, opts, compact ? undefined : targets)
    if (opts.pace && !project.demo) throw Error(`${project.title} has no bot that plays it, so nothing could be measured`)
    // An identity of its own keeps the installed game and its saves out of this.
    const shown = opts.pace ? { ...game, id: game.id + ".pace", title: game.title + " Pace", display: game.display + " Pace" } : game
    return report(game, opts, () => shown, (game, target, version, temp, run) =>
      player.make(game, target, version, temp, run, native), () => player.content(game))
  }
  if (opts.check) return verify(project, opts, run)
  const blood = opts.targets.some(t => t.player === "blood")
  const light = opts.targets.some(t => t.player === "light")
  if ((blood || light) && !(project.sprites && project.arcade)) {
    throw Error(`The ${blood ? "Blood" : "light"} player needs a one-button sprite game, and ${project.title} is not one`)
  }
  tools("wasm")
  if (opts.targets.some(t => t.name === "web")) tools("bun")
  mkdirSync(state, { recursive: true })
  const bundle = mkdtempSync(join(state, "game-"))
  try {
    const game = opts.targets.some(t => t.player !== "light") && buildGame(project, bundle, run)
    const atlas = blood && game.files["atlas.png"]
    if (blood && (atlas[24] !== 8 || atlas[25] !== 6)) {
      throw Error("The Blood player needs an 8-bit RGBA atlas.png to preserve the original pixels")
    }
    // Light links the same source again in a folder of its own, so no other package can pick up its files.
    const lightGame = light && buildLight(project, mkdtempSync(join(bundle, "light-")), run)
    await report(project, opts, ({ player }) => player === "light" ? lightGame : game, make)
  } finally {
    rmSync(bundle, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (error) {
  console.error("rend export: " + error.message)
  process.exitCode = 1
}
