// Node's part of ./rend export: the packages that a platform's own programs have to make, sign or open, and the compact
// cartridges. export_command.blood does everything else and starts this for one step at a time:
//   node tools/export/players.mjs STEP JOB.json
// It prints one line of JSON, with an `error` when something is wrong. `verify` prints its own report instead.
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const MiB = 1 << 20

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

async function native(game, { name, key, arch, player = "sdl" }, version, stage, artifact) {
  const build = join(root, ".rend/export/build", key)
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
    const { poolLimitBytes, headlessLimitBytes } = await memory(game, await listed(game))
    env.REND_LIGHT_POOL_BYTES = String(poolLimitBytes)
    env.REND_LIGHT_HEADLESS_BYTES = String(headlessLimitBytes)
  }
  run("./tools/export/native", [], { env })
  if (name === "android") renameSync(join(out, game.title + ".apk"), artifact)
  else run("zip", ["-q", "-9", "-X", "-r", artifact, "."], { cwd: out, env: { ZIPOPT: "", COPYFILE_DISABLE: "1" } })
}

const memory = async (game, files) => (await import("./budget.mjs")).lightBudget(game, files)
async function listed(game) {
  const { sha256 } = await import("./project.mjs")
  return Object.entries(game.files).map(([name, data]) => ({ name, bytes: data.length, sha256: sha256(data) }))
}

/** Writes a session package to `temp` and returns its measurements. */
async function session({ project, target, version, temp }) {
  if (target.player !== "portable") return (await import("../pixels/app.mjs")).packApp(project, version, temp, run)
  const { portable } = await import("./portable.mjs")
  return portable(project, target, version, temp, run, native)
}

/** Unpacks a finished session package into `dir`. */
async function open({ project, info, artifact, dir }) {
  if (info.player !== "portable") return (await import("../pixels/app.mjs")).openApp(project, { ...info, artifact }, dir, run)
  const { inspectPortable } = await import("./portable.mjs")
  const { sizes, ...parts } = inspectPortable(project, { ...info, artifact }, run)
  const kept = Object.entries({ module: parts.module, art: parts.art }).filter(([, bytes]) => bytes).map(([name, bytes]) => {
    writeFileSync(join(dir, name), bytes)
    return [name, join(dir, name)]
  })
  return { sizes, ...Object.fromEntries(kept) }
}

/** Plays the program of a Mac app that `open` unpacked. */
async function play({ project, exe, art, runs, dir }) {
  return { lines: (await import("../pixels/app.mjs")).playApp(project, exe, art, runs, dir, run) }
}

// A cartridge is built once. The other steps read its files again.
const light = bundle => join(bundle, "light")
const keep = ({ bundle, files, material }) =>
  writeFileSync(join(bundle, "game.json"), JSON.stringify({ files: Object.keys(files), material }))
function kept(project, bundle) {
  const { files, material } = JSON.parse(readFileSync(join(bundle, "game.json"), "utf8"))
  return { ...project, bundle, material, files: Object.fromEntries(files.map(name => [name, readFileSync(join(bundle, "game", name))])) }
}

/** Builds a cartridge for the players that want one. Light links the same source again in a folder of its own, so no
 *  other package can pick up its files. */
async function build({ project, bundle, usual, blood, light: small }) {
  const { tools } = await import("../lib/tools.mjs")
  tools("wasm")
  if (usual) {
    const { buildGame } = await import("./project.mjs"), game = buildGame(project, bundle, run)
    const atlas = blood && game.files["atlas.png"]
    if (blood && (atlas[24] !== 8 || atlas[25] !== 6)) {
      throw Error("The Blood player needs an 8-bit RGBA atlas.png to preserve the original pixels")
    }
    keep(game)
  }
  if (small) keep((await import("./light.mjs")).buildLight(project, light(bundle), run))
  return {}
}

/** Writes a cartridge with its player to `temp` and measures the result. */
async function cartridge({ project, target: platform, version, temp, bundle }) {
  const { name, arch, player } = platform, game = kept(project, player === "light" ? light(bundle) : bundle)
  if (name === "web") (await import("./web.mjs")).web(game, version, temp, run)
  else await native(game, platform, version, dirname(temp), temp)
  const { inspect } = await import("./verify.mjs"), wanted = await listed(game)
  const [{ sizes }] = inspect(game, [{ target: name, arch, player, version, artifact: temp }], run)
  if (sizes.files.length !== wanted.length || sizes.files.some(f => wanted.find(({ name }) => name === f.name)?.sha256 !== f.sha256)) {
    throw Error(`${name} changed the game files during packaging`)
  }
  return { ...sizes, ...(player === "light" && { memory: await memory(game, sizes.files) }) }
}

/** Opens and plays every package of a cartridge's release. */
async function verify({ project, ...options }) {
  (await import("./verify.mjs")).verify(project, options, run)
}

const [step, file] = process.argv.slice(2), report = step === "verify"
try {
  const job = JSON.parse(readFileSync(file, "utf8"))
  run.verbose = job.verbose
  const answer = await { session, open, play, build, cartridge, verify }[step](job)
  if (!report) console.log(JSON.stringify(answer))
} catch (error) {
  // A report goes straight to the person who asked, so its failure comes back in the file of the request.
  if (report) writeFileSync(file, JSON.stringify({ error: error.message }))
  else console.log(JSON.stringify({ error: error.message }))
  process.exitCode = 1
}
